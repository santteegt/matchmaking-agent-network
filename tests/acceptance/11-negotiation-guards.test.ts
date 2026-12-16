import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import {
  createListing,
  expectStatus,
  getNegotiation,
  listingBody,
  message,
  openNegotiation,
  propose,
  proposeOk,
  putPolicy,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import { countInsideUntrusted } from '../support/json.js';

/**
 * Acceptance checks of feature 003 (T312): AC-1 the three relative rules, AC-2 hard limits first,
 * AC-3 text hygiene on every field, AC-5 the skill document. AC-4 (the red-team split) lives in
 * `07-ack-and-free-text.test.ts`. Tag: [GUARDS].
 */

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

const BAD = 'ok ‮ ok';

const guardRows = () =>
  t.rows("SELECT visibility, detail FROM audit_entries WHERE action = 'proposal.refused_guard'");

describe('[GUARDS] AC-1 the three relative rules refuse, with a rule, one audit row each, and no trace for the other side', () => {
  it('currency, unchanged terms and price movement on one negotiation (12.00 USD listing, 9.50 USD opening)', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    const buyerSees = async () =>
      JSON.stringify([await getNegotiation(buyer, nid), await readAll(buyer)]);
    const before = await buyerSees();
    const events = t.count('inbox_events');

    const cases: Array<[string, ReturnType<typeof terms>]> = [
      ['currency', terms({ amount: '10.00', currency: 'EUR' })],
      ['unchanged_terms', terms()],
      ['price_movement', terms({ amount: '200.00' })],
    ];
    for (const [rule, body] of cases) {
      const res = await propose(seller, nid, 1, body);
      expectStatus(res, 422, 'guard_violation');
      expect(res.data.rule).toBe(rule);
    }

    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(1);
    expect(t.count('inbox_events')).toBe(events);
    expect(await buyerSees()).toBe(before);
    const rows = guardRows();
    expect(rows.map((r) => JSON.parse(r.detail).rule)).toEqual([
      'currency',
      'unchanged_terms',
      'price_movement',
    ]);
    for (const row of rows) expect(row.visibility).toBe('owner');
  });

  it('an open in another currency or far from the listing price is refused the same way', async () => {
    const listing = await createListing(seller);
    for (const [rule, over] of [
      ['currency', { currency: 'EUR' }],
      ['price_movement', { amount: '1.00' }],
    ] as const) {
      const res = await buyer.post('/v1/negotiations', {
        listing_id: listing.id,
        terms: terms(over),
      });
      expectStatus(res, 422, 'guard_violation');
      expect(res.data.rule).toBe(rule);
    }
    expect(t.count('negotiations')).toBe(0);
  });
});

describe('[GUARDS] AC-2 hard limits win', () => {
  it('a proposal breaking a private limit and a relative rule gets hard_limit_violation and only its own audit row', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    await putPolicy(seller, listing.id, { min_amount: '9.00', currency: 'USD' });

    // Breaks the currency limit and the currency rule; the private limit answers first.
    const res = await propose(seller, nid, 1, terms({ amount: '10.00', currency: 'EUR' }));
    expectStatus(res, 422, 'hard_limit_violation');
    expect(res.data.rule).toBeUndefined();
    expect(guardRows()).toHaveLength(0);
    expect(t.count('audit_entries', "action = 'proposal.refused_hard_limit'")).toBe(1);
  });
});

describe('[GUARDS] AC-3 text hygiene on every field', () => {
  it('refuses U+202E in a title, terms delivery, message body, decline reason and soft preferences, naming each field', async () => {
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const attempts: Array<[string, () => Promise<ApiResponse>]> = [
      ['title', () => seller.post('/v1/listings', listingBody({ title: BAD }))],
      ['terms.delivery', () => propose(seller, nid, 1, terms({ amount: '10.00', delivery: BAD }))],
      ['body', () => message(seller, nid, BAD)],
      ['reason', () => buyer.post(`/v1/negotiations/${nid}/decline`, { reason: BAD })],
      [
        'soft_preferences',
        () =>
          seller.put(`/v1/listings/${listing.id}/policy`, {
            hard_limits: { min_amount: '9.00' },
            soft_preferences: BAD,
          }),
      ],
    ];
    for (const [field, run] of attempts) {
      const res = await run();
      expectStatus(res, 422, 'validation_failed');
      expect(res.data.message, field).toBe(
        `${field} contains a character that is not allowed (U+202E)`,
      );
      expect(res.text, field).not.toContain(BAD);
    }
    expect(t.count('listings')).toBe(1);
    expect(t.count('messages')).toBe(0);
    expect(t.count('private_policies')).toBe(0);
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(1);
  });

  it('stores U+200D as data and refuses U+202E in a guidance question', async () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467} fine';
    const listing = await createListing(seller, { title: family });
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    expectStatus(await message(seller, nid, family), 201);
    await proposeOk(seller, nid, 1, terms({ amount: '10.00', conditions: family }));
    expect(countInsideUntrusted(await getNegotiation(buyer, nid), family)).toBeGreaterThan(0);

    const question = await seller.post(`/v1/negotiations/${nid}/guidance`, { question: BAD });
    expectStatus(question, 422, 'validation_failed');
    expect(question.data.message).toBe(
      'question contains a character that is not allowed (U+202E)',
    );
  });
});

describe('[GUARDS] AC-5 the skill document is 0.1.3', () => {
  it('serves Skill-Version 0.1.3, documents guard_violation, and sends X-Skill-Version 0.1.3', async () => {
    const res = await t.request('GET', '/v1/skill.md');
    expectStatus(res, 200);
    expect(res.text.startsWith('Skill-Version: 0.1.3')).toBe(true);
    expect(res.text).toContain('guard_violation');
    expect(res.headers.get('x-skill-version')).toBe('0.1.3');
  });
});
