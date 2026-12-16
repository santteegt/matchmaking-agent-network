import { createRoute, z } from '../../apps/service/src/http/openapi.js';
import { describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import type { RouteRegistrar } from '../../apps/service/src/http/routes/index.js';
import { createHarness } from './helpers/service-harness.js';

const echo = createRoute({
  method: 'post',
  path: '/probe/echo',
  request: {
    body: {
      content: { 'application/json': { schema: z.object({ title: z.string().min(3) }).strict() } },
    },
  },
  responses: { 200: { description: 'ok' } },
});

const probes: RouteRegistrar = (app) => {
  app.openapi(echo, (c) => c.json({ title: c.req.valid('json').title }, 200));
  app.get('/probe/boom', () => {
    throw new Error('secret internal detail');
  });
};

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

describe('[foundation] HTTP skeleton (T016)', () => {
  it('answers GET /healthz with {"ok":true} and X-Skill-Version', async () => {
    const h = createHarness();
    const res = await h.request('GET', '/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    expect(res.headers.get('x-request-id')).toMatch(ULID);
  });

  it('answers 404 with the error envelope and both headers', async () => {
    const h = createHarness();
    const res = await h.request('GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    const body = (await res.json()) as { code: string; request_id: string };
    expect(body.code).toBe('not_found');
    expect(body.request_id).toBe(res.headers.get('x-request-id'));
  });

  it('gives every request its own request id', async () => {
    const h = createHarness();
    const a = await h.request('GET', '/healthz');
    const b = await h.request('GET', '/healthz');
    expect(a.headers.get('x-request-id')).not.toBe(b.headers.get('x-request-id'));
  });

  it('maps Zod failures and malformed JSON to 422 validation_failed without echoing values', async () => {
    const h = createHarness({ routes: [probes] });
    const bad = await h.request('POST', '/probe/echo', { body: { title: 'x', extra: 'PRIVATE' } });
    expect(bad.status).toBe(422);
    expect(bad.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    const body = (await bad.json()) as { code: string; message: string };
    expect(body.code).toBe('validation_failed');
    expect(body.message).toContain('json');

    const malformed = await h.request('POST', '/probe/echo', { body: '{not json' });
    expect(malformed.status).toBe(422);
    expect(((await malformed.json()) as { code: string }).code).toBe('validation_failed');

    const good = await h.request('POST', '/probe/echo', { body: { title: 'fine' } });
    expect(good.status).toBe(200);
  });

  it('answers unknown errors with 500 internal and no stack or message', async () => {
    const h = createHarness({ routes: [probes] });
    const res = await h.request('GET', '/probe/boom');
    expect(res.status).toBe(500);
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    const text = await res.text();
    expect(text).not.toContain('secret internal detail');
    expect(JSON.parse(text)).toMatchObject({ code: 'internal' });
  });

  it('serves the generated OpenAPI 3.1 document, public, with the bearer scheme', async () => {
    const h = createHarness({ routes: [probes] });
    const res = await h.request('GET', '/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    const doc = (await res.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: { securitySchemes: Record<string, unknown> };
    };
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.paths['/probe/echo']).toBeDefined();
    expect(doc.components.securitySchemes.bearerAuth).toBeDefined();
  });

  it('mounts everything under BASE_PATH and still stamps responses outside it', async () => {
    const h = createHarness({ env: { BASE_PATH: '/agent-matchmaker/' }, routes: [probes] });
    expect(h.config.basePath).toBe('/agent-matchmaker');
    expect((await h.request('GET', '/agent-matchmaker/healthz')).status).toBe(200);
    expect((await h.request('GET', '/agent-matchmaker/v1/openapi.json')).status).toBe(200);
    const good = await h.request('POST', '/agent-matchmaker/probe/echo', {
      body: { title: 'fine' },
    });
    expect(good.status).toBe(200);

    for (const path of ['/healthz', '/v1/openapi.json']) {
      const outside = await h.request('GET', path);
      expect(outside.status).toBe(404);
      expect(outside.headers.get('x-skill-version')).toBe(SKILL_VERSION);
      expect(((await outside.json()) as { code: string }).code).toBe('not_found');
    }
  });
});
