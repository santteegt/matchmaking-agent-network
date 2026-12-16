import { beforeEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import {
  RATE_LIMIT_WINDOWS,
  allow,
  err,
  windowStart,
  writeAudit,
} from '../../packages/core/src/index.js';
import { authenticate } from '../../apps/service/src/http/auth.js';
import { ok, runCheckin, runMutation } from '../../apps/service/src/http/mutation.js';
import type { RouteRegistrar } from '../../apps/service/src/http/routes/index.js';
import { T0, createHarness, seedAgent, type Harness } from './helpers/service-harness.js';

let calls = 0;

const probes: RouteRegistrar = (app) => {
  app.post('/probe/listings', authenticate, async (c) => {
    const body = (await c.req.json()) as { fail?: boolean };
    return runMutation(c, { rateLimit: { key: 'listings_per_day' } }, () => {
      calls += 1;
      return body.fail ? err('invalid_state', 'nope') : ok({ id: `l${calls}` }, 201);
    });
  });
  app.post('/probe/turns', authenticate, async (c) => {
    const body = (await c.req.json()) as { fail?: boolean };
    return runMutation(c, { rateLimit: { key: 'turns_per_hour' } }, () => {
      calls += 1;
      return body.fail ? err('negotiation_terminal', 'ended') : ok({ turn: calls });
    });
  });
  app.post('/probe/negotiations/:id/messages', authenticate, (c) =>
    runMutation(
      c,
      { rateLimit: { key: 'messages_per_negotiation_per_hour', scopeId: c.req.param('id') } },
      () => ok({ message: ++calls }, 201),
    ),
  );
  app.get('/probe/home', authenticate, (c) =>
    runCheckin(c, (uow, actor, ctx) => {
      calls += 1;
      // A check-in may write delivery bookkeeping; this stands in for last_checkin_at.
      writeAudit(
        uow,
        {
          actor,
          action: 'probe.checkin',
          subjectKind: 'credential',
          subjectId: actor.credentialId ?? '',
          visibility: 'admin',
          detail: {},
          requestId: ctx.requestId,
        },
        c.get('deps'),
      );
      return c.req.query('fail') ? err('validation_failed', 'bad query') : ok({ home: calls });
    }),
  );
};

let h: Harness;
let token: string;
let credentialId: string;

beforeEach(() => {
  calls = 0;
  h = createHarness({
    routes: [probes],
    env: {
      RATE_LISTINGS_PER_DAY: '2',
      RATE_TURNS_PER_HOUR: '2',
      RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: '1',
      RATE_CHECKINS_PER_MINUTE: '2',
    },
  });
  const { credential } = seedAgent(h, { handle: 'moonfox' });
  token = credential.token;
  credentialId = credential.id;
});

const listing = (key: string, body: object = {}, t = token) =>
  h.request('POST', '/probe/listings', { token: t, key, body });
const rateAudits = () => h.audit().filter((a) => a.action === 'rate_limited');

describe('rate-limit decision (pure, core rule used by the HTTP layer; review D12)', () => {
  it('allows below the limit and reports the seconds to the window end otherwise', () => {
    const start = windowStart('checkins_per_minute', T0 + 1234);
    expect(start).toBe(T0);
    expect(allow(1, 2, T0 + 10, start, 60_000)).toEqual({ ok: true });
    expect(allow(2, 2, T0 + 10_000, start, 60_000)).toEqual({ ok: false, retryAfterSeconds: 50 });
    expect(allow(2, 2, T0 + 59_999, start, 60_000)).toEqual({ ok: false, retryAfterSeconds: 1 });
  });

  it('uses the windows of FR-006a: day, hour, hour per negotiation, minute', () => {
    expect(RATE_LIMIT_WINDOWS).toEqual({
      listings_per_day: 86_400_000,
      turns_per_hour: 3_600_000,
      messages_per_negotiation_per_hour: 3_600_000,
      checkins_per_minute: 60_000,
    });
  });
});

describe('[foundation] rate limiting in the mutation runner (T040)', () => {
  it('refuses over the limit with 429, Retry-After, retry_after, one admin audit entry, and changes nothing', async () => {
    expect((await listing('a')).status).toBe(201);
    expect((await listing('b')).status).toBe(201);
    expect(calls).toBe(2);
    const countersBefore = h.counters();
    const recordsBefore = h.idempotencyRecordCount();

    // 10:00:00 is 10 hours after the day window opened: 14 hours remain.
    const res = await listing('c');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe(String(14 * 3600));
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    const body = (await res.json()) as { code: string; retry_after: number; request_id: string };
    expect(body).toMatchObject({ code: 'rate_limited', retry_after: 14 * 3600 });
    expect(res.headers.get('x-request-id')).toBe(body.request_id);

    expect(calls).toBe(2); // the use case did not run
    expect(h.counters()).toEqual(countersBefore); // nothing incremented
    expect(h.idempotencyRecordCount()).toBe(recordsBefore); // not stored
    expect(h.audit().filter((a) => a.action !== 'rate_limited')).toHaveLength(0);
    const audits = rateAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      visibility: 'admin',
      actorKind: 'agent',
      actorCredentialId: credentialId,
      subjectKind: 'credential',
      subjectId: credentialId,
      requestId: body.request_id,
    });
    expect(audits[0]!.detail).toMatchObject({ limit_key: 'listings_per_day', limit: 2 });

    await listing('d');
    expect(rateAudits()).toHaveLength(2); // one entry per refusal
  });

  it('rolls the window over with the clock, and a refused key is not burned', async () => {
    await listing('a');
    await listing('b');
    expect((await listing('retry-me')).status).toBe(429);

    h.clock.advance(14 * 3600 * 1000); // midnight UTC: the next day window
    const retry = await listing('retry-me');
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBeNull();
    expect(h.counters().filter((c) => c.limitKey === 'listings_per_day')).toHaveLength(2);
    expect(
      h
        .counters()
        .map((c) => c.count)
        .sort(),
    ).toEqual([1, 2]);
  });

  it('reports at least one second when the window ends within the second', async () => {
    h.clock.set(T0 + 59_500);
    await h.request('GET', '/probe/home', { token });
    await h.request('GET', '/probe/home', { token });
    const res = await h.request('GET', '/probe/home', { token });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('1');
  });

  it('does not rate-limit an idempotent replay, even at the limit', async () => {
    await listing('a');
    await listing('b');
    expect((await listing('c')).status).toBe(429);
    const replay = await listing('a');
    expect(replay.status).toBe(201);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(rateAudits()).toHaveLength(1);
  });

  it('counts refused turns like successful ones, but not their replays (review D9)', async () => {
    const turn = (key: string, body: object = {}) =>
      h.request('POST', '/probe/turns', { token, key, body });
    expect((await turn('f1', { fail: true })).status).toBe(409);
    // The stored refusal replays without spending the budget again.
    const replay = await turn('f1', { fail: true });
    expect(replay.status).toBe(409);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect((await turn('ok1')).status).toBe(200);
    // Limit 2: one refusal and one success used it up.
    expect((await turn('f2', { fail: true })).status).toBe(429);
    expect(rateAudits()).toHaveLength(1);
  });

  it('counts only successful listings: listing refusals by the use case do not consume the limit', async () => {
    for (const key of ['f1', 'f2', 'f3'])
      expect((await listing(key, { fail: true })).status).toBe(409);
    expect(h.counters()).toHaveLength(0);
    expect((await listing('ok1')).status).toBe(201);
    expect((await listing('ok2')).status).toBe(201);
    expect((await listing('ok3')).status).toBe(429);
  });

  it('counts per credential and per limit key', async () => {
    const other = seedAgent(h, { handle: 'quietoak' }).credential.token;
    await listing('a');
    await listing('b');
    expect((await listing('c')).status).toBe(429);
    expect((await listing('c', {}, other)).status).toBe(201);
    // Another key on the same credential has its own counter.
    expect((await h.request('POST', '/probe/turns', { token, key: 't1', body: {} })).status).toBe(
      200,
    );
  });

  it('keys the message limit by negotiation', async () => {
    const msg = (negotiation: string, key: string) =>
      h.request('POST', `/probe/negotiations/${negotiation}/messages`, { token, key, body: {} });
    expect((await msg('NEG_A', '1')).status).toBe(201);
    expect((await msg('NEG_A', '2')).status).toBe(429);
    expect((await msg('NEG_B', '3')).status).toBe(201);
    const audits = rateAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.detail).toMatchObject({
      limit_key: 'messages_per_negotiation_per_hour',
      scope_id: 'NEG_A',
    });
  });
});

describe('[foundation] rate limiting of check-ins (T040)', () => {
  it('allows checkins_per_minute, refuses the next with 429 and an audit entry, and rolls over', async () => {
    expect((await h.request('GET', '/probe/home', { token })).status).toBe(200);
    expect((await h.request('GET', '/probe/home', { token })).status).toBe(200);
    const counters = h.counters();

    const refused = await h.request('GET', '/probe/home', { token });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
    expect(await refused.json()).toMatchObject({ code: 'rate_limited', retry_after: 60 });
    expect(calls).toBe(2);
    expect(h.counters()).toEqual(counters);
    expect(rateAudits()).toHaveLength(1);
    expect(rateAudits()[0]!.detail).toMatchObject({ limit_key: 'checkins_per_minute', limit: 2 });
    // The two successful check-ins wrote their bookkeeping row; the refusal wrote only its audit entry.
    expect(h.audit().filter((a) => a.action === 'probe.checkin')).toHaveLength(2);

    h.clock.advance(60_000);
    const next = await h.request('GET', '/probe/home', { token });
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ home: 3 });
  });

  it('needs no Idempotency-Key and does not count a failed read', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await h.request('GET', '/probe/home?fail=1', { token })).status).toBe(422);
    }
    expect(h.counters()).toHaveLength(0);
    expect((await h.request('GET', '/probe/home', { token })).status).toBe(200);
    expect(h.idempotencyRecordCount()).toBe(0);
  });
});
