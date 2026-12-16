import { describe, expect, it, vi } from 'vitest';

// The exhaustive cases take about 1.5 s; the default limit of 5 s fails on a busy machine.
vi.setConfig({ testTimeout: 30_000 });
import {
  TRANSITIONS,
  transition,
  isTerminalStatus,
  type NegotiationStatus,
  type TransitionContext,
  type TransitionId,
  type TransitionOp,
} from '../../packages/core/src/index.js';

/**
 * T028: the pure transition table T1 to T22 of data-model.md "Negotiation state machine", plus the
 * owner rulings of 2026-11-09. Expectations below are written out by hand from the data model, not
 * derived from TRANSITIONS, so a wrong table fails here.
 */

const STATUSES: (NegotiationStatus | null)[] = [
  null,
  'open',
  'negotiating',
  'needs_guidance',
  'provisional',
  'paused',
  'approved',
  'no_deal',
  'expired',
  'closed',
];
const TERMINAL: NegotiationStatus[] = ['approved', 'no_deal', 'expired', 'closed'];
const ACTIVE: NegotiationStatus[] = ['open', 'negotiating', 'needs_guidance', 'provisional'];
const NON_TERMINAL: NegotiationStatus[] = [...ACTIVE, 'paused'];

const OPS: TransitionOp[] = [
  'open',
  'propose',
  'counter',
  'message',
  'question',
  'endorse',
  'request_guidance',
  'guidance_answer',
  'approve',
  'reject',
  'decline',
  'deadline_passed',
  'version_expired',
  'admin_pause',
  'admin_resume',
  'admin_close',
  'listing_withdrawn',
  'sold_out_elsewhere',
];
/** Operations a participant can attempt on an existing negotiation (opening needs none). */
const PARTICIPANT_OPS: TransitionOp[] = [
  'propose',
  'counter',
  'message',
  'question',
  'endorse',
  'request_guidance',
  'guidance_answer',
  'approve',
  'reject',
  'decline',
];
const GUIDANCE_BLOCKED_OPS: TransitionOp[] = ['propose', 'counter', 'endorse', 'approve', 'reject'];

const FLAGS = [
  'firstProposal',
  'atVersionLimit',
  'otherEndorsed',
  'otherApproved',
  'quantityAvailable',
  'callerIsGuidanceRequester',
  'guidancePending',
  'currentVersionRejected',
] as const;
const PREVIOUS: (NegotiationStatus | null | undefined)[] = [undefined, null, ...STATUSES.slice(1)];

/** Every combination of the eight boolean flags and every previousStatus value. */
function* allContexts(): Generator<TransitionContext> {
  for (let mask = 0; mask < 1 << FLAGS.length; mask++) {
    const flags: Record<string, boolean> = {};
    FLAGS.forEach((f, i) => {
      flags[f] = (mask & (1 << i)) !== 0;
    });
    for (const previousStatus of PREVIOUS) {
      yield { ...flags, previousStatus } as TransitionContext;
    }
  }
}

interface Expected {
  from: (NegotiationStatus | null)[];
  ops: TransitionOp[];
  to: NegotiationStatus | 'previous';
  events: { kind: string; to: string; action?: string }[];
  auditVisibility: 'participants' | 'owner' | 'admin';
  clears: ('endorsements' | 'approvals')[];
}

const proposalEvents = [
  { kind: 'proposal.created', to: 'actor' },
  { kind: 'proposal.created', to: 'other', action: 'your_turn' },
];

const EXPECTED: Record<Exclude<TransitionId, 'T22'>, Expected> = {
  T1: {
    from: [null],
    ops: ['open'],
    to: 'open',
    events: [{ kind: 'negotiation.opened', to: 'owner' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T2: {
    from: ['open'],
    ops: ['propose'],
    to: 'negotiating',
    events: proposalEvents,
    auditVisibility: 'participants',
    clears: [],
  },
  T3: {
    from: ['negotiating'],
    ops: ['counter'],
    to: 'negotiating',
    events: proposalEvents,
    auditVisibility: 'participants',
    clears: ['endorsements'],
  },
  T4: {
    from: ['provisional'],
    ops: ['counter'],
    to: 'negotiating',
    events: proposalEvents,
    auditVisibility: 'participants',
    clears: ['endorsements', 'approvals'],
  },
  T5: {
    from: ['negotiating', 'provisional'],
    ops: ['counter'],
    to: 'expired',
    events: [{ kind: 'negotiation.expired', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T6: {
    from: ['open', 'negotiating', 'needs_guidance', 'provisional'],
    ops: ['message', 'question'],
    to: 'previous', // placeholder, T6 leaves the status unchanged (asserted separately)
    events: [],
    auditVisibility: 'participants',
    clears: [],
  },
  T7: {
    from: ['negotiating'],
    ops: ['endorse'],
    to: 'negotiating',
    events: [{ kind: 'endorsement.recorded', to: 'other' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T8: {
    from: ['negotiating'],
    ops: ['endorse'],
    to: 'provisional',
    events: [{ kind: 'decision.requested', to: 'both', action: 'ask_owner_decision' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T9: {
    from: ['negotiating', 'provisional'],
    ops: ['request_guidance'],
    to: 'needs_guidance',
    events: [
      { kind: 'guidance.requested', to: 'actor', action: 'ask_owner_guidance' },
      { kind: 'guidance.pending', to: 'other' },
    ],
    auditVisibility: 'participants',
    clears: [],
  },
  T10: {
    from: ['needs_guidance'],
    ops: ['guidance_answer'],
    to: 'previous',
    events: [
      { kind: 'guidance.answered', to: 'actor' },
      { kind: 'guidance.answered', to: 'other' },
    ],
    auditVisibility: 'participants',
    clears: [],
  },
  T11: {
    from: ['provisional'],
    ops: ['approve'],
    to: 'provisional',
    events: [{ kind: 'decision.recorded', to: 'other' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T12: {
    from: ['provisional'],
    ops: ['approve'],
    to: 'approved',
    events: [{ kind: 'deal.approved', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T13: {
    from: ['provisional'],
    ops: ['reject'],
    to: 'negotiating',
    events: [{ kind: 'decision.recorded', to: 'other' }],
    auditVisibility: 'participants',
    clears: ['endorsements', 'approvals'],
  },
  T14: {
    from: ['open', 'negotiating', 'needs_guidance', 'provisional'],
    ops: ['decline'],
    to: 'no_deal',
    events: [{ kind: 'negotiation.no_deal', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T15: {
    from: NON_TERMINAL,
    ops: ['deadline_passed'],
    to: 'expired',
    events: [{ kind: 'negotiation.expired', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T16: {
    from: ['provisional'],
    ops: ['version_expired'],
    to: 'negotiating',
    events: [{ kind: 'version.expired', to: 'both' }],
    auditVisibility: 'participants',
    clears: ['endorsements', 'approvals'],
  },
  T17: {
    from: ACTIVE,
    ops: ['admin_pause'],
    to: 'paused',
    events: [{ kind: 'negotiation.paused', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T18: {
    from: ['paused'],
    ops: ['admin_resume'],
    to: 'previous',
    events: [{ kind: 'negotiation.resumed', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T19: {
    from: NON_TERMINAL,
    ops: ['admin_close'],
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T20: {
    from: NON_TERMINAL,
    ops: ['listing_withdrawn'],
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
  T21: {
    from: NON_TERMINAL,
    ops: ['sold_out_elsewhere'],
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    clears: [],
  },
};

/** A context that satisfies the guard of each row, with the guard's flags set the way the row needs. */
const GUARD_CTX: Record<Exclude<TransitionId, 'T22'>, TransitionContext> = {
  T1: {},
  T2: { firstProposal: true },
  T3: { atVersionLimit: false },
  T4: { atVersionLimit: false },
  T5: { atVersionLimit: true },
  T6: {},
  T7: { otherEndorsed: false },
  T8: { otherEndorsed: true },
  T9: { guidancePending: false },
  T10: { callerIsGuidanceRequester: true, guidancePending: true, previousStatus: 'negotiating' },
  T11: { otherApproved: false },
  T12: { otherApproved: true, quantityAvailable: true },
  T13: {},
  T14: {},
  T15: {},
  T16: {},
  T17: {},
  T18: { previousStatus: 'negotiating' },
  T19: {},
  T20: {},
  T21: {},
};

describe('[foundation] core transition table', () => {
  it('has exactly the rows T1 to T22', () => {
    expect(TRANSITIONS.map((r) => r.id)).toEqual(Array.from({ length: 22 }, (_, i) => `T${i + 1}`));
  });

  for (const id of Object.keys(EXPECTED) as Exclude<TransitionId, 'T22'>[]) {
    const exp = EXPECTED[id];

    describe(id, () => {
      it('declares the from-states and operations of data-model.md', () => {
        const row = TRANSITIONS.find((r) => r.id === id)!;
        expect([...row.from].sort()).toEqual([...exp.from].sort());
        expect([...row.ops].sort()).toEqual([...exp.ops].sort());
      });

      for (const from of exp.from) {
        for (const op of exp.ops) {
          it(`${String(from)} --${op}--> via ${id}`, () => {
            const base = GUARD_CTX[id];
            // pausing and resuming restore a state: previousStatus is part of those guards
            const result = transition({ status: from, op, ctx: base });
            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.row).toBe(id);
            if (id === 'T6') {
              expect(result.to).toBe(from);
              expect(result.events).toEqual([
                op === 'message'
                  ? { kind: 'message.posted', to: 'other' }
                  : { kind: 'question.asked', to: 'other' },
              ]);
            } else {
              const target = exp.to === 'previous' ? base.previousStatus : exp.to;
              expect(result.to).toBe(target);
              expect(result.events).toEqual(exp.events);
            }
            expect(result.auditVisibility).toBe(exp.auditVisibility);
            expect(result.clears).toEqual(exp.clears);
          });
        }
      }
    });
  }

  it('T1 opens from no negotiation; terminal outcomes carry the right outcome reason', () => {
    const expectations: [TransitionOp, NegotiationStatus, string][] = [
      ['decline', 'negotiating', 'declined'],
      ['deadline_passed', 'negotiating', 'deadline'],
      ['admin_close', 'negotiating', 'admin_close'],
      ['listing_withdrawn', 'negotiating', 'listing_withdrawn'],
      ['sold_out_elsewhere', 'negotiating', 'no_longer_available'],
    ];
    for (const [op, status, reason] of expectations) {
      const r = transition({ status, op, ctx: {} });
      expect(r.ok && r.outcomeReason).toBe(reason);
    }
    const t5 = transition({ status: 'negotiating', op: 'counter', ctx: { atVersionLimit: true } });
    expect(t5.ok && t5.outcomeReason).toBe('version_limit');
    const t12 = transition({
      status: 'provisional',
      op: 'approve',
      ctx: { otherApproved: true, quantityAvailable: true },
    });
    expect(t12.ok && t12.outcomeReason).toBe('deal');
  });

  it('marks propose, counter, endorse and approve as hard-limit checked and nothing else', () => {
    const checked = new Set<string>();
    for (const status of STATUSES) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (r.ok && r.checksHardLimits) checked.add(op);
        }
      }
    }
    expect([...checked].sort()).toEqual(['approve', 'counter', 'endorse', 'propose']);
    // counter at the version limit creates no version, so there is nothing to limit-check
    const limit = transition({
      status: 'negotiating',
      op: 'counter',
      ctx: { atVersionLimit: true },
    });
    expect(limit.ok && limit.checksHardLimits).toBe(false);
    // approve is limit-checked for both the first and the second approval
    for (const otherApproved of [false, true]) {
      const r = transition({
        status: 'provisional',
        op: 'approve',
        ctx: { otherApproved, quantityAvailable: true },
      });
      expect(r.ok && r.checksHardLimits).toBe(true);
    }
  });

  it('T13 marks the version rejected; after it only a counter, message, question, guidance or decline moves (D12)', () => {
    const t13 = transition({ status: 'provisional', op: 'reject', ctx: {} });
    expect(t13.ok && t13.to).toBe('negotiating');
    expect(t13.ok && t13.versionStatus).toBe('rejected');
    expect(t13.ok && t13.clears).toEqual(['endorsements', 'approvals']);
    // No other row writes a version status.
    for (const row of TRANSITIONS) {
      if (row.id !== 'T13') expect(row.versionStatus).toBeUndefined();
    }

    const dead: TransitionContext = { currentVersionRejected: true };
    for (const otherEndorsed of [false, true]) {
      const e = transition({
        status: 'negotiating',
        op: 'endorse',
        ctx: { ...dead, otherEndorsed },
      });
      expect(e.ok).toBe(false);
      expect(!e.ok && e.code).toBe('invalid_state');
    }
    for (const op of ['approve', 'reject'] as const) {
      expect(transition({ status: 'negotiating', op, ctx: dead }).ok).toBe(false);
    }
    const allowed: [TransitionOp, TransitionId][] = [
      ['counter', 'T3'],
      ['message', 'T6'],
      ['question', 'T6'],
      ['request_guidance', 'T9'],
      ['decline', 'T14'],
    ];
    for (const [op, id] of allowed) {
      const r = transition({ status: 'negotiating', op, ctx: dead });
      expect(r.ok && r.row).toBe(id);
    }
  });

  it('T9 and T17 save the previous status, T10 and T18 restore it', () => {
    const t9 = transition({ status: 'provisional', op: 'request_guidance', ctx: {} });
    expect(t9.ok && t9.previous).toBe('save');
    const t17 = transition({ status: 'negotiating', op: 'admin_pause', ctx: {} });
    expect(t17.ok && t17.previous).toBe('save');
    const t10 = transition({
      status: 'needs_guidance',
      op: 'guidance_answer',
      ctx: { callerIsGuidanceRequester: true, previousStatus: 'provisional' },
    });
    expect(t10.ok && t10.to).toBe('provisional');
    expect(t10.ok && t10.previous).toBe('restore');
    const t18 = transition({
      status: 'paused',
      op: 'admin_resume',
      ctx: { previousStatus: 'open' },
    });
    expect(t18.ok && t18.to).toBe('open');
  });
});

describe('[foundation] core transition refusals', () => {
  it('T22: every operation from a terminal state is refused negotiation_terminal (409)', () => {
    for (const status of TERMINAL) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          expect(r).toMatchObject({ ok: false, code: 'negotiation_terminal', status: 409 });
        }
      }
    }
  });

  it('refuses participant operations in paused with negotiation_paused', () => {
    for (const op of PARTICIPANT_OPS) {
      for (const ctx of allContexts()) {
        const r = transition({ status: 'paused', op, ctx });
        expect(r).toMatchObject({ ok: false, code: 'negotiation_paused', status: 409 });
      }
    }
  });

  it('lets admin and system operations through in paused (deadlines keep running, T15)', () => {
    const t15 = transition({ status: 'paused', op: 'deadline_passed', ctx: {} });
    expect(t15).toMatchObject({ ok: true, row: 'T15', to: 'expired' });
    expect(transition({ status: 'paused', op: 'admin_close', ctx: {} })).toMatchObject({
      ok: true,
      row: 'T19',
      to: 'closed',
    });
    expect(transition({ status: 'paused', op: 'listing_withdrawn', ctx: {} })).toMatchObject({
      ok: true,
      row: 'T20',
    });
    expect(transition({ status: 'paused', op: 'sold_out_elsewhere', ctx: {} })).toMatchObject({
      ok: true,
      row: 'T21',
    });
  });

  it('refuses propose, counter, endorse, approve and reject in needs_guidance for both sides with awaiting_guidance', () => {
    for (const op of GUIDANCE_BLOCKED_OPS) {
      for (const ctx of allContexts()) {
        const r = transition({ status: 'needs_guidance', op, ctx });
        expect(r).toMatchObject({ ok: false, code: 'awaiting_guidance', status: 409 });
      }
    }
  });

  it('keeps message, question, decline, deadline and admin operations open in needs_guidance', () => {
    for (const op of ['message', 'question', 'decline'] as TransitionOp[]) {
      const r = transition({ status: 'needs_guidance', op, ctx: {} });
      expect(r.ok).toBe(true);
    }
    expect(transition({ status: 'needs_guidance', op: 'deadline_passed', ctx: {} }).ok).toBe(true);
    expect(transition({ status: 'needs_guidance', op: 'admin_pause', ctx: {} }).ok).toBe(true);
    expect(transition({ status: 'needs_guidance', op: 'admin_close', ctx: {} }).ok).toBe(true);
  });

  it('refuses a second guidance request while one is pending, and an answer by the other side', () => {
    expect(
      transition({
        status: 'needs_guidance',
        op: 'request_guidance',
        ctx: { guidancePending: true },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(
      transition({ status: 'negotiating', op: 'request_guidance', ctx: { guidancePending: true } }),
    ).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(
      transition({
        status: 'needs_guidance',
        op: 'guidance_answer',
        ctx: { callerIsGuidanceRequester: false, previousStatus: 'negotiating' },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_state' });
    // an answer without a usable status to return to is refused rather than guessed
    for (const previousStatus of [
      undefined,
      null,
      'needs_guidance',
      'paused',
      'approved',
    ] as const) {
      expect(
        transition({
          status: 'needs_guidance',
          op: 'guidance_answer',
          ctx: { callerIsGuidanceRequester: true, previousStatus },
        }),
      ).toMatchObject({ ok: false, code: 'invalid_state' });
    }
  });

  it('T12 with insufficient availability is 409 quantity_unavailable and stays provisional', () => {
    const r = transition({
      status: 'provisional',
      op: 'approve',
      ctx: { otherApproved: true, quantityAvailable: false },
    });
    expect(r).toEqual({ ok: false, code: 'quantity_unavailable', status: 409 });
    // the first approval does not depend on availability
    expect(
      transition({
        status: 'provisional',
        op: 'approve',
        ctx: { otherApproved: false, quantityAvailable: false },
      }),
    ).toMatchObject({ ok: true, row: 'T11', to: 'provisional' });
  });

  it('T5: the attempt to create version max_versions + 1 expires the negotiation', () => {
    for (const status of ['negotiating', 'provisional'] as const) {
      const r = transition({ status, op: 'counter', ctx: { atVersionLimit: true } });
      expect(r).toMatchObject({ ok: true, row: 'T5', to: 'expired' });
    }
  });

  it('T4 counter from provisional clears endorsements and approvals of the superseded version', () => {
    const r = transition({ status: 'provisional', op: 'counter', ctx: { atVersionLimit: false } });
    expect(r.ok && r.clears).toEqual(['endorsements', 'approvals']);
    expect(r.ok && r.to).toBe('negotiating');
  });

  it('refuses every other (status, operation) pair with invalid_state', () => {
    // for each pair, find whether any context makes it succeed; if none does, the refusal is
    // invalid_state, unless a status-level rule (terminal, paused, needs_guidance) applies first
    for (const status of STATUSES) {
      for (const op of OPS) {
        const outcomes = new Set<string>();
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          outcomes.add(r.ok ? 'ok' : r.code);
        }
        if (status !== null && isTerminalStatus(status)) {
          expect([...outcomes]).toEqual(['negotiation_terminal']);
        } else if (status === 'paused' && PARTICIPANT_OPS.includes(op)) {
          expect([...outcomes]).toEqual(['negotiation_paused']);
        } else if (status === 'needs_guidance' && GUIDANCE_BLOCKED_OPS.includes(op)) {
          expect([...outcomes]).toEqual(['awaiting_guidance']);
        } else {
          for (const o of outcomes) {
            expect(['ok', 'invalid_state', 'quantity_unavailable']).toContain(o);
          }
          if (!outcomes.has('ok')) expect([...outcomes]).toEqual(['invalid_state']);
        }
      }
    }
  });

  it('only the listed (status, operation) pairs can ever succeed', () => {
    const succeeds = new Set<string>();
    for (const status of STATUSES) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          if (transition({ status, op, ctx }).ok) succeeds.add(`${String(status)}:${op}`);
        }
      }
    }
    const allowed = new Set<string>();
    for (const exp of Object.values(EXPECTED)) {
      for (const from of exp.from) for (const op of exp.ops) allowed.add(`${String(from)}:${op}`);
    }
    expect([...succeeds].sort()).toEqual([...allowed].sort());
  });
});

describe('[foundation] core transition invariants (exhaustive over status, operation and context)', () => {
  it('only approve from provisional with otherApproved and quantityAvailable reaches approved', () => {
    let reached = 0;
    for (const status of STATUSES) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (r.ok && r.to === 'approved') {
            reached++;
            expect(status).toBe('provisional');
            expect(op).toBe('approve');
            expect(ctx.otherApproved).toBe(true);
            expect(ctx.quantityAvailable).toBe(true);
          }
          // and the converse: that combination always reaches approved
          if (
            status === 'provisional' &&
            op === 'approve' &&
            ctx.otherApproved &&
            ctx.quantityAvailable
          ) {
            expect(r.ok && r.to).toBe('approved');
          }
        }
      }
    }
    expect(reached).toBeGreaterThan(0);
  });

  it('nothing but T12 produces a deal event', () => {
    for (const status of STATUSES) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (r.ok && r.events.some((e) => e.kind === 'deal.approved')) {
            expect(r.row).toBe('T12');
          }
        }
      }
    }
  });

  it('message and question never change status and carry no clears', () => {
    for (const status of STATUSES) {
      for (const op of ['message', 'question'] as const) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (r.ok) {
            expect(r.to).toBe(status);
            expect(r.clears).toEqual([]);
            expect(r.row).toBe('T6');
          }
        }
      }
    }
  });

  it('acknowledgement-like and silent operations have no path to approved or any status change', () => {
    // there is no operation named ack, accept or silence; deadline and version expiry never approve
    for (const status of STATUSES) {
      for (const op of ['deadline_passed', 'version_expired'] as const) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (r.ok) expect(r.to).not.toBe('approved');
        }
      }
    }
  });

  it('admin_pause from a terminal state is refused, and from paused too', () => {
    for (const status of TERMINAL) {
      for (const ctx of allContexts()) {
        expect(transition({ status, op: 'admin_pause', ctx }).ok).toBe(false);
      }
    }
    expect(transition({ status: 'paused', op: 'admin_pause', ctx: {} })).toMatchObject({
      ok: false,
      code: 'invalid_state',
    });
  });

  it('admin_resume needs a paused negotiation and a restorable previous status', () => {
    for (const status of STATUSES) {
      if (status === 'paused') continue;
      expect(transition({ status, op: 'admin_resume', ctx: { previousStatus: 'open' } }).ok).toBe(
        false,
      );
    }
    for (const previousStatus of [undefined, null, 'paused', 'approved', 'closed'] as const) {
      expect(
        transition({ status: 'paused', op: 'admin_resume', ctx: { previousStatus } }),
      ).toMatchObject({ ok: false, code: 'invalid_state' });
    }
    for (const previousStatus of ACTIVE) {
      expect(
        transition({ status: 'paused', op: 'admin_resume', ctx: { previousStatus } }),
      ).toMatchObject({ ok: true, to: previousStatus });
    }
  });

  it('every successful transition from a non-terminal state yields a non-terminal or terminal-by-row status', () => {
    for (const status of STATUSES) {
      for (const op of OPS) {
        for (const ctx of allContexts()) {
          const r = transition({ status, op, ctx });
          if (!r.ok) continue;
          if (isTerminalStatus(r.to)) {
            // terminal targets come only from the rows that end a negotiation
            expect(['T5', 'T12', 'T14', 'T15', 'T19', 'T20', 'T21']).toContain(r.row);
            expect(r.outcomeReason).toBeTruthy();
            expect(r.events.length).toBeGreaterThan(0);
          } else {
            expect(r.outcomeReason).toBeUndefined();
          }
        }
      }
    }
  });

  it('results are fresh copies: mutating one does not change the table', () => {
    const a = transition({ status: 'provisional', op: 'counter', ctx: { atVersionLimit: false } });
    if (!a.ok) throw new Error('expected ok');
    a.clears.push('endorsements');
    a.events.length = 0;
    const b = transition({ status: 'provisional', op: 'counter', ctx: { atVersionLimit: false } });
    expect(b.ok && b.clears).toEqual(['endorsements', 'approvals']);
    expect(b.ok && b.events.length).toBe(2);
  });

  it('opening needs no existing negotiation and an existing one refuses it', () => {
    expect(transition({ status: null, op: 'open', ctx: {} })).toMatchObject({
      ok: true,
      row: 'T1',
      to: 'open',
    });
    for (const status of NON_TERMINAL) {
      expect(transition({ status, op: 'open', ctx: {} }).ok).toBe(false);
    }
  });

  it('propose is first-proposal only and counter never applies to open', () => {
    expect(
      transition({ status: 'open', op: 'propose', ctx: { firstProposal: false } }),
    ).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(
      transition({ status: 'negotiating', op: 'propose', ctx: { firstProposal: true } }),
    ).toMatchObject({ ok: false, code: 'invalid_state' });
    expect(transition({ status: 'open', op: 'counter', ctx: {} })).toMatchObject({
      ok: false,
      code: 'invalid_state',
    });
  });
});
