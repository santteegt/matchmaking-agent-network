import { beforeEach, describe, expect, it } from 'vitest';
import { createRepository, migrate, openDatabase, type Db } from '../../packages/db/src/index.js';
import {
  auditEntries,
  idempotencyRecords,
  rateLimitCounters,
} from '../../packages/db/src/schema.js';
import {
  err,
  hardLimitViolation,
  ok,
  runCheckin,
  runMutation,
  writeAudit,
  type Actor,
  type MutationFn,
  type MutationRequest,
  type RateLimits,
  type RunnerDeps,
} from '../../packages/core/src/index.js';
import { createIdGenerator, sha256Hasher } from '../../apps/service/src/adapters/index.js';
import { devConfig } from '../../apps/service/src/config.js';
import { T0, TestClock, seedAgent, seedCredential } from './helpers/service-harness.js';

/**
 * The core mutation runner with no HTTP at all (analysis D8, closed 2026-11-10): a real SQLite
 * repository, a fake clock, plain request objects and plain results. The HTTP binding's header
 * mapping stays covered by `mutation.test.ts` and `rate-limit-middleware.test.ts`.
 */

const LIMITS: RateLimits = {
  listings_per_day: 1,
  turns_per_hour: 2,
  messages_per_negotiation_per_hour: 1,
  checkins_per_minute: 1,
};

let db: Db;
let clock: TestClock;
let deps: RunnerDeps;
let actor: Actor;
let seedTarget: Parameters<typeof seedCredential>[0];
let memberId: string;
let calls: number;

beforeEach(() => {
  const config = devConfig();
  db = openDatabase(':memory:');
  migrate(db, { communityId: config.communityId, communityName: config.communityName });
  clock = new TestClock(T0);
  deps = {
    clock,
    ids: createIdGenerator(),
    hasher: sha256Hasher,
    repository: createRepository(db, config.communityId),
    limits: LIMITS,
  };
  seedTarget = { db, config };
  const { member, credential } = seedAgent(seedTarget, { handle: 'moonfox' });
  memberId = member.id;
  actor = {
    kind: 'agent',
    memberId: member.id,
    credentialId: credential.id,
    scopes: credential.scopes,
    role: 'member',
    communityId: config.communityId,
  };
  calls = 0;
});

const request = (
  key: string | undefined,
  over: Partial<MutationRequest> = {},
): MutationRequest => ({
  actor,
  idempotencyKey: key,
  fingerprint: 'fp-1',
  requestId: `req-${key ?? 'none'}`,
  ...over,
});

/** A use case that writes one audit row ("the state change") and answers `answer`. */
const useCase =
  (answer: () => ReturnType<MutationFn>): MutationFn =>
  (uow, who, ctx) => {
    calls += 1;
    writeAudit(
      uow,
      {
        actor: who,
        action: 'thing.written',
        subjectKind: 'thing',
        subjectId: String(calls),
        visibility: 'participants',
        requestId: ctx.requestId,
      },
      deps,
    );
    return answer();
  };

const audits = (action: string) =>
  db
    .select()
    .from(auditEntries)
    .all()
    .filter((a) => a.action === action);
const records = () => db.select().from(idempotencyRecords).all().length;
const turnsCounted = () =>
  db
    .select()
    .from(rateLimitCounters)
    .all()
    .filter((r) => r.limitKey === 'turns_per_hour')
    .reduce((n, r) => n + r.count, 0);

describe('core mutation runner without HTTP (D8)', () => {
  it('replays an identical request and refuses the same key with another fingerprint', () => {
    const fn = useCase(() => ok({ id: `thing-${calls}` }, 201));
    const first = runMutation(deps, request('k1'), fn);
    expect(first).toMatchObject({ status: 201, replayed: false, refusal: null });
    expect(JSON.parse(first.body)).toEqual({ id: 'thing-1' });

    const replay = runMutation(deps, request('k1'), fn);
    expect(replay).toMatchObject({ status: 201, replayed: true, body: first.body });
    expect(calls).toBe(1);
    expect(audits('thing.written')).toHaveLength(1);

    const reused = runMutation(deps, request('k1', { fingerprint: 'fp-2' }), fn);
    expect(reused.status).toBe(422);
    expect(reused.refusal?.code).toBe('idempotency_key_reused');
    expect(calls).toBe(1);

    // After 24 hours the key is free again.
    clock.advance(24 * 60 * 60 * 1000);
    expect(runMutation(deps, request('k1', { fingerprint: 'fp-2' }), fn).replayed).toBe(false);
    expect(calls).toBe(2);
  });

  it('refuses a missing or malformed key with 422 validation_failed before anything runs', () => {
    const fn = useCase(() => ok({}));
    for (const key of [undefined, '', 'x'.repeat(129), 'café']) {
      const result = runMutation(deps, request(key), fn);
      expect(result.status).toBe(422);
      expect(JSON.parse(result.body)).toMatchObject({ code: 'validation_failed' });
    }
    expect(calls).toBe(0);
    expect(db.select().from(auditEntries).all()).toHaveLength(0);
  });

  it('refuses over the limit with 429, retryAfterSeconds, one admin audit entry, and nothing stored', () => {
    const rateLimit = { key: 'listings_per_day' as const };
    const fn = useCase(() => ok({ id: calls }, 201));
    expect(runMutation(deps, request('a', { rateLimit }), fn).status).toBe(201);

    const refused = runMutation(deps, request('b', { rateLimit, fingerprint: 'fp-b' }), fn);
    expect(refused.status).toBe(429);
    // 10:00 UTC: 14 hours remain in the day window.
    expect(refused.retryAfterSeconds).toBe(14 * 3600);
    expect(JSON.parse(refused.body)).toMatchObject({
      code: 'rate_limited',
      retry_after: 14 * 3600,
      request_id: 'req-b',
    });
    expect(calls).toBe(1);
    expect(records()).toBe(1);
    const rateAudit = audits('rate_limited');
    expect(rateAudit).toHaveLength(1);
    expect(rateAudit[0]).toMatchObject({ visibility: 'admin', subjectId: actor.credentialId });
    expect(rateAudit[0]!.detail).toMatchObject({ limit_key: 'listings_per_day', limit: 1 });

    // A replay is never rate-limited.
    expect(runMutation(deps, request('a', { rateLimit }), fn).replayed).toBe(true);
  });

  it('counts a hard-limit refusal against turns_per_hour like any other refusal (owner decision 2026-11-10)', () => {
    const rateLimit = { key: 'turns_per_hour' as const };
    const fn = useCase(() => hardLimitViolation('max_amount', 'over your limit'));
    const refused = runMutation(deps, request('h1', { rateLimit }), fn);
    expect(refused.status).toBe(422);
    expect(refused.refusal?.code).toBe('hard_limit_violation');
    expect(JSON.parse(refused.body)).toMatchObject({ limit: 'max_amount' });
    expect(turnsCounted()).toBe(1);
    // Stored like any 422, so its replay spends nothing.
    expect(runMutation(deps, request('h1', { rateLimit }), fn).replayed).toBe(true);
    expect(turnsCounted()).toBe(1);
    // One more turn fits (limit 2); the next is refused.
    expect(runMutation(deps, request('h2', { rateLimit, fingerprint: 'x' }), fn).status).toBe(422);
    expect(runMutation(deps, request('h3', { rateLimit, fingerprint: 'y' }), fn).status).toBe(429);
  });

  it('does not count refused listings, stores 4xx refusals but never 403, and commits the refusal writes', () => {
    const rateLimit = { key: 'listings_per_day' as const };
    const conflict = runMutation(
      deps,
      request('c1', { rateLimit }),
      useCase(() => err('invalid_state', 'not now')),
    );
    expect(conflict.status).toBe(409);
    expect(db.select().from(rateLimitCounters).all()).toHaveLength(0);
    expect(records()).toBe(1);
    expect(audits('thing.written')).toHaveLength(1);

    const forbidden = runMutation(
      deps,
      request('c2', { fingerprint: 'z' }),
      useCase(() => err('insufficient_scope', 'no')),
    );
    expect(forbidden.status).toBe(403);
    expect(records()).toBe(1);
  });

  it('re-reads the credential in the transaction: a revocation since authentication stops the mutation', () => {
    // Authentication saw a live credential; the stored row is revoked by the time the runner reads it.
    const revoked = seedCredential(seedTarget, { id: memberId }, { revokedAt: T0 });
    actor = { ...actor, credentialId: revoked.id };
    const result = runMutation(
      deps,
      request('r1'),
      useCase(() => ok({})),
    );
    expect(result.status).toBe(401);
    expect(result.refusal?.code).toBe('credential_revoked');
    expect(calls).toBe(0);
    expect(records()).toBe(0);
    const refusal = audits('credential.refused_revoked');
    expect(refusal).toHaveLength(1);
    expect(refusal[0]!.detail).toMatchObject({ stage: 'mutation' });
  });

  it('rolls everything back when the use case throws, and the key stays usable', () => {
    expect(() =>
      runMutation(
        deps,
        request('t1'),
        useCase(() => {
          throw new Error('boom');
        }),
      ),
    ).toThrow('boom');
    expect(db.select().from(auditEntries).all()).toHaveLength(0);
    expect(records()).toBe(0);
    expect(
      runMutation(
        deps,
        request('t1'),
        useCase(() => ok({})),
      ).status,
    ).toBe(200);
  });

  it('runs check-ins with checkins_per_minute, counting only successful reads', () => {
    const read = (fail: boolean) =>
      runCheckin(
        deps,
        { actor, requestId: 'req-home' },
        useCase(() => (fail ? err('validation_failed', 'bad') : ok({ home: calls }))),
      );
    expect(read(true).status).toBe(422);
    expect(read(false).status).toBe(200);
    const refused = read(false);
    expect(refused.status).toBe(429);
    expect(refused.retryAfterSeconds).toBe(60);
    expect(records()).toBe(0);
  });
});
