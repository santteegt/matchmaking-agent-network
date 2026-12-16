import { describe, expect, it } from 'vitest';
import type { Actor } from '../../model/actor.js';
import type { NewAuditEntry } from '../../model/events.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { SYSTEM_MAINTENANCE, writeAudit } from './audit.js';
import type { WriterDeps } from './deps.js';

function fixture() {
  const entries: NewAuditEntry[] = [];
  let n = 0;
  const uow = {
    audit: { append: (e: NewAuditEntry) => void entries.push(e) },
  } as unknown as UnitOfWork;
  const deps: WriterDeps = {
    clock: { now: () => 1_700_000_000_000 },
    ids: { ulid: () => `ID${++n}`, randomToken: () => 'x' },
  };
  return { entries, uow, deps };
}

const agent: Actor = {
  kind: 'agent',
  memberId: 'm1',
  credentialId: 'c1',
  scopes: ['read'],
  role: 'member',
  communityId: 'raidguild',
};
const base = { action: 'proposal.counter', subjectKind: 'negotiation', subjectId: 'n1' } as const;

describe('writeAudit', () => {
  it('maps the actor and fills id and time from the injected runtime', () => {
    const { entries, uow, deps } = fixture();
    writeAudit(
      uow,
      {
        ...base,
        actor: agent,
        negotiationId: 'n1',
        visibility: 'participants',
        detail: { version_no: 2 },
        requestId: 'r1',
      },
      deps,
    );
    expect(entries).toEqual([
      {
        id: 'ID1',
        at: 1_700_000_000_000,
        actorKind: 'agent',
        actorMemberId: 'm1',
        actorCredentialId: 'c1',
        action: 'proposal.counter',
        subjectKind: 'negotiation',
        subjectId: 'n1',
        negotiationId: 'n1',
        visibility: 'participants',
        detail: { version_no: 2 },
        untrusted: null,
        requestId: 'r1',
      },
    ]);
  });

  it('maps web and admin actors', () => {
    const { entries, uow, deps } = fixture();
    writeAudit(
      uow,
      { ...base, actor: { ...agent, kind: 'web' }, visibility: 'participants' },
      deps,
    );
    writeAudit(uow, { ...base, actor: { ...agent, kind: 'admin' }, visibility: 'admin' }, deps);
    expect(entries.map((e) => e.actorKind)).toEqual(['web', 'admin']);
    expect(entries[1]!.actorMemberId).toBe('m1');
  });

  it('records system:maintenance as actor_kind system with null member and credential', () => {
    const { entries, uow, deps } = fixture();
    writeAudit(
      uow,
      {
        ...base,
        action: 'negotiation.expired',
        actor: SYSTEM_MAINTENANCE,
        visibility: 'participants',
      },
      deps,
    );
    const system: Actor = {
      ...agent,
      kind: 'system',
      memberId: null,
      credentialId: null,
      role: null,
      scopes: [],
    };
    writeAudit(
      uow,
      {
        ...base,
        action: 'negotiation.expired',
        actor: system,
        visibility: 'participants',
        detail: { reason: 'deadline' },
      },
      deps,
    );
    for (const e of entries) {
      expect(e.actorKind).toBe('system');
      expect(e.actorMemberId).toBeNull();
      expect(e.actorCredentialId).toBeNull();
      expect(e.detail.actor).toBe('system:maintenance');
    }
    expect(entries[1]!.detail).toEqual({ reason: 'deadline', actor: 'system:maintenance' });
  });

  it('accepts other system labels and records them in detail.actor', () => {
    const { entries, uow, deps } = fixture();
    writeAudit(uow, { ...base, actor: 'system:request', visibility: 'participants' }, deps);
    expect(entries[0]).toMatchObject({ actorKind: 'system', actorMemberId: null });
    expect(entries[0]!.detail.actor).toBe('system:request');
  });

  it('refuses detail keys token, authorization and cookie, at any depth and in any case', () => {
    const { entries, uow, deps } = fixture();
    for (const detail of [
      { token: 'x' },
      { Authorization: 'Bearer x' },
      { COOKIE: 'a=b' },
      { nested: { deep: { token: 'x' } } },
      { list: [{ cookie: 'x' }] },
    ]) {
      expect(() =>
        writeAudit(uow, { ...base, actor: agent, visibility: 'admin', detail }, deps),
      ).toThrow(TypeError);
    }
    expect(entries).toEqual([]);
  });

  it('refuses keys that would carry policy or limit values, but allows naming the limit key', () => {
    const { entries, uow, deps } = fixture();
    for (const detail of [
      { min_amount: '5' },
      { maxAmount: '5' },
      { max_quantity: 2 },
      { hard_limits: {} },
      { hardLimits: { minAmount: '1' } },
      { soft_preferences: 'x' },
      { policy: {} },
    ]) {
      expect(
        () => writeAudit(uow, { ...base, actor: agent, visibility: 'owner', detail }, deps),
        JSON.stringify(detail),
      ).toThrow(TypeError);
    }
    writeAudit(
      uow,
      {
        ...base,
        action: 'endorse.refused_hard_limit',
        actor: agent,
        visibility: 'owner',
        detail: { limit: 'min_amount', version_no: 3 },
      },
      deps,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.detail).toEqual({ limit: 'min_amount', version_no: 3 });
  });

  it('keeps member-authored text out of detail: it goes through untrusted only', () => {
    const { entries, uow, deps } = fixture();
    writeAudit(
      uow,
      {
        ...base,
        action: 'negotiation.decline',
        actor: agent,
        visibility: 'participants',
        detail: { outcome_reason: 'declined' },
        untrusted: { reason: 'too expensive' },
      },
      deps,
    );
    expect(entries[0]!.untrusted).toEqual({ reason: 'too expensive' });
    expect(entries[0]!.detail).toEqual({ outcome_reason: 'declined' });
    // an empty untrusted object is stored as null
    writeAudit(uow, { ...base, actor: agent, visibility: 'participants', untrusted: {} }, deps);
    expect(entries[1]!.untrusted).toBeNull();
    // non-string untrusted values are refused
    expect(() =>
      writeAudit(
        uow,
        {
          ...base,
          actor: agent,
          visibility: 'participants',
          untrusted: { reason: 5 as unknown as string },
        },
        deps,
      ),
    ).toThrow(TypeError);
  });

  it("does not alias the caller's detail object", () => {
    const { entries, uow, deps } = fixture();
    const detail: Record<string, unknown> = { a: 1 };
    writeAudit(uow, { ...base, actor: SYSTEM_MAINTENANCE, visibility: 'admin', detail }, deps);
    expect(detail).toEqual({ a: 1 });
    detail.a = 2;
    expect(entries[0]!.detail.a).toBe(1);
  });

  it('propagates a failing append so the transaction rolls back', () => {
    const { deps } = fixture();
    const uow = {
      audit: {
        append: () => {
          throw new Error('disk full');
        },
      },
    } as unknown as UnitOfWork;
    expect(() => writeAudit(uow, { ...base, actor: agent, visibility: 'admin' }, deps)).toThrow(
      'disk full',
    );
  });
});
