import type { ErrorCode } from '../errors.js';
import { ERROR_STATUS } from '../errors.js';
import type { AuditVisibility, InboxAction, InboxEventKind } from '../model/events.js';
import type { NegotiationStatus, OutcomeReason } from '../model/negotiation.js';
import { isTerminalStatus, TERMINAL_STATUSES } from '../model/negotiation.js';

/**
 * The negotiation state machine as data: rows T1 to T22 of data-model.md "Negotiation state
 * machine", with the owner rulings of 2026-11-09 (plan "Owner decisions" 5, research R16, R17).
 * Pure: no clock, no storage, no I/O. Use cases call `transition()`, then perform the effects it
 * describes inside one transaction (constitution V).
 *
 * Constitution I: the only way to `approved` is T12 (second approval of the current provisional
 * version, with the quantity available). Nothing named ack, accept, silence or deadline leads there.
 */

export type TransitionId =
  | 'T1'
  | 'T2'
  | 'T3'
  | 'T4'
  | 'T5'
  | 'T6'
  | 'T7'
  | 'T8'
  | 'T9'
  | 'T10'
  | 'T11'
  | 'T12'
  | 'T13'
  | 'T14'
  | 'T15'
  | 'T16'
  | 'T17'
  | 'T18'
  | 'T19'
  | 'T20'
  | 'T21'
  | 'T22';

export const TRANSITION_OPS = [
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
] as const;
export type TransitionOp = (typeof TRANSITION_OPS)[number];

/**
 * Operations a participant performs on an existing negotiation. They are refused with
 * `negotiation_paused` in `paused`. Admin, deadline, version-expiry, listing and sold-out
 * operations are not participant operations: they still apply to a paused negotiation (deadlines
 * keep running during a pause, owner ruling 2026-11-09). `open` is excluded because it presupposes
 * no negotiation.
 */
export const PARTICIPANT_OPS: readonly TransitionOp[] = [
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

/**
 * Operations refused with `awaiting_guidance` in `needs_guidance`, for both sides (owner ruling
 * 2026-11-09). Messages, questions and decline stay allowed.
 */
export const GUIDANCE_BLOCKED_OPS: readonly TransitionOp[] = [
  'propose',
  'counter',
  'endorse',
  'approve',
  'reject',
];

/**
 * Who receives an event, relative to the operation: `owner` is the listing owner, `counterparty`
 * the member who opened the negotiation, `actor` the caller, `other` the participant that is not
 * the caller, `both` both participants.
 */
export type EventRecipient = 'owner' | 'counterparty' | 'actor' | 'other' | 'both';

export interface TransitionEvent {
  kind: InboxEventKind;
  to: EventRecipient;
  action?: InboxAction;
}

/** What a transition clears through `cleared_at`: endorsements, and approve or reject decisions. */
export type Clearable = 'endorsements' | 'approvals';

/** Boolean facts about the stored negotiation that the table needs; all default to false. */
export interface TransitionContext {
  /** The negotiation has no version yet (`current_version_no = 0`): `propose` creates version 1. */
  firstProposal?: boolean;
  /** `current_version_no = max_versions`: a counter would create version `max_versions + 1` (T5). */
  atVersionLimit?: boolean;
  /** The other participant has an uncleared endorsement on the current version (T7 / T8). */
  otherEndorsed?: boolean;
  /** The other participant has an uncleared approval of the current version (T11 / T12). */
  otherApproved?: boolean;
  /** The listing has enough remaining availability for the version's quantity (T12). */
  quantityAvailable?: boolean;
  /** The caller is `guidance_requested_by` (T10). */
  callerIsGuidanceRequester?: boolean;
  /** A guidance question is awaiting an answer (T9). */
  guidancePending?: boolean;
  /** `previous_status` of the stored negotiation, for T10 and T18. */
  previousStatus?: NegotiationStatus | null;
  /**
   * The current version was rejected (T13): it is never endorsable again, so T7 and T8 do not apply
   * and the next move is a counter (analysis D12, owner decision 2026-11-10).
   */
  currentVersionRejected?: boolean;
}

/** How a row treats `negotiations.previous_status`: record the current status, or return to it. */
export type PreviousStatusEffect = 'save' | 'restore';

export type AuditActor = 'caller' | 'admin' | 'system';

export interface TransitionRow {
  id: TransitionId;
  /** Stored statuses the row applies to; `null` means "no negotiation yet" (T1). */
  from: readonly (NegotiationStatus | null)[];
  ops: readonly TransitionOp[];
  /** Human-readable guard, as in data-model.md; the executable part is `when`. */
  guard: string;
  /** `'unchanged'` keeps the stored status; `'previous'` returns to `ctx.previousStatus`. */
  to: NegotiationStatus | 'unchanged' | 'previous';
  /** Events written in the same transaction; `ops` restricts a spec to some of the row's ops. */
  events: readonly (TransitionEvent & { ops?: readonly TransitionOp[] })[];
  /** Visibility of the success audit entry (refusals of limit-checked ops are `owner`). */
  auditVisibility: AuditVisibility;
  /** Who is recorded as the actor of the audit entry. */
  auditActor: AuditActor;
  /** Endorsements and approvals of the (superseded or rejected) version cleared in the same transaction. */
  clears: readonly Clearable[];
  /** Set for rows that end the negotiation. */
  outcomeReason?: OutcomeReason;
  /**
   * The status the cited version takes in the same transaction (T13 only: `rejected`). Supersession
   * (T2 to T4) and expiry (T16) are written by the version writer and the expiry guard.
   */
  versionStatus?: 'rejected';
  previous?: PreviousStatusEffect;
  /**
   * The operation is subject to the caller's current hard limits (FR-013, constitution IV): the use
   * case calls `checkHardLimits` before applying the row; a violation is an owner-only 422 and no
   * transition happens. True for propose, counter (when it creates a version), endorse and approve.
   */
  checksHardLimits: boolean;
  /** Extra guard over the context, beyond the (from, op) match. */
  when?: (ctx: TransitionContext) => boolean;
  /** A row that only refuses (T22). */
  refusal?: ErrorCode;
}

const ACTIVE: readonly NegotiationStatus[] = [
  'open',
  'negotiating',
  'needs_guidance',
  'provisional',
];
const NON_TERMINAL: readonly NegotiationStatus[] = [...ACTIVE, 'paused'];

const OTHER_GETS_YOUR_TURN = [
  { kind: 'proposal.created', to: 'actor' },
  { kind: 'proposal.created', to: 'other', action: 'your_turn' },
] as const satisfies readonly TransitionEvent[];

/** Rows that the previous status can be restored into (never a terminal or a stacked pause/guidance). */
const RESTORABLE_FROM_GUIDANCE: readonly NegotiationStatus[] = ['negotiating', 'provisional'];
const RESTORABLE_FROM_PAUSE: readonly NegotiationStatus[] = ACTIVE;

export const TRANSITIONS: readonly TransitionRow[] = [
  {
    id: 'T1',
    from: [null],
    ops: ['open'],
    guard:
      'listing active; caller is not the owner; no active negotiation for (listing, caller); scope negotiate',
    to: 'open',
    events: [{ kind: 'negotiation.opened', to: 'owner' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: false,
  },
  {
    id: 'T2',
    from: ['open'],
    ops: ['propose'],
    guard:
      'expected_version = 0; terms valid; caller hard limits; quantity <= availability; expires_at <= deadline_at',
    to: 'negotiating',
    events: OTHER_GETS_YOUR_TURN,
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: true,
    when: (c) => c.firstProposal === true,
  },
  {
    id: 'T3',
    from: ['negotiating'],
    ops: ['counter'],
    guard:
      'expected_version = current_version_no else 409 stale_version; current_version_no < max_versions; hard limits; quantity',
    to: 'negotiating',
    events: OTHER_GETS_YOUR_TURN,
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: ['endorsements'],
    checksHardLimits: true,
    when: (c) => c.atVersionLimit !== true,
  },
  {
    id: 'T4',
    from: ['provisional'],
    ops: ['counter'],
    guard: 'as T3',
    to: 'negotiating',
    events: OTHER_GETS_YOUR_TURN,
    auditVisibility: 'participants',
    auditActor: 'caller',
    // FR-020, constitution I: a change of terms clears every endorsement and approval of the version
    clears: ['endorsements', 'approvals'],
    checksHardLimits: true,
    when: (c) => c.atVersionLimit !== true,
  },
  {
    id: 'T5',
    from: ['negotiating', 'provisional'],
    ops: ['counter'],
    guard: 'current_version_no = max_versions: the attempt to create version max_versions + 1',
    to: 'expired',
    events: [{ kind: 'negotiation.expired', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    outcomeReason: 'version_limit',
    // no version is created, so there are no terms to check against the caller's limits
    checksHardLimits: false,
    when: (c) => c.atVersionLimit === true,
  },
  {
    id: 'T6',
    from: ['open', 'negotiating', 'needs_guidance', 'provisional'],
    ops: ['message', 'question'],
    guard: 'message rate limit',
    to: 'unchanged',
    events: [
      { kind: 'message.posted', to: 'other', ops: ['message'] },
      { kind: 'question.asked', to: 'other', ops: ['question'] },
    ],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: false,
  },
  {
    id: 'T7',
    from: ['negotiating'],
    ops: ['endorse'],
    guard:
      'version_no = current; version not expired and not rejected; caller hard limits; first endorsement',
    to: 'negotiating',
    events: [{ kind: 'endorsement.recorded', to: 'other' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: true,
    when: (c) => c.otherEndorsed !== true && c.currentVersionRejected !== true,
  },
  {
    id: 'T8',
    from: ['negotiating'],
    ops: ['endorse'],
    guard: 'as T7; the other participant has an uncleared endorsement on the same version',
    to: 'provisional',
    // decision requests are created in the same transaction as the second endorsement (FR-021)
    events: [{ kind: 'decision.requested', to: 'both', action: 'ask_owner_decision' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: true,
    when: (c) => c.otherEndorsed === true && c.currentVersionRejected !== true,
  },
  {
    id: 'T9',
    from: ['negotiating', 'provisional'],
    ops: ['request_guidance'],
    guard: 'requester is a participant; no guidance already pending',
    to: 'needs_guidance',
    events: [
      { kind: 'guidance.requested', to: 'actor', action: 'ask_owner_guidance' },
      // no text: the counterparty never sees the question (R9, owner ruling)
      { kind: 'guidance.pending', to: 'other' },
    ],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    previous: 'save',
    checksHardLimits: false,
    when: (c) => c.guidancePending !== true,
  },
  {
    id: 'T10',
    from: ['needs_guidance'],
    ops: ['guidance_answer'],
    guard: 'caller is guidance_requested_by; scope decide',
    to: 'previous',
    events: [
      { kind: 'guidance.answered', to: 'actor' },
      // no text: clears the other side's `guidance.pending` (review D7)
      { kind: 'guidance.answered', to: 'other' },
    ],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    previous: 'restore',
    checksHardLimits: false,
    when: (c) =>
      c.callerIsGuidanceRequester === true &&
      c.previousStatus != null &&
      RESTORABLE_FROM_GUIDANCE.includes(c.previousStatus),
  },
  {
    id: 'T11',
    from: ['provisional'],
    ops: ['approve'],
    guard:
      "version_no = current; version current and not expired; caller endorsed it; caller's current hard limits hold; first approval",
    to: 'unchanged',
    events: [{ kind: 'decision.recorded', to: 'other' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: true,
    when: (c) => c.otherApproved !== true,
  },
  {
    id: 'T12',
    from: ['provisional'],
    ops: ['approve'],
    guard:
      "as T11, including the caller's current hard limits; quantity <= availability else 409 quantity_unavailable (status stays provisional)",
    to: 'approved',
    // listing.sold_out to the owner and sibling closing (T21) follow from availability, in the use case
    events: [{ kind: 'deal.approved', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    outcomeReason: 'deal',
    checksHardLimits: true,
    when: (c) => c.otherApproved === true && c.quantityAvailable === true,
  },
  {
    id: 'T13',
    from: ['provisional'],
    ops: ['reject'],
    guard: 'as T11, without the hard-limit check',
    to: 'negotiating',
    events: [{ kind: 'decision.recorded', to: 'other' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: ['endorsements', 'approvals'],
    // Analysis D12, owner decision 2026-11-10: the rejected version is dead. It stays the number
    // `current_version_no` names (the next counter cites it as `expected_version`), but it is never
    // endorsed or approved again; the next move is a counter (T3), a message or question, guidance
    // or decline.
    versionStatus: 'rejected',
    checksHardLimits: false,
  },
  {
    id: 'T14',
    from: ACTIVE,
    ops: ['decline'],
    guard: 'participant; reason required; scope negotiate',
    to: 'no_deal',
    events: [{ kind: 'negotiation.no_deal', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    outcomeReason: 'declined',
    checksHardLimits: false,
  },
  {
    id: 'T15',
    from: NON_TERMINAL,
    ops: ['deadline_passed'],
    guard: 'now >= deadline_at (applies from paused too)',
    to: 'expired',
    events: [{ kind: 'negotiation.expired', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'system',
    clears: [],
    outcomeReason: 'deadline',
    checksHardLimits: false,
  },
  {
    id: 'T16',
    from: ['provisional'],
    ops: ['version_expired'],
    guard: 'current version expires_at passes before the deadline',
    to: 'negotiating',
    events: [{ kind: 'version.expired', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'system',
    clears: ['endorsements', 'approvals'],
    checksHardLimits: false,
  },
  {
    id: 'T17',
    from: ACTIVE,
    ops: ['admin_pause'],
    guard: 'admin; reason',
    to: 'paused',
    events: [{ kind: 'negotiation.paused', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'admin',
    clears: [],
    previous: 'save',
    checksHardLimits: false,
  },
  {
    id: 'T18',
    from: ['paused'],
    ops: ['admin_resume'],
    guard: 'admin',
    to: 'previous',
    events: [{ kind: 'negotiation.resumed', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'admin',
    clears: [],
    previous: 'restore',
    checksHardLimits: false,
    when: (c) => c.previousStatus != null && RESTORABLE_FROM_PAUSE.includes(c.previousStatus),
  },
  {
    id: 'T19',
    from: NON_TERMINAL,
    ops: ['admin_close'],
    guard: 'admin; reason',
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'admin',
    clears: [],
    outcomeReason: 'admin_close',
    checksHardLimits: false,
  },
  {
    id: 'T20',
    from: NON_TERMINAL,
    ops: ['listing_withdrawn'],
    guard: 'listing owner withdraws the listing',
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'caller',
    clears: [],
    outcomeReason: 'listing_withdrawn',
    checksHardLimits: false,
  },
  {
    id: 'T21',
    from: NON_TERMINAL,
    ops: ['sold_out_elsewhere'],
    guard: 'another deal sells the listing out, same transaction as T12',
    to: 'closed',
    events: [{ kind: 'negotiation.closed', to: 'both' }],
    auditVisibility: 'participants',
    auditActor: 'system',
    clears: [],
    outcomeReason: 'no_longer_available',
    checksHardLimits: false,
  },
  {
    id: 'T22',
    from: TERMINAL_STATUSES,
    ops: TRANSITION_OPS,
    guard: 'none: terminal states are immutable (FR-024, constitution V)',
    to: 'unchanged',
    events: [],
    // the refusal is audited; refusals are visible to the acting side
    auditVisibility: 'owner',
    auditActor: 'caller',
    clears: [],
    checksHardLimits: false,
    refusal: 'negotiation_terminal',
  },
];

export interface TransitionInput {
  /** Stored status, or `null` for "no negotiation yet" (T1). */
  status: NegotiationStatus | null;
  op: TransitionOp;
  ctx: TransitionContext;
}

export interface TransitionSuccess {
  ok: true;
  row: TransitionId;
  /** The status after the transition (equals the input status for T6 and T11). */
  to: NegotiationStatus;
  events: TransitionEvent[];
  auditVisibility: AuditVisibility;
  auditActor: AuditActor;
  clears: Clearable[];
  outcomeReason?: OutcomeReason;
  /** The status the cited version takes (T13: `rejected`). */
  versionStatus?: 'rejected';
  previous: PreviousStatusEffect | null;
  checksHardLimits: boolean;
}

export interface TransitionRefusal {
  ok: false;
  code: ErrorCode;
  /** HTTP status of the refusal; `quantity_unavailable` is 409 here (T12), not the 422 of proposals. */
  status: number;
}

export type TransitionResult = TransitionSuccess | TransitionRefusal;

function refuse(code: ErrorCode, status: number = ERROR_STATUS[code]): TransitionRefusal {
  return { ok: false, code, status };
}

/**
 * Applies the table to a stored status and an operation. Refusal order: terminal status (T22),
 * paused for participant operations, `needs_guidance` for the blocked operations, then the row
 * lookup; anything without a row is `invalid_state`.
 *
 * It does not check permissions, version numbers, deadlines, terms or hard limits: those belong to
 * the use case, which calls this with facts it has read. A row with `checksHardLimits` tells the use
 * case that approval, endorsement and proposals are limit-checked before the effects are applied.
 */
export function transition(input: TransitionInput): TransitionResult {
  const { status, op, ctx } = input;

  if (status !== null && isTerminalStatus(status)) {
    return refuse('negotiation_terminal');
  }
  if (status === 'paused' && PARTICIPANT_OPS.includes(op)) {
    return refuse('negotiation_paused');
  }
  if (status === 'needs_guidance' && GUIDANCE_BLOCKED_OPS.includes(op)) {
    return refuse('awaiting_guidance');
  }
  // T12: a second approval with insufficient availability is refused and the negotiation stays
  // provisional (owner ruling 2026-11-09); it is 409 here, 422 on proposals.
  if (
    status === 'provisional' &&
    op === 'approve' &&
    ctx.otherApproved === true &&
    ctx.quantityAvailable !== true
  ) {
    return refuse('quantity_unavailable', 409);
  }

  const row = TRANSITIONS.find(
    (r) =>
      r.refusal === undefined &&
      r.from.includes(status) &&
      r.ops.includes(op) &&
      (r.when === undefined || r.when(ctx)),
  );
  if (!row) return refuse('invalid_state');

  const to = row.to === 'unchanged' ? status : row.to === 'previous' ? ctx.previousStatus : row.to;
  if (to === null || to === undefined) return refuse('invalid_state');

  const result: TransitionSuccess = {
    ok: true,
    row: row.id,
    to,
    events: row.events
      .filter((e) => e.ops === undefined || e.ops.includes(op))
      .map(({ kind, to: recipient, action }) =>
        action === undefined ? { kind, to: recipient } : { kind, to: recipient, action },
      ),
    auditVisibility: row.auditVisibility,
    auditActor: row.auditActor,
    clears: [...row.clears],
    previous: row.previous ?? null,
    checksHardLimits: row.checksHardLimits,
  };
  if (row.outcomeReason !== undefined) result.outcomeReason = row.outcomeReason;
  if (row.versionStatus !== undefined) result.versionStatus = row.versionStatus;
  return result;
}
