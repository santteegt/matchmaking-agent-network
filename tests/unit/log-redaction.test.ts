import { afterEach, describe, expect, it } from 'vitest';
import { createLogger, REDACT_PATHS } from '../../apps/service/src/http/logger.js';
import { agent } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import type { Json } from '../support/json.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';

/**
 * Logging (T119): research R14 and R5. pino's own redaction is tested through `createLogger` with an
 * in-memory sink; which fields the app logs per request is tested through the captured logger of
 * the test app (`t.logs`, a stub that records call arguments, so it cannot test redaction).
 * Tag: [polish].
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

/** The captured request log lines (`logger.info({...}, 'request')`) for one path. */
function requestLines(app: TestApp, path: string): Json[] {
  return app.logs
    .map((l) => JSON.parse(l) as Json)
    .filter((l) => l.args?.[1] === 'request' && l.args[0]?.path === path);
}

function sinkLogger(): { log: ReturnType<typeof createLogger>; lines: string[] } {
  const lines: string[] = [];
  return { log: createLogger('info', { write: (line: string) => void lines.push(line) }), lines };
}

const SECRETS = {
  bearer: 'Bearer mmk_SECRETbearer0123456789012345678901234567',
  cookie: 'mm_session=mms_SECRETcookie0123456789012345678901234567',
  setCookie: 'mm_session=mms_SECRETsetcookie01234567890123456789012; HttpOnly',
  idempotency: 'idem-SECRET-key-7731',
  csrf: 'csrf-SECRET-token-5520',
  queryToken: 'eyJSECRET.query.token.9981',
  token: 'tok-SECRET-plain-4410',
};

describe('[polish] pino redaction (T119, R14)', () => {
  it('lists a path for every header and value that can carry a secret', () => {
    const joined = REDACT_PATHS.join(' ').toLowerCase();
    for (const name of [
      'authorization',
      'cookie',
      'set-cookie',
      'idempotency-key',
      'x-csrf-token',
      'token',
    ]) {
      expect(joined, name).toContain(name);
    }
  });

  it('replaces request headers, the token query parameter and top-level secrets with [redacted]', () => {
    const { log, lines } = sinkLogger();
    log.info(
      {
        req: {
          headers: {
            authorization: SECRETS.bearer,
            cookie: SECRETS.cookie,
            'set-cookie': SECRETS.setCookie,
            'idempotency-key': SECRETS.idempotency,
            'x-csrf-token': SECRETS.csrf,
            accept: 'text/html',
          },
        },
        query: { token: SECRETS.queryToken, after: '0' },
        token: SECRETS.token,
        authorization: SECRETS.bearer,
        cookie: SECRETS.cookie,
      },
      'request',
    );

    expect(lines).toHaveLength(1);
    for (const secret of Object.values(SECRETS)) {
      expect(lines[0], secret).not.toContain(secret);
    }
    expect(lines[0]).not.toMatch(/SECRET/);
    const entry = JSON.parse(lines[0] as string) as Json;
    for (const key of [
      'authorization',
      'cookie',
      'set-cookie',
      'idempotency-key',
      'x-csrf-token',
    ]) {
      expect(entry.req.headers[key], key).toBe('[redacted]');
    }
    expect(entry.query.token).toBe('[redacted]');
    expect(entry.token).toBe('[redacted]');
    expect(entry.authorization).toBe('[redacted]');
    expect(entry.cookie).toBe('[redacted]');
    // Harmless fields stay readable.
    expect(entry.req.headers.accept).toBe('text/html');
    expect(entry.query.after).toBe('0');
    expect(entry.msg).toBe('request');
  });

  it('redacts the same keys one and two levels down', () => {
    const { log, lines } = sinkLogger();
    log.warn(
      {
        ctx: { token: SECRETS.token, authorization: SECRETS.bearer, cookie: SECRETS.cookie },
        outer: { inner: { token: SECRETS.queryToken, cookie: SECRETS.cookie } },
      },
      'nested',
    );
    expect(lines[0]).not.toMatch(/SECRET/);
    const entry = JSON.parse(lines[0] as string) as Json;
    expect(entry.ctx).toEqual({
      token: '[redacted]',
      authorization: '[redacted]',
      cookie: '[redacted]',
    });
    expect(entry.outer.inner).toEqual({ token: '[redacted]', cookie: '[redacted]' });
  });

  it('writes one JSON line per call at or above the level', () => {
    const lines: string[] = [];
    const log = createLogger('warn', { write: (line: string) => void lines.push(line) });
    log.info('dropped');
    log.error({ request_id: 'r1' }, 'kept');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ request_id: 'r1', msg: 'kept' });
  });
});

describe('[polish] request log lines of the app (T119, R14)', () => {
  it('carries request_id, method, path, status and ms, and never the query string', async () => {
    t = await createTestApp({ captureLogs: true });
    const member = agent(t, { handle: 'moonfox' });
    const res = await member.get('/v1/inbox?after=0&limit=5');
    expect(res.status).toBe(200);

    const [line] = requestLines(t, '/v1/inbox');
    expect(line, 'no request line for /v1/inbox').toBeDefined();
    expect(line?.args[0]).toMatchObject({ method: 'GET', path: '/v1/inbox', status: 200 });
    expect(typeof line?.args[0].request_id).toBe('string');
    expect(res.headers.get('x-request-id')).toBe(line?.args[0].request_id);
    expect(typeof line?.args[0].ms).toBe('number');
    const text = JSON.stringify(requestLines(t, '/v1/inbox'));
    expect(text).not.toMatch(/after=|limit=|\?/);
    for (const l of t.logs) expect(l).not.toContain(member.token);
  });
});

describe('[polish] Portal callback logging (T119, R5)', () => {
  it('logs no token, signature or query string for a valid launch and for a replay', async () => {
    t = await createTestApp({ captureLogs: true });
    const token = await launchToken(t);
    const signature = token.split('.')[2] as string;
    const callback = `${WEB_IDENTITY.portalCallback}?token=${encodeURIComponent(token)}`;
    const first = await new WebBrowser(t).get(callback, { follow: false });
    const replay = await new WebBrowser(t).get(callback, { follow: false });
    expect(first.status).toBe(303);
    // The second use of the same jti is refused: no second member or session.
    expect(replay.status).toBeGreaterThanOrEqual(300);
    expect(t.count('members')).toBe(1);
    expect(t.count('credentials')).toBe(1);

    const lines = requestLines(t, WEB_IDENTITY.portalCallback);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of t.logs) {
      expect(l).not.toContain(token);
      expect(l).not.toContain(signature);
      expect(l).not.toContain(token.split('.')[1] as string); // the claims segment
      expect(l).not.toContain('token=');
    }
    expect(lines.map((l) => l.args[0].status)).toContain(303);
  });
});
