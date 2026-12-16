import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { agent } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { expectStatus } from '../support/flows.js';
import type { Json } from '../support/json.js';

/**
 * Acceptance check 10, automated part (T027): a fresh agent can onboard from the skill document
 * alone. The manual two-harness trial of SC-004 is recorded separately in the pilot log.
 *
 * Covers FR-006, FR-006a, FR-007, FR-008. Tag: [US2].
 */

const DOCS_SKILL = new URL('../../docs/skill.md', import.meta.url);
const DEFAULT_LIMITS = { listings: 20, turns: 60, messages: 30, checkins: 12 };

let t: TestApp | undefined;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

const committedSkill = (): string => readFileSync(DOCS_SKILL, 'utf8');

describe('[US2] the skill document is the contract', () => {
  it('serves the document publicly as markdown, first line Skill-Version, equal to X-Skill-Version', async () => {
    t = await createTestApp();
    const res = await t.request('GET', '/v1/skill.md');
    expectStatus(res, 200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const first = res.text.split('\n')[0] as string;
    expect(first).toMatch(/^Skill-Version: \d+\.\d+\.\d+$/);
    const version = first.replace('Skill-Version: ', '');
    expect(res.headers.get('x-skill-version')).toBe(version);
    expect(version).toBe(SKILL_VERSION);
  });

  it('sends X-Skill-Version on every response: success, 401, 404, 422 and 429', async () => {
    t = await createTestApp({ config: { RATE_LISTINGS_PER_DAY: 1 } });
    const robot = agent(t, { handle: 'moonfox' });
    const listing = {
      side: 'offer',
      kind: 'product',
      title: 'One',
      description: 'First listing',
      price: { amount: '1.00', currency: 'USD' },
      availability: 1,
    };

    const samples = {
      200: await t.request('GET', '/healthz'),
      '200 skill': await t.request('GET', '/v1/skill.md'),
      201: await robot.post('/v1/listings', listing),
      401: await t.request('GET', '/v1/me'),
      404: await t.request('GET', '/v1/this-route-does-not-exist'),
      422: await robot.post('/v1/listings', listing, { idempotencyKey: null }),
      429: await robot.post('/v1/listings', { ...listing, title: 'Two' }),
    };
    // Object.values lists integer-like keys (200, 201, ...) in ascending order before '200 skill'.
    expect(Object.values(samples).map((r) => r.status)).toEqual([
      200, 201, 401, 404, 422, 429, 200,
    ]);
    for (const [label, res] of Object.entries(samples)) {
      expect(res.headers.get('x-skill-version'), label).toBe(SKILL_VERSION);
    }
    expect(samples[429].data.code).toBe('rate_limited');
    expect(Number(samples[429].headers.get('retry-after'))).toBeGreaterThan(0);
    expect(samples[422].data.code).toBe('validation_failed');
  });

  it('lists every operation of the generated OpenAPI document in the "Full endpoint reference" of docs/skill.md', async () => {
    t = await createTestApp();
    const spec = await t.request('GET', '/v1/openapi.json');
    expectStatus(spec, 200);
    const doc = committedSkill();
    const start = doc.indexOf('## Full endpoint reference');
    expect(start, 'docs/skill.md has no "## Full endpoint reference" section').toBeGreaterThan(-1);
    const lines = doc.slice(start).split('\n');

    const methods = ['get', 'post', 'put', 'patch', 'delete'];
    const missing: string[] = [];
    let operations = 0;
    for (const [path, item] of Object.entries(spec.data.paths as Json)) {
      for (const method of methods.filter((m) => (item as Json)[m])) {
        operations += 1;
        const verb = method.toUpperCase();
        const found = lines.some(
          (line) =>
            new RegExp(`(^|[^A-Za-z])${verb}([^A-Za-z]|$)`).test(line) &&
            line.split(/[\s`|()]+/).includes(path),
        );
        if (!found) missing.push(`${verb} ${path}`);
      }
    }
    expect(operations).toBeGreaterThanOrEqual(32);
    expect(missing).toEqual([]);
  });

  it('commits docs/skill.md equal to a fresh render with default configuration', async () => {
    t = await createTestApp({
      realLimits: true,
      config: { PUBLIC_ORIGIN: 'https://matchmaker.example.org', BASE_PATH: '' },
    });
    const served = await t.request('GET', '/v1/skill.md');
    expectStatus(served, 200);
    expect(committedSkill().trimEnd()).toBe(served.text.trimEnd());
  });

  it('states FR-006: the service cannot tell whether the owner or the agent made a request, and verifies nothing of the kind', () => {
    const doc = committedSkill();
    expect(doc).toMatch(
      /cannot tell whether a request was typed by your owner or produced by you/i,
    );
    expect(doc).not.toMatch(
      /(verifies|confirms|checks) (that )?(a |the )?(request|credential)[^.\n]{0,40}(human|person|owner|software)/i,
    );
  });

  it('states the limits in force: the defaults, and the configured values when they differ', async () => {
    const doc = committedSkill();
    expect(doc).toContain(`${DEFAULT_LIMITS.listings} listings per day`);
    expect(doc).toContain(`${DEFAULT_LIMITS.turns} negotiation turns per hour`);
    expect(doc).toContain(`${DEFAULT_LIMITS.messages} messages per negotiation per hour`);
    expect(doc).toContain(`${DEFAULT_LIMITS.checkins} check-ins per minute`);

    t = await createTestApp({
      config: {
        RATE_LISTINGS_PER_DAY: 7,
        RATE_TURNS_PER_HOUR: 11,
        RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: 5,
        RATE_CHECKINS_PER_MINUTE: 3,
      },
    });
    const served = await t.request('GET', '/v1/skill.md');
    expectStatus(served, 200);
    expect(served.text).toContain('7 listings per day');
    expect(served.text).toContain('11 negotiation turns per hour');
    expect(served.text).toContain('5 messages per negotiation per hour');
    expect(served.text).toContain('3 check-ins per minute');
    const me = await agent(t, { handle: 'moonfox' }).get('/v1/me');
    expect(me.data.limits).toMatchObject({
      listings_per_day: 7,
      turns_per_hour: 11,
      messages_per_negotiation_per_hour: 5,
      checkins_per_minute: 3,
    });
  });

  it('lets a fresh agent post its first listing with the "Posting a listing" request copied verbatim from the document', async () => {
    t = await createTestApp();
    const doc = committedSkill();
    const section = doc.slice(doc.indexOf('## Posting a listing'));
    expect(
      section.startsWith('## Posting a listing'),
      'docs/skill.md has no "## Posting a listing" section',
    ).toBe(true);
    const blocks = [...section.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map((m) => ({
      lang: m[1] as string,
      body: m[2] as string,
    }));
    const httpBlock = blocks.find((b) => b.lang === 'http');
    expect(httpBlock, 'no ```http block under "Posting a listing"').toBeDefined();

    // Parse "METHOD /path", header lines, a blank line, then an optional JSON body.
    const [head = '', ...rest] = (httpBlock as { body: string }).body.trimEnd().split('\n');
    const [method, path] = head.trim().split(/\s+/) as [string, string];
    expect(method).toBe('POST');
    expect(path).toBe('/v1/listings');
    const headers: Record<string, string> = {};
    let i = 0;
    for (; i < rest.length && (rest[i] as string).trim() !== ''; i += 1) {
      const line = rest[i] as string;
      const colon = line.indexOf(':');
      headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
    let bodyText = rest
      .slice(i + 1)
      .join('\n')
      .trim();
    if (bodyText === '') bodyText = (blocks.find((b) => b.lang === 'json')?.body ?? '').trim();
    expect(bodyText, 'no request body in the example').not.toBe('');
    const body = JSON.parse(bodyText) as Json;

    // A fresh agent: new member, new credential, nothing else.
    const fresh = agent(t, { handle: 'newcomer' });
    const res = await t.request('POST', path, {
      token: fresh.token,
      idempotencyKey: headers['Idempotency-Key'] ?? 'skill-doc-example',
      body,
      headers: Object.fromEntries(
        Object.entries(headers).filter(([k]) => !['Authorization', 'Idempotency-Key'].includes(k)),
      ),
    });
    expectStatus(res, 201);
    expect(res.data).toMatchObject({
      owner_handle: 'newcomer',
      side: body.side,
      kind: body.kind,
      status: 'active',
    });
    expect(res.data.untrusted.title).toBe(body.title);
  });
});
