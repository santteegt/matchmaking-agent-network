import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, webMember, type Client, type WebClient } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import {
  createListing,
  decide,
  endorseOk,
  expectStatus,
  getListing,
  getNegotiation,
  listingBody,
  message,
  openNegotiation,
  proposeOk,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import { countInsideUntrusted, type Json } from '../support/json.js';

/**
 * Text hygiene over the API and the contact form (feature 003, T310; FR-209 to FR-211): every
 * member-authored text field refuses the bidirectional override with 422 `validation_failed`
 * naming the field, never echoing the text, storing nothing. Covers AC-3.
 */

const BAD = 'ok ‮ ok';
const NOT_ALLOWED = (field: string, cp = 'U+202E'): string =>
  `${field} contains a character that is not allowed (${cp})`;

let t: TestApp;
let seller: Client;
let buyer: Client;

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
});

afterEach(async () => {
  await t.close();
});

/** Rows and events a refused request must leave alone. */
function snapshot(): Record<string, number> {
  return {
    listings: t.count('listings'),
    negotiations: t.count('negotiations'),
    versions: t.count('proposal_versions'),
    messages: t.count('messages'),
    decisions: t.count('decisions'),
    events: t.count('inbox_events'),
    policies: t.count('private_policies'),
    audit: t.count('audit_entries'),
  };
}

const counter = (c: Client, key: string): number =>
  t.row<{ n: number }>(
    'SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit_counters WHERE credential_id = ? AND limit_key = ?',
    c.credentialId,
    key,
  )?.n ?? 0;

/** One refusal: 422 `validation_failed`, the exact message, no echo, nothing stored. */
async function expectRefused(
  field: string,
  attempt: () => Promise<ApiResponse>,
  cp = 'U+202E',
  needle = BAD,
): Promise<ApiResponse> {
  const before = snapshot();
  const res = await attempt();
  expectStatus(res, 422, 'validation_failed');
  expect(res.data.message, field).toBe(NOT_ALLOWED(field, cp));
  expect(res.text, field).not.toContain(needle);
  expect(snapshot(), field).toEqual(before);
  return res;
}

function expectNoTraceInAudit(ch = '‮'): void {
  expect(
    t.count(
      'audit_entries',
      "instr(detail, ?) > 0 OR instr(coalesce(untrusted, ''), ?) > 0",
      ch,
      ch,
    ),
  ).toBe(0);
}

describe('[hygiene] listings', () => {
  it('refuses the override in title, description and price_note on create and on edit', async () => {
    const listing = await createListing(seller);
    const patch = (body: Json) => () => seller.patch(`/v1/listings/${listing.id}`, body);
    const post = (over: Json) => () => seller.post('/v1/listings', listingBody(over));

    await expectRefused('title', post({ title: BAD }));
    await expectRefused('description', post({ description: BAD }));
    await expectRefused('price_note', post({ price_note: BAD }));
    await expectRefused('title', patch({ title: BAD }));
    await expectRefused('description', patch({ description: BAD }));
    await expectRefused('price_note', patch({ price_note: BAD }));

    expect(await getListing(seller, listing.id)).toMatchObject({
      untrusted: { title: 'Steam key: Hades II' },
    });
    expectNoTraceInAudit();
  });

  it('refuses tab in title (single line) and accepts CRLF in description and U+200F', async () => {
    await expectRefused(
      'title',
      () => seller.post('/v1/listings', listingBody({ title: 'a\tb' })),
      'U+0009',
      'a\tb',
    );
    await expectRefused(
      'price_note',
      () => seller.post('/v1/listings', listingBody({ price_note: 'a\nb' })),
      'U+000A',
      'a\nb',
    );

    const ok = await seller.post(
      '/v1/listings',
      listingBody({ description: 'line one\r\nline two‏' }),
    );
    expectStatus(ok, 201);
  });

  it('stores the U+200D emoji sequence in a title unchanged, inside untrusted', async () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467} keys';
    const listing = await createListing(seller, { title: family });
    const view = await getListing(buyer, listing.id);
    expect(countInsideUntrusted(view, family)).toBeGreaterThan(0);
  });

  it('does not count a refused listing against listings_per_day', async () => {
    const before = counter(seller, 'listings_per_day');
    await expectRefused('title', () => seller.post('/v1/listings', listingBody({ title: BAD })));
    expect(counter(seller, 'listings_per_day')).toBe(before);
  });
});

describe('[hygiene] negotiation text', () => {
  it('refuses the override in every terms text and in the opening message', async () => {
    const service = await createListing(seller, { kind: 'service', availability: null });
    const open = (c: Client, body: Json) => () =>
      c.post('/v1/negotiations', { listing_id: service.id, ...body });
    const base = (over: Json = {}) =>
      terms({ quantity: null, scope: 'Two hours of coaching', ...over });

    await expectRefused('terms.scope', open(buyer, { terms: base({ scope: BAD }) }));
    await expectRefused('terms.delivery', open(buyer, { terms: base({ delivery: BAD }) }));
    await expectRefused('terms.conditions', open(buyer, { terms: base({ conditions: BAD }) }));
    await expectRefused('message', open(buyer, { terms: base(), message: BAD }));
    await expectRefused('message', open(buyer, { message: BAD }));
    expectNoTraceInAudit();
  });

  it('refuses the override in a counter and does not store the version', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    await expectRefused('terms.delivery', () =>
      seller.post(`/v1/negotiations/${nid}/proposals`, {
        expected_version: 1,
        terms: terms({ amount: '10.00', delivery: BAD }),
      }),
    );
    expect((await getNegotiation(seller, nid)).current_version_no).toBe(1);
  });

  it('refuses the override in a message body (both kinds), a guidance question and a decline reason', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    await expectRefused('body', () => message(seller, nid, BAD));
    await expectRefused('body', () => message(seller, nid, BAD, 'question'));
    await expectRefused('question', () =>
      seller.post(`/v1/negotiations/${nid}/guidance`, { question: BAD }),
    );
    await expectRefused('reason', () =>
      buyer.post(`/v1/negotiations/${nid}/decline`, { reason: BAD }),
    );
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    expectNoTraceInAudit();
  });

  it('refuses the override in a guidance answer and a reject reason', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    expectStatus(
      await seller.post(`/v1/negotiations/${nid}/guidance`, { question: 'May I?' }),
      201,
    );
    await expectRefused('answer', () =>
      decide(seller, nid, { kind: 'guidance_answer', answer: BAD }),
    );
    expect((await getNegotiation(seller, nid)).status).toBe('needs_guidance');
    expectStatus(await decide(seller, nid, { kind: 'guidance_answer', answer: 'Yes' }), 201);

    await endorseOk(seller, nid, 1);
    await endorseOk(buyer, nid, 1);
    await expectRefused('reason', () =>
      decide(buyer, nid, { kind: 'reject', version_no: 1, reason: BAD }),
    );
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');
    expectNoTraceInAudit();
  });

  it('refuses a control character and a lone surrogate in a message body', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    await expectRefused('body', () => message(seller, nid, 'a\u0000b'), 'U+0000', 'a\u0000b');
    // JSON.stringify writes the lone surrogate as the escape "\ud800", which the server decodes.
    await expectRefused('body', () => message(seller, nid, 'a\uD800b'), 'U+D800', 'a\uD800b');
  });

  it('stores joiners and directional marks as data, delivered only inside untrusted', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467} fine‏';

    expectStatus(await message(seller, nid, family), 201);
    expectStatus(await message(buyer, nid, family, 'question'), 201);
    expect(countInsideUntrusted(await getNegotiation(buyer, nid), family)).toBeGreaterThan(0);
    expect(countInsideUntrusted(await readAll(buyer), family)).toBeGreaterThan(0);
    await proposeOk(
      seller,
      nid,
      1,
      terms({ amount: '10.00', delivery: family, conditions: family }),
    );
  });

  it('counts a refused message against messages_per_negotiation_per_hour, as every refused message does', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const before = counter(seller, 'messages_per_negotiation_per_hour');
    await expectRefused('body', () => message(seller, nid, BAD));
    expect(counter(seller, 'messages_per_negotiation_per_hour')).toBe(before + 1);
  });
});

describe('[hygiene] policy and contact', () => {
  it('refuses the override in soft_preferences and stores no policy', async () => {
    const listing = await createListing(seller);
    await expectRefused('soft_preferences', () =>
      seller.put(`/v1/listings/${listing.id}/policy`, {
        hard_limits: { min_amount: '9.00' },
        soft_preferences: BAD,
      }),
    );
    expect(t.count('private_policies')).toBe(0);
  });

  it('refuses the override in the contact after deal (profile form) and keeps the stored contact', async () => {
    const member: WebClient = webMember(t, {
      handle: 'webfox',
      contactAfterDeal: 'signal: webfox',
    });
    const before = snapshot();
    const res = await member.submit('/app/profile/contact', { contact: BAD });
    expect(res.status).toBe(422);
    expect(res.text).toContain('data-error-code="validation_failed"');
    expect(res.text).toContain(NOT_ALLOWED('contact'));
    expect(snapshot()).toEqual(before);
    expect(
      t.row<{ c: string | null }>(
        'SELECT contact_after_deal AS c FROM members WHERE id = ?',
        member.memberId,
      )?.c,
    ).toBe('signal: webfox');
    expectNoTraceInAudit();
  });
});
