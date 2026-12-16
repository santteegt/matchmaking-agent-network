import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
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
 * Acceptance check 8 (T025): out-of-limit actions are refused and the refusal is hidden.
 *
 * Covers FR-012, FR-013; US5 scenarios 1 to 3; owner decision 4 (counterparty policies) and the
 * owner ruling of 2026-11-09 (approvals are checked against the limits in force). Tag: [US5].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;
let other: Client;
let root: Client;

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

const TRACES = ['hard_limit', 'min_amount', 'max_amount', 'max_quantity', 'refus', 'violat'];

/** Everything `who` can read about a negotiation, as one string. */
async function visibleTo(who: Client, nid?: string): Promise<string> {
  const parts: Json[] = [
    (await who.get('/v1/home')).data,
    (await who.get('/v1/negotiations')).data,
    await readAll(who),
  ];
  if (nid) parts.push(await getNegotiation(who, nid));
  return JSON.stringify(parts);
}

function expectNoTrace(text: string, ...values: string[]): void {
  for (const trace of [...TRACES, ...values])
    expect(text.toLowerCase()).not.toContain(trace.toLowerCase());
}

function refusals(memberId: string): Json[] {
  return t.rows(
    "SELECT action, visibility, detail FROM audit_entries WHERE action LIKE '%refused_hard_limit' AND actor_member_id = ? ORDER BY at, id",
    memberId,
  );
}

describe('[US5] the seller floor (scenario 1 and 2)', () => {
  it('refuses a counter and an endorsement below min_amount, tells only the seller, and leaves no trace for the buyer', async () => {
    const listing = await createListing(seller, { availability: 5 });
    await putPolicy(seller, listing.id, { min_amount: '9.00' }, 'seller-soft-pref-777');
    const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
    const nid: string = n.id;

    const versions = (): number => t.count('proposal_versions', 'negotiation_id = ?', nid);
    const events = (): number => t.count('inbox_events', 'negotiation_id = ?', nid);
    const baseline = { versions: versions(), events: events() };
    expect(baseline.versions).toBe(1);

    // Counter below the floor.
    const refusedCounter = await propose(seller, nid, 1, terms({ amount: '8.50' }));
    expectStatus(refusedCounter, 422, 'hard_limit_violation');
    expect(refusedCounter.data.limit).toBe('min_amount');
    expect({ versions: versions(), events: events() }).toEqual(baseline);
    expectNoTrace(await visibleTo(buyer, nid), '9.00', 'seller-soft-pref-777');

    // The buyer counters at 8.50; the seller's endorsement of that version is refused the same way.
    await proposeOk(buyer, nid, 1, terms({ amount: '8.50' }));
    const afterBuyerCounter = { versions: versions(), events: events() };
    const refusedEndorse = await endorse(seller, nid, 2);
    expectStatus(refusedEndorse, 422, 'hard_limit_violation');
    expect(refusedEndorse.data.limit).toBe('min_amount');
    expect({ versions: versions(), events: events() }).toEqual(afterBuyerCounter);
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', nid)).toBe(0);
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    expectNoTrace(await visibleTo(buyer, nid), '9.00', 'seller-soft-pref-777');

    // The audit trail records both refusals for the seller's side only, without the limit value.
    const trail = refusals(seller.memberId);
    expect(trail.map((r) => r.action).sort()).toEqual([
      'endorse.refused_hard_limit',
      'proposal.refused_hard_limit',
    ]);
    for (const row of trail) {
      expect(row.visibility).toBe('owner');
      expect(String(row.detail)).not.toContain('9.00');
    }
    expect(refusals(buyer.memberId)).toEqual([]);

    // Within the floor the same operations succeed.
    await proposeOk(seller, nid, 2, terms({ amount: '9.40' }));
  });

  it('keeps each policy private: unrelated members and admins get 404, soft preferences go only to their owner (scenario 3)', async () => {
    const listing = await createListing(seller, { availability: 5 });
    await putPolicy(seller, listing.id, { min_amount: '9.00' }, 'seller-soft-pref-777');
    await putPolicy(buyer, listing.id, { max_amount: '10.00' }, 'buyer-soft-pref-888');
    const url = `/v1/listings/${listing.id}/policy`;

    const own = await seller.get(url);
    expectStatus(own, 200);
    expect(own.data).toMatchObject({
      hard_limits: { min_amount: '9.00' },
      soft_preferences: 'seller-soft-pref-777',
    });
    expect(own.text).not.toContain('10.00');
    expect(own.text).not.toContain('buyer-soft-pref-888');
    const theirs = await buyer.get(url);
    expectStatus(theirs, 200);
    expect(theirs.data).toMatchObject({
      hard_limits: { max_amount: '10.00' },
      soft_preferences: 'buyer-soft-pref-888',
    });
    expect(theirs.text).not.toContain('9.00');
    expect(theirs.text).not.toContain('seller-soft-pref-777');
    for (const outsider of [other, root]) expectStatus(await outsider.get(url), 404, 'not_found');

    // The seller's soft preferences and limits appear nowhere the buyer can read.
    const listingView = await buyer.get(`/v1/listings/${listing.id}`);
    const search = await buyer.get('/v1/listings');
    expect(listingView.text + search.text).not.toContain('seller-soft-pref-777');
    expect(listingView.text + search.text).not.toContain('min_amount');
  });
});

describe("[US5] the buyer limits on someone else's listing (owner decision 4)", () => {
  it('refuses opening terms above max_amount, above max_quantity and in another currency, naming the limit to the buyer only', async () => {
    const listing = await createListing(seller, { availability: 5 });
    await putPolicy(buyer, listing.id, { max_amount: '10.00', max_quantity: 1, currency: 'USD' });

    const attempts: [string, Json, string][] = [
      ['max_amount', terms({ amount: '11.00', quantity: 1, currency: 'USD' }), 'max_amount'],
      ['max_quantity', terms({ amount: '9.50', quantity: 2, currency: 'USD' }), 'max_quantity'],
      ['currency', terms({ amount: '9.50', quantity: 1, currency: 'EUR' }), 'currency'],
    ];
    for (const [, attempt, limit] of attempts) {
      const res = await buyer.post('/v1/negotiations', { listing_id: listing.id, terms: attempt });
      expectStatus(res, 422, 'hard_limit_violation');
      expect(res.data.limit).toBe(limit);
    }

    // Nothing was created, nothing reached the seller, and the seller's views show no trace.
    expect(t.count('negotiations', 'counterparty_member_id = ?', buyer.memberId)).toBe(0);
    expect(t.count('proposal_versions')).toBe(0);
    expect(t.count('inbox_events')).toBe(0);
    expectNoTrace(await visibleTo(seller), '10.00');
    const trail = refusals(buyer.memberId);
    expect(trail).toHaveLength(3);
    for (const row of trail) {
      expect(row.visibility).toBe('owner');
      expect(String(row.detail)).not.toContain('10.00');
    }
    expect(refusals(seller.memberId)).toEqual([]);

    // Within the limits the same buyer opens fine.
    const ok = await openNegotiation(buyer, listing.id, {
      terms: terms({ amount: '9.50', quantity: 1, currency: 'USD' }),
    });
    expect(ok.status).toBe('negotiating');
  });
});

describe('[US5] approvals are checked against the limits in force (owner ruling 2026-11-09)', () => {
  it("refuses the seller's approval after it tightened its floor; nothing is recorded; the buyer sees nothing", async () => {
    const listing = await createListing(seller, { availability: 5 });
    await putPolicy(seller, listing.id, { min_amount: '9.00' });
    const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
    const nid: string = n.id;
    await endorseOk(seller, nid, 1);
    expect((await endorseOk(buyer, nid, 1)).status).toBe('provisional');

    // The floor rises above the endorsed price while the approval is pending.
    await putPolicy(seller, listing.id, { min_amount: '10.00' });
    const before = {
      events: t.count('inbox_events'),
      decisions: t.count('decisions'),
      versions: t.count('proposal_versions'),
    };

    const refused = await approve(seller, nid, 1);
    expectStatus(refused, 422, 'hard_limit_violation');
    expect(refused.data.limit).toBe('min_amount');

    expect((await getNegotiation(seller, nid)).status).toBe('provisional');
    expect({
      events: t.count('inbox_events'),
      decisions: t.count('decisions'),
      versions: t.count('proposal_versions'),
    }).toEqual(before);
    expect(t.count('deals')).toBe(0);
    const trail = refusals(seller.memberId);
    expect(trail.map((r) => r.action)).toEqual(['decision.refused_hard_limit']);
    expect(trail[0]?.visibility).toBe('owner');
    expect(String(trail[0]?.detail)).not.toContain('10.00');
    expectNoTrace(await visibleTo(buyer, nid), '10.00');

    // The buyer's own approval is unaffected, and the deal waits for a seller approval within limits.
    expect((await approveOk(buyer, nid, 1)).deal).toBeNull();
    await putPolicy(seller, listing.id, { min_amount: '9.00' });
    const final = await approveOk(seller, nid, 1);
    expect(final.negotiation.status).toBe('approved');
    expect(final.deal).toMatchObject({ price: { amount: '9.50', currency: 'USD' } });
  });
});
