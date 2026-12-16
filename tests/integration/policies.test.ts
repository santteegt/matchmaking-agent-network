import { Policy } from '@mm/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, seedListing, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import {
  approve,
  approveOk,
  createListing,
  endorse,
  endorseOk,
  expectStatus,
  getNegotiation,
  openNegotiation,
  propose,
  proposeOk,
  putPolicy,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Private policies and hard-limit enforcement (T092).
 *
 * Covers FR-012, FR-013; US5 scenarios 1 to 3; data-model "private_policies"; owner decision 4
 * (policies are keyed by (listing, member): the listing owner and any counterparty each hold their
 * own) and the owner ruling of 2026-11-09 (approvals are checked against the limits in force).
 * Tag: [US5].
 */

let t: TestApp;
let seller: Client; // listing owner
let buyer: Client; // counterparty
let other: Client; // unrelated member
let root: Client; // admin who is not a participant

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
  other = agent(t, { handle: 'brightfin' });
  root = admin(t, { handle: 'overseer' });
});

afterEach(async () => {
  await t.close();
});

const policyUrl = (listingId: string): string => `/v1/listings/${listingId}/policy`;

const put = (c: Client, listingId: string, body: Json) => c.put(policyUrl(listingId), body);

const policyRows = (listingId: string): number =>
  t.count('private_policies', 'listing_id = ?', listingId);

/** The turn counter of a credential, summed over windows. */
const turns = (c: Client): number =>
  t.row<{ n: number }>(
    "SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit_counters WHERE credential_id = ? AND limit_key = 'turns_per_hour'",
    c.credentialId,
  )?.n ?? 0;

const refusals = (memberId: string): Json[] =>
  t.rows(
    "SELECT action, visibility, detail FROM audit_entries WHERE action LIKE '%refused_hard_limit' AND actor_member_id = ? ORDER BY at, id",
    memberId,
  );

interface State {
  negotiations: number;
  versions: number;
  endorsements: number;
  decisions: number;
  events: number;
  deals: number;
}

const state = (): State => ({
  negotiations: t.count('negotiations'),
  versions: t.count('proposal_versions'),
  endorsements: t.count('endorsements'),
  decisions: t.count('decisions'),
  events: t.count('inbox_events'),
  deals: t.count('deals'),
});

const TRACES = ['hard_limit', 'min_amount', 'max_amount', 'max_quantity', 'refus', 'violat'];

/** Everything `who` can read, as one lowercase string, and the check that no refusal leaks into it. */
async function expectNothingVisible(who: Client, nid: string | null, ...values: string[]) {
  const parts: Json[] = [
    (await who.get('/v1/home')).data,
    (await who.get('/v1/negotiations')).data,
    await readAll(who),
  ];
  if (nid) parts.push(await getNegotiation(who, nid));
  const text = JSON.stringify(parts).toLowerCase();
  for (const trace of [...TRACES, ...values]) expect(text).not.toContain(trace.toLowerCase());
}

/**
 * A refusal: 422 `hard_limit_violation` naming `limit`, no state change, owner-only audit, and one
 * counted turn (owner decision 2026-11-10: a hard-limit refusal spends `turns_per_hour` like any
 * other use-case refusal; every guarded operation counts against that limit).
 */
async function expectRefusal(
  actor: Client,
  attempt: () => Promise<ApiResponse>,
  limit: string,
): Promise<void> {
  const before = { state: state(), turns: turns(actor), audited: refusals(actor.memberId).length };
  const res = await attempt();
  expectStatus(res, 422, 'hard_limit_violation');
  expect(res.data.limit).toBe(limit);
  expect(state()).toEqual(before.state);
  expect(turns(actor)).toBe(before.turns + 1);
  const trail = refusals(actor.memberId);
  expect(trail).toHaveLength(before.audited + 1);
  expect(trail.at(-1)?.visibility).toBe('owner');
}

describe('[US5] PUT and GET /v1/listings/{id}/policy (FR-012)', () => {
  it('stores one policy per (listing, member): the owner and any other member each hold their own, a second PUT replaces', async () => {
    const listing = await createListing(seller, { availability: 5 });

    const first = await put(seller, listing.id, {
      hard_limits: { min_amount: '9.00', max_quantity: 3, currency: 'USD' },
      soft_preferences: 'prefers Discord DM delivery',
    });
    expectStatus(first, 200);
    expect(Policy.safeParse(first.data).success).toBe(true);
    expect(first.data).toMatchObject({
      listing_id: listing.id,
      hard_limits: { min_amount: '9.00', max_quantity: 3, currency: 'USD' },
      soft_preferences: 'prefers Discord DM delivery',
      updated_at: t.clock.iso(),
    });

    // The counterparty and an uninvolved member set their own limits on someone else's listing.
    expectStatus(await put(buyer, listing.id, { hard_limits: { max_amount: '10.00' } }), 200);
    expectStatus(
      await put(other, listing.id, { hard_limits: { max_amount: '6.00' }, soft_preferences: 'x' }),
      200,
    );
    expect(policyRows(listing.id)).toBe(3);

    // A second PUT by the same member replaces the row (soft preferences cleared when omitted).
    t.clock.advance(60_000);
    const replaced = await put(seller, listing.id, { hard_limits: { min_amount: '9.25' } });
    expectStatus(replaced, 200);
    expect(replaced.data.hard_limits).toEqual({ min_amount: '9.25' });
    expect(replaced.data.soft_preferences ?? null).toBeNull();
    expect(replaced.data.updated_at).toBe(t.clock.iso());
    expect(policyRows(listing.id)).toBe(3);

    // Each member reads back only their own.
    const own = await seller.get(policyUrl(listing.id));
    expectStatus(own, 200);
    expect(own.data.hard_limits).toEqual({ min_amount: '9.25' });
    const theirs = await buyer.get(policyUrl(listing.id));
    expect(theirs.data.hard_limits).toEqual({ max_amount: '10.00' });
    expect(theirs.text).not.toContain('9.25');
    expect(theirs.text).not.toContain('prefers Discord');
  });

  it('answers 404 to a caller without a policy, admins included, and for an unknown or other-community listing', async () => {
    const listing = await createListing(seller);
    expectStatus(await seller.get(policyUrl(listing.id)), 404, 'not_found');
    await putPolicy(seller, listing.id, { min_amount: '9.00' });
    await putPolicy(root, listing.id, { max_amount: '20.00' }); // the admin's own policy
    for (const outsider of [buyer, other]) {
      expectStatus(await outsider.get(policyUrl(listing.id)), 404, 'not_found');
    }
    // The admin reads its own row only, never the seller's.
    const adminOwn = await root.get(policyUrl(listing.id));
    expectStatus(adminOwn, 200);
    expect(adminOwn.text).not.toContain('9.00');

    const unknown = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    expectStatus(await seller.get(policyUrl(unknown)), 404, 'not_found');
    expectStatus(await put(seller, unknown, { hard_limits: { min_amount: '1.00' } }), 404);
    const stranger = agent(t, { handle: 'faraway', communityId: 'other-guild' });
    const foreign = seedListing(t, stranger);
    expectStatus(await put(seller, foreign, { hard_limits: { max_amount: '5.00' } }), 404);
    expectStatus(await seller.get(policyUrl(foreign)), 404, 'not_found');
    expect(policyRows(foreign)).toBe(0);
  });

  it('refuses bad input with 422 and a missing listings:write scope with 403, storing nothing', async () => {
    const listing = await createListing(seller);
    const bad: Json[] = [
      { hard_limits: { min_amount: '10.00', max_amount: '9.00' } },
      { hard_limits: { min_amount: '9,50' } },
      { hard_limits: { max_amount: 'abc' } },
      { hard_limits: { max_amount: '-1.00' } },
      { hard_limits: { max_quantity: 0 } },
      { hard_limits: { currency: 'usd' } },
      { hard_limits: { min_amount: '1.00' }, surprise: true },
    ];
    for (const body of bad)
      expect((await put(buyer, listing.id, body)).status, JSON.stringify(body)).toBe(422);
    expectStatus(
      await put(buyer, listing.id, { hard_limits: { min_amount: '10.00', max_amount: '9.00' } }),
      422,
      'validation_failed',
    );
    expect(policyRows(listing.id)).toBe(0);

    // The boundary is allowed: min equals max.
    expectStatus(
      await put(buyer, listing.id, { hard_limits: { min_amount: '9.00', max_amount: '9.00' } }),
      200,
    );

    const reader = agent(t, { handle: 'readonly', scopes: ['read', 'negotiate', 'decide'] });
    expectStatus(
      await put(reader, listing.id, { hard_limits: { max_amount: '5.00' } }),
      403,
      'insufficient_scope',
    );
    expect((await reader.get(policyUrl(listing.id))).status).toBe(404); // read scope is enough to GET
    expect(policyRows(listing.id)).toBe(1);
  });

  it('refuses an owner policy that contradicts its own listing (policy_conflicts_listing), but not the same policy from a counterparty', async () => {
    const offer = await createListing(seller, {
      side: 'offer',
      price: { amount: '12.00', currency: 'USD' },
    });
    const want = await createListing(seller, {
      side: 'want',
      price: { amount: '12.00', currency: 'USD' },
    });

    const conflicts: [Json, Json][] = [
      [offer, { min_amount: '12.01' }], // an offer's floor above its own price
      [want, { max_amount: '11.99' }], // a want's ceiling below its own price
      [offer, { currency: 'EUR' }],
      [want, { max_amount: '20.00', currency: 'EUR' }],
    ];
    for (const [listing, limits] of conflicts) {
      expectStatus(
        await put(seller, listing.id, { hard_limits: limits }),
        422,
        'policy_conflicts_listing',
      );
    }
    expect(policyRows(offer.id) + policyRows(want.id)).toBe(0);

    // The same limits are the counterparty's own business and are accepted.
    expectStatus(await put(buyer, offer.id, { hard_limits: { min_amount: '12.01' } }), 200);
    expectStatus(await put(buyer, want.id, { hard_limits: { max_amount: '11.99' } }), 200);
    expectStatus(await put(buyer, offer.id, { hard_limits: { currency: 'EUR' } }), 200);

    // The owner's consistent policies are accepted, boundary included.
    expectStatus(
      await put(seller, offer.id, { hard_limits: { min_amount: '12.00', currency: 'USD' } }),
      200,
    );
    expectStatus(await put(seller, want.id, { hard_limits: { max_amount: '12.00' } }), 200);
  });

  it('refuses an amount limit without a currency on a listing that has no price (review D3)', async () => {
    const unpriced = await createListing(seller, { price: undefined, availability: null });
    expectStatus(
      await put(seller, unpriced.id, { hard_limits: { min_amount: '5.00' } }),
      422,
      'validation_failed',
    );
    expectStatus(
      await put(buyer, unpriced.id, { hard_limits: { max_amount: '5.00' } }),
      422,
      'validation_failed',
    );
    expectStatus(
      await put(buyer, unpriced.id, { hard_limits: { max_amount: '5.00', currency: 'USD' } }),
      200,
    );
    expectStatus(await put(buyer, unpriced.id, { hard_limits: { max_quantity: 2 } }), 200);
  });

  it('audits policy.set with visibility owner and no limit value or soft text in the detail', async () => {
    const listing = await createListing(seller);
    await putPolicy(
      seller,
      listing.id,
      { min_amount: '8.77', max_quantity: 41 },
      'soft-text-zebra-42',
    );
    const rows = t.rows(
      "SELECT actor_member_id, visibility, detail FROM audit_entries WHERE action = 'policy.set'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_member_id).toBe(seller.memberId);
    expect(rows[0].visibility).toBe('owner');
    // Compare leaves, not the raw JSON: the detail carries ULIDs (listing and request ids) that
    // can contain "41" by chance, which made a substring check flaky.
    const leaves: Array<[string, unknown]> = [];
    const walk = (value: unknown, key: string): void => {
      if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) walk(v, k);
      } else leaves.push([key, value]);
    };
    walk(JSON.parse(String(rows[0].detail)), '');
    for (const [key, value] of leaves) {
      expect(key).not.toBe('min_amount');
      expect(key).not.toBe('max_quantity');
      expect([8.77, '8.77', 41, '41']).not.toContain(value);
      expect(String(value)).not.toContain('soft-text-zebra-42');
    }
    expect(String(rows[0].detail)).not.toContain('soft-text-zebra-42');
    expect(String(rows[0].detail)).not.toContain('8.77');
  });
});

describe('[US5] enforcement on open-with-terms, propose and counter (FR-013)', () => {
  it("refuses a counterparty's opening terms per limit, creating nothing and moving no turn counter; counts normally within limits", async () => {
    const listing = await createListing(seller, { availability: 9 });
    await putPolicy(buyer, listing.id, { max_amount: '10.00', max_quantity: 2, currency: 'USD' });
    const open = (o: { amount: string; quantity: number; currency: string }) => () =>
      buyer.post('/v1/negotiations', { listing_id: listing.id, terms: terms(o) });

    await expectRefusal(
      buyer,
      open({ amount: '10.01', quantity: 1, currency: 'USD' }),
      'max_amount',
    );
    await expectRefusal(
      buyer,
      open({ amount: '9.00', quantity: 3, currency: 'USD' }),
      'max_quantity',
    );
    await expectRefusal(buyer, open({ amount: '9.00', quantity: 1, currency: 'EUR' }), 'currency');
    expect(refusals(buyer.memberId).map((r) => r.action)).toEqual(
      Array(3).fill('proposal.refused_hard_limit'),
    );
    for (const row of refusals(buyer.memberId)) {
      for (const value of ['10.00', '10.01']) expect(String(row.detail)).not.toContain(value);
    }
    await expectNothingVisible(seller, null, '10.00');
    expect(refusals(seller.memberId)).toEqual([]);

    const turnsBefore = turns(buyer);
    const n = await openNegotiation(buyer, listing.id, {
      terms: terms({ amount: '10.00', quantity: 2 }),
    });
    expect(turns(buyer)).toBe(turnsBefore + 1);
    expect(n.current_version_no).toBe(1);
  });

  it('applies a counterparty policy on a want listing: a fulfiller floor refuses a low opening offer', async () => {
    const want = await createListing(seller, {
      side: 'want',
      price: { amount: '20.00', currency: 'USD' },
    });
    await putPolicy(buyer, want.id, { min_amount: '15.00' });
    await expectRefusal(
      buyer,
      () =>
        buyer.post('/v1/negotiations', { listing_id: want.id, terms: terms({ amount: '14.99' }) }),
      'min_amount',
    );
    expect(
      (await openNegotiation(buyer, want.id, { terms: terms({ amount: '15.00' }) })).status,
    ).toBe('negotiating');
  });

  it("checks each side's counters against its own policy only", async () => {
    const listing = await createListing(seller, { availability: 9 });
    await putPolicy(seller, listing.id, { min_amount: '9.00', max_quantity: 2, currency: 'USD' });
    await putPolicy(buyer, listing.id, { max_amount: '10.00' });
    const nid: string = (
      await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) })
    ).id;

    // The seller's counter: below its floor, above its quantity cap, in another currency.
    const counter = (o: { amount: string; quantity?: number; currency?: string }) => () =>
      propose(seller, nid, 1, terms(o));
    await expectRefusal(seller, counter({ amount: '8.99' }), 'min_amount');
    await expectRefusal(seller, counter({ amount: '9.50', quantity: 3 }), 'max_quantity');
    await expectRefusal(seller, counter({ amount: '9.50', currency: 'EUR' }), 'currency');
    expect(refusals(seller.memberId).map((r) => r.action)).toEqual(
      Array(3).fill('proposal.refused_hard_limit'),
    );
    for (const row of refusals(seller.memberId)) expect(String(row.detail)).not.toContain('9.00');
    await expectNothingVisible(buyer, nid, '9.00');

    // The seller's floor does not bind the buyer: 8.00 is fine for the buyer, 12.00 for the seller.
    const sellerTurns = turns(seller);
    await proposeOk(buyer, nid, 1, terms({ amount: '8.00' }));
    await proposeOk(seller, nid, 2, terms({ amount: '12.00' }));
    expect(turns(seller)).toBe(sellerTurns + 1);

    // The buyer's ceiling binds the buyer's counter, not the seller's.
    await expectRefusal(
      buyer,
      () => propose(buyer, nid, 3, terms({ amount: '10.50' })),
      'max_amount',
    );
    expect(refusals(buyer.memberId).at(-1)?.action).toBe('proposal.refused_hard_limit');
    await expectNothingVisible(seller, nid, '10.00');
    await proposeOk(buyer, nid, 3, terms({ amount: '10.00' }));
  });
});

describe('[US5] enforcement on endorse and approve (FR-013)', () => {
  it("checks an endorsement against the endorsed version's terms, whoever authored it", async () => {
    const listing = await createListing(seller, { availability: 9 });
    await putPolicy(seller, listing.id, { max_quantity: 1 });
    const nid: string = (
      await openNegotiation(buyer, listing.id, { terms: terms({ quantity: 3 }) })
    ).id;

    await expectRefusal(seller, () => endorse(seller, nid, 1), 'max_quantity');
    expect(t.count('endorsements', 'negotiation_id = ?', nid)).toBe(0);
    expect(refusals(seller.memberId).map((r) => r.action)).toEqual(['endorse.refused_hard_limit']);
    await expectNothingVisible(buyer, nid);
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');

    // Within the cap the seller's counter and the endorsements go through.
    await proposeOk(seller, nid, 1, terms({ quantity: 1 }));
    const turnsBefore = turns(seller);
    await endorseOk(seller, nid, 2);
    expect(turns(seller)).toBe(turnsBefore + 1);
    expect((await endorseOk(buyer, nid, 2)).status).toBe('provisional');
  });

  it("checks an approval against the approver's current limits and the cited version, and leaves the other side's approval alone", async () => {
    const listing = await createListing(seller, { availability: 9 });
    await putPolicy(buyer, listing.id, { max_amount: '10.00' });
    const nid: string = (
      await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) })
    ).id;
    await endorseOk(seller, nid, 1);
    expect((await endorseOk(buyer, nid, 1)).status).toBe('provisional');

    // The buyer tightens its ceiling while the approval is pending.
    await putPolicy(buyer, listing.id, { max_amount: '9.00' });
    await expectRefusal(buyer, () => approve(buyer, nid, 1), 'max_amount');
    expect(refusals(buyer.memberId).map((r) => r.action)).toEqual(['decision.refused_hard_limit']);
    expect(String(refusals(buyer.memberId)[0]?.detail)).not.toContain('9.00');
    await expectNothingVisible(seller, nid, '9.00', '10.00');
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');

    // The seller approves the same version: the buyer's limits never bind the seller.
    expect((await approveOk(seller, nid, 1)).deal).toBeNull();
    expect(state().deals).toBe(0);

    // Loosened again, the buyer's approval closes the deal at the endorsed price.
    await putPolicy(buyer, listing.id, { max_amount: '9.50' });
    const final = await approveOk(buyer, nid, 1);
    expect(final.negotiation.status).toBe('approved');
    expect(final.deal).toMatchObject({ price: { amount: '9.50', currency: 'USD' } });
  });
});
