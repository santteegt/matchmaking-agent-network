import { createApp } from '../../apps/service/src/http/app.js';
import { afterEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { createRepository, migrate, openDatabase } from '@mm/db';
import { createIdGenerator, sha256Hasher } from '../../apps/service/src/adapters/index.js';
import { devConfig } from '../../apps/service/src/config.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { FakeClock } from '../support/clock.js';
import { expectStatus } from '../support/flows.js';

/**
 * The skill document routes and the identity composition (T084): the plain alias, the public
 * OpenAPI route, BASE_PATH and configured values in the served text, and the transitional wiring
 * helper being a no-op once the registry carries the identity pieces.
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe('[US2] skill document routes', () => {
  it('serves the same document at /v1/skill.md and the plain /skill.md alias, publicly', async () => {
    t = await createTestApp();
    const a = await t.request('GET', '/v1/skill.md');
    const b = await t.request('GET', '/skill.md');
    expectStatus(a, 200);
    expectStatus(b, 200);
    expect(b.text).toBe(a.text);
    expect(b.headers.get('content-type')).toContain('text/markdown');
    expect(b.headers.get('x-skill-version')).toBe(SKILL_VERSION);
  });

  it('renders the base URL with BASE_PATH and the configured limits, and no placeholders', async () => {
    t = await createTestApp({
      config: {
        PUBLIC_ORIGIN: 'https://agents.example.org',
        BASE_PATH: '/matchmaker',
        NEGOTIATION_MAX_VERSIONS: 5,
      },
    });
    const res = await t.request('GET', '/v1/skill.md');
    expectStatus(res, 200);
    expect(res.text).toContain('for example `https://agents.example.org/matchmaker`');
    expect(res.text).toContain('`GET https://agents.example.org/matchmaker/v1/openapi.json`');
    expect(res.text).toContain('at most 5 versions');
    expect(res.text).not.toContain('{{');
    expect(res.text.startsWith(`Skill-Version: ${SKILL_VERSION}\n`)).toBe(true);
  });

  it('promises nothing this build does not serve: no policy section while US5 is unbuilt (review D1)', async () => {
    t = await createTestApp();
    const spec = (await t.request('GET', '/v1/openapi.json')).data as {
      paths: Record<string, unknown>;
    };
    const doc = (await t.request('GET', '/v1/skill.md')).text;
    const servesPolicy = '/v1/listings/{listingId}/policy' in spec.paths;
    const servesHome = '/v1/home' in spec.paths;
    expect(doc.includes('### Private policy')).toBe(servesPolicy);
    expect(doc.includes('enforced by the service')).toBe(servesPolicy);
    expect(doc.includes('hard_limit_violation')).toBe(servesPolicy);
    expect(doc.includes('1. `GET /v1/home`.')).toBe(servesHome);
    expect(doc).not.toContain('<!--');
    // Every request line in an http example is one the OpenAPI document has.
    const mentioned = new Set(
      [...doc.matchAll(/^(?:GET|POST|PUT|PATCH|DELETE) (\/v1\/[^\s?]+)/gm)].map((m) => m[1]),
    );
    const known = new Set(Object.keys(spec.paths).map((p) => p.replace(/\{[^}]+\}/g, '{}')));
    for (const path of mentioned) {
      const shape = path.replace(/\/01J[A-Z0-9]+/g, '/{}').replace(/\{[^}]+\}/g, '{}');
      expect(known.has(shape), `${path} is mentioned but not served`).toBe(true);
    }
  });

  it('lists the operations with their required scopes in the endpoint reference', async () => {
    t = await createTestApp();
    const doc = (await t.request('GET', '/v1/skill.md')).text;
    expect(doc).toContain('- `GET /v1/me`:');
    expect(doc).toContain('- `POST /v1/admin/invites`:');
    expect(doc).toMatch(/- `POST \/v1\/admin\/invites`: .* Needs: scope `admin`\./);
    expect(doc).toMatch(/- `GET \/v1\/skill\.md`: .* Needs: no credential\./);
  });

  it('serves /v1/openapi.json publicly with the identity operations and their body schema names', async () => {
    t = await createTestApp();
    const spec = await t.request('GET', '/v1/openapi.json');
    expectStatus(spec, 200);
    const paths = spec.data.paths;
    expect(Object.keys(paths['/v1/me'])).toEqual(['get']);
    expect(Object.keys(paths['/v1/admin/invites']).sort()).toEqual(['get', 'post']);
    expect(Object.keys(paths['/v1/admin/invites'].post.responses).sort()).toEqual([
      '201',
      '401',
      '403',
      '422',
    ]);
    expect(
      paths['/v1/admin/invites'].post.requestBody.content['application/json'].schema.$ref,
    ).toBe('#/components/schemas/InviteCreate');
    expect(paths['/v1/skill.md'].get.security).toEqual([]);
  });
});

describe('[US2] identity wiring', () => {
  it('the repository carries the identity ports and the app registers the identity routes', async () => {
    const config = devConfig();
    const db = openDatabase(':memory:');
    migrate(db, { communityId: config.communityId, communityName: config.communityName });
    const repository = createRepository(db, config.communityId);
    expect(repository.transactions.read((uow) => Object.keys(uow))).toEqual(
      expect.arrayContaining(['invites', 'members', 'credentials', 'launchJtis', 'magicLinks']),
    );
    const app = createApp({
      config,
      db,
      clock: new FakeClock(),
      ids: createIdGenerator(),
      hasher: sha256Hasher,
      repository,
    });
    const spec = (await (await app.request('/v1/openapi.json')).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(spec.paths['/v1/me'] ?? {})).toEqual(['get']);
    expect((await app.request('/v1/me')).status).toBe(401);
    db.$client.close();
  });
});
