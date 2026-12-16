import { afterEach, describe, expect, it } from 'vitest';
import { admin, agent, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { HOUR } from '../support/clock.js';
import {
  createListing,
  decide,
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
 * The proposal guard stage over the API (feature 003, T309): currency continuity, unchanged terms,
 * price movement, their order after hard limits, audit, turn budget, idempotent replay and what the
 * counterparty can see. Covers FR-201 to FR-208; AC-1 and AC-2.
 */

let t: TestApp;
let seller: Client; // listing owner
let buyer: Client;

async function setup(config: Record<string, string | number> = {}): Promise<void> {
  t = await createTestApp({ config });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
}

afterEach(async () => {
  await t.close();
});

const open = (c: Client, listingId: string, over: Json = {}): Promise<ApiResponse> =>
  c.post('/v1/negotiations', { listing_id: listingId, terms: terms(over) });

const guardRows = (): Json[] =>
  t.rows("SELECT * FROM audit_entries WHERE action = 'proposal.refused_guard' ORDER BY at, id");

const turns = (c: Client): number =>
  t.row<{ n: number }>(
    "SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit_counters WHERE credential_id = ? AND limit_key = 'turns_per_hour'",
    c.credentialId,
  )?.n ?? 0;

function expectGuard(res: ApiResponse, rule: string, message?: string | RegExp): void {
  expectStatus(res, 422, 'guard_violation');
  expect(res.data.rule).toBe(rule);
  if (typeof message === 'string') expect(res.data.message).toBe(message);
  else if (message) expect(res.data.message).toMatch(message);
}

describe('[guards] currency continuity (FR-203)', () => {
  it('refuses an open in another currency than the listing: no negotiation, one owner-visible audit row', async () => {
    await setup();
    const listing = await createListing(seller);

    const res = await open(buyer, listing.id, { currency: 'EUR' });
    expectGuard(res, 'currency', 'This negotiation is in USD; propose in USD');
    expect(t.count('negotiations')).toBe(0);
    expect(t.count('proposal_versions')).toBe(0);

    const rows = guardRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      visibility: 'owner',
      subject_kind: 'listing',
      subject_id: listing.id,
      actor_member_id: buyer.memberId,
    });
    expect(JSON.parse(rows[0].detail)).toEqual({ rule: 'currency', listing_id: listing.id });
  });

  it('on an unpriced listing version 1 sets the currency; a counter in another currency is refused', async () => {
    await setup();
    const listing = await createListing(seller, { price: undefined });
    const opened = await openNegotiation(buyer, listing.id, { terms: terms({ currency: 'USD' }) });

    const res = await propose(seller, opened.id, 1, terms({ amount: '10.00', currency: 'EUR' }));
    expectGuard(res, 'currency', 'This negotiation is in USD; propose in USD');
    expect(t.count('proposal_versions', 'negotiation_id = ?', opened.id)).toBe(1);
    expect(guardRows()).toHaveLength(1);
    expect(JSON.parse(guardRows()[0].detail)).toEqual({ rule: 'currency', listing_id: listing.id });
    expect(guardRows()[0].subject_kind).toBe('negotiation');
  });

  it('a listing edited mid-negotiation never changes the currency of the negotiation (version 1 wins)', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const patched = await seller.patch(`/v1/listings/${listing.id}`, {
      price: { amount: '12.00', currency: 'EUR' },
    });
    expectStatus(patched, 200);

    expectGuard(
      await propose(seller, nid, 1, terms({ amount: '10.00', currency: 'EUR' })),
      'currency',
      'This negotiation is in USD; propose in USD',
    );
    await proposeOk(seller, nid, 1, terms({ amount: '10.00', currency: 'USD' }));
  });
});

describe('[guards] unchanged terms (FR-204)', () => {
  it('refuses the current terms sent again, also with an unnormalised amount, and leaves no trace for the other side', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const views = async () =>
      JSON.stringify([
        await getNegotiation(buyer, nid),
        await readAll(buyer),
        await readAll(seller),
      ]);
    const before = await views();
    const eventsBefore = t.count('inbox_events');

    expectGuard(
      await propose(seller, nid, 1, terms()),
      'unchanged_terms',
      'These terms equal the current version 1; endorse it instead of proposing it again',
    );
    expectGuard(await propose(seller, nid, 1, terms({ amount: '9.5' })), 'unchanged_terms');

    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(1);
    expect(t.count('inbox_events')).toBe(eventsBefore);
    expect(await views()).toBe(before);
    expect(guardRows()).toHaveLength(2);
  });

  it('accepts the same terms again after the current version was rejected', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    await endorseOk(seller, nid, 1);
    await endorseOk(buyer, nid, 1);
    expectStatus(
      await decide(buyer, nid, { kind: 'reject', version_no: 1, reason: 'not yet' }),
      201,
    );

    const again = await propose(seller, nid, 1, terms());
    expectStatus(again, 201);
    expect(again.data.current_version_no).toBe(2);
    expect(guardRows()).toHaveLength(0);
  });

  it('accepts the same price, quantity and texts after the current version expired', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    const early = new Date(t.clock.now() + HOUR).toISOString();
    await proposeOk(seller, nid, 1, terms({ amount: '10.00', expires_at: early }));

    t.clock.advance(2 * HOUR);

    // The expired version's own expiry is in the past; without an expiry the deadline default
    // applies, so the canonical form differs and the rule's `live` condition is moot.
    const again = await propose(buyer, nid, 2, terms({ amount: '10.00' }));
    expectStatus(again, 201);
    expect(again.data.current_version_no).toBe(3);
    expect(guardRows()).toHaveLength(0);
  });

  it('refuses before the version limit: the negotiation stays negotiating, not expired', async () => {
    await setup({ NEGOTIATION_MAX_VERSIONS: 2 });
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));

    expectGuard(await propose(buyer, nid, 2, terms({ amount: '10.00' })), 'unchanged_terms');
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    expect(t.row('SELECT status FROM negotiations WHERE id = ?', nid)?.status).toBe('negotiating');
  });
});

describe('[guards] price movement (FR-205, FR-206)', () => {
  it('measures version 1 against the listing price, bounds inclusive', async () => {
    await setup();
    const listing = await createListing(seller, { availability: 20 });

    for (const amount of ['1.00', '121.00']) {
      expectGuard(
        await open(buyer, listing.id, { amount }),
        'price_movement',
        'The price may not move more than 10 times up or down from the listing price',
      );
    }
    expect(t.count('negotiations')).toBe(0);
    expect(guardRows()).toHaveLength(2);

    // The bounds themselves pass (separate buyers: one negotiation per member and listing).
    expectStatus(await open(buyer, listing.id, { amount: '1.20' }), 201);
    const other = agent(t, { handle: 'brightfin' });
    expectStatus(await open(other, listing.id, { amount: '120.00' }), 201);
    // 240.00 for 20 units is 12.00 per unit: the raw ratio is 20, the per-unit ratio 1.
    const bulk = agent(t, { handle: 'dawnowl' });
    expectStatus(await open(bulk, listing.id, { amount: '240.00', quantity: 20 }), 201);
  });

  it('measures a counter against the previous version', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    expectGuard(
      await propose(seller, nid, 1, terms({ amount: '95.01' })),
      'price_movement',
      'The price may not move more than 10 times up or down from the previous version',
    );
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(1);
    await proposeOk(seller, nid, 1, terms({ amount: '95.00' }));
  });

  it('reads the factor from GUARD_PRICE_FACTOR', async () => {
    await setup({ GUARD_PRICE_FACTOR: 2 });
    const listing = await createListing(seller);

    expectGuard(await open(buyer, listing.id, { amount: '24.01' }), 'price_movement');
    const other = agent(t, { handle: 'brightfin' });
    expectStatus(await open(other, listing.id, { amount: '24.00' }), 201);
  });
});

describe('[guards] order, audit and budget (FR-201, FR-202, FR-208)', () => {
  it('a private hard limit wins: hard_limit_violation and only the hard-limit audit row', async () => {
    await setup();
    const listing = await createListing(seller);
    await putPolicy(buyer, listing.id, { currency: 'USD' });

    const res = await open(buyer, listing.id, { currency: 'EUR' });
    expectStatus(res, 422, 'hard_limit_violation');
    expect(res.data.limit).toBe('currency');
    expect(res.data.rule).toBeUndefined();
    expect(guardRows()).toHaveLength(0);
    expect(t.count('audit_entries', "action = 'proposal.refused_hard_limit'")).toBe(1);
  });

  it('a refused counter spends a turn, like a refused hard limit', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const before = turns(seller);
    expectGuard(await propose(seller, nid, 1, terms()), 'unchanged_terms');
    expect(turns(seller)).toBe(before + 1);
  });

  it('replays a refused counter with the same Idempotency-Key and writes no second audit row', async () => {
    await setup();
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    const url = `/v1/negotiations/${nid}/proposals`;
    const body = { expected_version: 1, terms: terms() };

    const first = await seller.post(url, body, { idempotencyKey: 'guard-replay-1' });
    const second = await seller.post(url, body, { idempotencyKey: 'guard-replay-1' });
    expectGuard(first, 'unchanged_terms');
    expect(second.status).toBe(first.status);
    expect(second.data).toMatchObject({
      code: 'guard_violation',
      rule: 'unchanged_terms',
      message: first.data.message,
    });
    expect(guardRows()).toHaveLength(1);
  });

  it('shows the refusal to admins who are not participants, and to nobody on the other side', async () => {
    await setup();
    const root = admin(t, { handle: 'overseer' });
    const listing = await createListing(seller);
    const nid: string = (await openNegotiation(buyer, listing.id)).id;
    expectGuard(await propose(seller, nid, 1, terms()), 'unchanged_terms');

    const detail = await root.get(`/v1/admin/negotiations/${nid}`);
    expectStatus(detail, 200);
    const entry = (detail.data.timeline as Json[]).find(
      (e) => e.action === 'proposal.refused_guard',
    );
    expect(entry).toBeDefined();
    expect(entry?.detail).toEqual({ rule: 'unchanged_terms', listing_id: listing.id });

    const exported = await buyer.get('/v1/export');
    expectStatus(exported, 200);
    const seen = JSON.stringify([
      await getNegotiation(buyer, nid),
      (await buyer.get('/v1/negotiations')).data,
      await readAll(buyer),
      exported.data,
    ]);
    expect(seen).not.toContain('refused_guard');
    expect(seen).not.toContain('guard_violation');
  });
});
