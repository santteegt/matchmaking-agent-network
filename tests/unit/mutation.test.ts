import { beforeEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { err, writeAudit } from '../../packages/core/src/index.js';
import { authenticate } from '../../apps/service/src/http/auth.js';
import { canonicalJson } from '../../apps/service/src/http/idempotency.js';
import { ok, runMutation } from '../../apps/service/src/http/mutation.js';
import type { RouteRegistrar } from '../../apps/service/src/http/routes/index.js';
import { createHarness, seedAgent, type Harness } from './helpers/service-harness.js';

let calls = 0;

/** POST /probe/things: writes one audit row ("the state change") and answers per body.mode. */
const probes: RouteRegistrar = (app) => {
  app.on(['POST', 'PUT', 'PATCH'], '/probe/things', authenticate, async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { mode?: string; n?: number };
    return runMutation(c, {}, (uow, actor, ctx) => {
      calls += 1;
      writeAudit(
        uow,
        {
          actor,
          action: 'thing.written',
          subjectKind: 'thing',
          subjectId: String(calls),
          visibility: 'participants',
          detail: { n: body.n ?? 0 },
          requestId: ctx.requestId,
        },
        c.get('deps'),
      );
      switch (body.mode) {
        case 'throw':
          throw new Error('boom: secret detail that must not leak');
        case 'conflict':
          return err('invalid_state', 'not now');
        case 'stale':
          return err('stale_version', 'stale', { details: { currentVersionNo: 3 } });
        case 'forbidden':
          return err('insufficient_scope', 'no');
        case 'created':
          return ok({ id: `thing-${calls}`, n: body.n ?? 0 }, 201);
        default:
          return ok({ id: `thing-${calls}`, n: body.n ?? 0 });
      }
    });
  });
  app.get('/probe/things', authenticate, (c) =>
    // A programming error: runMutation on a GET.
    runMutation(c, {}, () => ok({})),
  );
};

let h: Harness;
let token: string;
let other: string;

beforeEach(() => {
  calls = 0;
  h = createHarness({ routes: [probes] });
  token = seedAgent(h, { handle: 'moonfox' }).credential.token;
  other = seedAgent(h, { handle: 'quietoak' }).credential.token;
});

const post = (key: string | undefined, body: unknown, t = token, method = 'POST') =>
  h.request(method, '/probe/things', { token: t, key, body });

describe('[foundation] idempotency and the mutation runner (T039)', () => {
  it('requires an Idempotency-Key on POST, PUT and PATCH: missing or invalid is 422 validation_failed', async () => {
    for (const method of ['POST', 'PUT', 'PATCH']) {
      const res = await post(undefined, { n: 1 }, token, method);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { code: string }).code).toBe('validation_failed');
    }
    // Over 128 characters, outside printable ASCII (Latin-1 passes the header layer), empty.
    for (const bad of ['x'.repeat(129), 'caf\u00e9', '']) {
      const res = await post(bad, { n: 1 });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { code: string }).code).toBe('validation_failed');
    }
    expect((await post('x'.repeat(128), { n: 1 })).status).toBe(200);
    expect((await post('a key with spaces', { n: 2 })).status).toBe(200);
    expect(calls).toBe(2);
    expect(h.audit().filter((a) => a.action === 'thing.written')).toHaveLength(2);
  });

  it('refuses a mutation without an Idempotency-Key before running the use case', async () => {
    await post(undefined, { n: 1 });
    expect(calls).toBe(0);
    expect(h.audit()).toHaveLength(0);
  });

  it('replays an identical request with the stored status and body and Idempotent-Replayed: true', async () => {
    const first = await post('k1', { n: 1, mode: 'created' });
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    const firstBody = await first.text();

    const second = await post('k1', { n: 1, mode: 'created' });
    expect(second.status).toBe(201);
    expect(second.headers.get('idempotent-replayed')).toBe('true');
    expect(second.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    expect(await second.text()).toBe(firstBody);

    expect(calls).toBe(1);
    expect(h.audit().filter((a) => a.action === 'thing.written')).toHaveLength(1);
    expect(h.idempotencyRecordCount()).toBe(1);
  });

  it('treats key order in the JSON body as the same request', async () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}',
    );
    await post('k-order', '{"n":1,"mode":"created"}');
    const again = await post('k-order', '{"mode":"created","n":1}');
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(calls).toBe(1);
  });

  it('refuses the same key with another body, another method or another path: 422 idempotency_key_reused', async () => {
    await post('k2', { n: 1 });
    const changed = await post('k2', { n: 2 });
    expect(changed.status).toBe(422);
    expect(((await changed.json()) as { code: string }).code).toBe('idempotency_key_reused');
    expect(changed.headers.get('idempotent-replayed')).toBeNull();

    const otherMethod = await post('k2', { n: 1 }, token, 'PUT');
    expect(((await otherMethod.json()) as { code: string }).code).toBe('idempotency_key_reused');

    const otherPath = await h.request('POST', '/probe/things?x=1', {
      token,
      key: 'k2',
      body: { n: 1 },
    });
    expect(((await otherPath.json()) as { code: string }).code).toBe('idempotency_key_reused');

    expect(calls).toBe(1);
    expect(h.audit().filter((a) => a.action === 'thing.written')).toHaveLength(1);
  });

  it('keys are per credential: another credential may reuse a key', async () => {
    await post('shared', { n: 1 });
    const res = await post('shared', { n: 99 }, other);
    expect(res.status).toBe(200);
    expect(res.headers.get('idempotent-replayed')).toBeNull();
    expect(calls).toBe(2);
  });

  it('rolls back everything when the use case throws, answers 500 without a stack, and a retry runs again', async () => {
    const res = await post('k-throw', { n: 1, mode: 'throw' });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('boom');
    expect(text).not.toContain('secret detail');
    expect(text).not.toContain('at ');
    const body = JSON.parse(text) as { code: string; request_id: string };
    expect(body.code).toBe('internal');
    expect(res.headers.get('x-request-id')).toBe(body.request_id);
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);

    expect(h.audit()).toHaveLength(0);
    expect(h.idempotencyRecordCount()).toBe(0);

    const retry = await post('k-throw', { n: 1 });
    expect(retry.status).toBe(200);
    expect(retry.headers.get('idempotent-replayed')).toBeNull();
    expect(calls).toBe(2);
    expect(h.audit().filter((a) => a.action === 'thing.written')).toHaveLength(1);
  });

  it('stores 409 and 422 refusals so a retry replays them, and commits the refusal audit writes', async () => {
    const first = await post('k-409', { n: 1, mode: 'conflict' });
    expect(first.status).toBe(409);
    expect(((await first.json()) as { code: string }).code).toBe('invalid_state');
    expect(h.audit().filter((a) => a.action === 'thing.written')).toHaveLength(1);
    expect(h.idempotencyRecordCount()).toBe(1);

    const replay = await post('k-409', { n: 1, mode: 'conflict' });
    expect(replay.status).toBe(409);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(calls).toBe(1);

    const stale = await post('k-stale', { mode: 'stale' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'stale_version', current_version_no: 3 });
    const staleReplay = await post('k-stale', { mode: 'stale' });
    expect(staleReplay.headers.get('idempotent-replayed')).toBe('true');
    expect(await staleReplay.json()).toMatchObject({ current_version_no: 3 });
  });

  it('never stores a 403 refusal, so the same key can succeed on retry', async () => {
    const refused = await post('k-403', { mode: 'forbidden' });
    expect(refused.status).toBe(403);
    expect(h.idempotencyRecordCount()).toBe(0);
    const retry = await post('k-403', { mode: 'forbidden' });
    expect(retry.headers.get('idempotent-replayed')).toBeNull();
    expect(calls).toBe(2);
  });

  it('answers 401 before looking at the key, and stores nothing for a refused credential', async () => {
    const res = await h.request('POST', '/probe/things', { key: 'k', body: {} });
    expect(res.status).toBe(401);
    expect(h.idempotencyRecordCount()).toBe(0);
  });

  it('runMutation refuses non-mutating methods as a programming error (500)', async () => {
    const res = await h.request('GET', '/probe/things', { token });
    expect(res.status).toBe(500);
  });
});
