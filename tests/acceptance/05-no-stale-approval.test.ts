import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, HOUR } from '../support/clock.js';
import {
  approve,
  approveOk,
  createListing,
  decide,
  endorse,
  endorseOk,
  expectStatus,
  getNegotiation,
  message,
  openNegotiation,
  propose,
  proposeOk,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Acceptance check 5 (T022): superseded, expired, rejected, paused or closed versions can never be
 * approved. A rejected version is dead (T13; analysis D12, owner decision 2026-11-10).
 *
 * Covers FR-020, FR-022, FR-026, FR-042 and the expiry edge cases; US1 scenarios 3 and 4. Blocks:
 * [US1] (counters, expiry, deadline, version limit, withdrawal) and [US6] (admin pause and close).
 */

let t: TestApp;
let seller: Client;
let buyer: Client;

async function setup(config: Record<string, string | number> = {}): Promise<void> {
  t = await createTestApp({ config });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
}

afterEach(async () => {
  await t.close();
});

beforeEach(async () => {
  await setup();
});

/** A listing with unlimited availability, so a deal never changes it. */
const newListing = (): Promise<Json> => createListing(seller, { availability: null });

/** Versions 1 (buyer 9.50), 2 (seller 10.00), 3 (buyer 9.75), endorsed by both: provisional on v3. */
async function provisionalOnV3(): Promise<string> {
  const listing = await newListing();
  const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
  await proposeOk(seller, n.id, 1, terms({ amount: '10.00' }));
  await proposeOk(buyer, n.id, 2, terms({ amount: '9.75' }));
  await endorseOk(seller, n.id, 3);
  const after = await endorseOk(buyer, n.id, 3);
  expect(after.status).toBe('provisional');
  expect(after.current_version_no).toBe(3);
  return n.id;
}

describe('[US1] superseded versions', () => {
  it('a counter supersedes version 3, clears its endorsements and approvals, and returns to negotiating (scenario 3, FR-020)', async () => {
    const nid = await provisionalOnV3();
    await approveOk(buyer, nid, 3); // one approval recorded before the counter

    const v4 = await proposeOk(seller, nid, 3, terms({ amount: '9.90' }));
    expect(v4.status).toBe('negotiating');
    expect(v4.current_version_no).toBe(4);

    const view = await getNegotiation(buyer, nid);
    const byNo = (n: number): Json => view.versions.find((v: Json) => v.version_no === n);
    expect(byNo(3)).toMatchObject({ status: 'superseded', endorsed_by: [], approved_by: [] });
    expect(byNo(4)).toMatchObject({ status: 'current', endorsed_by: [], approved_by: [] });
    expect(view.status).toBe('negotiating');
    // Newest first.
    expect(view.versions.map((v: Json) => v.version_no)).toEqual([4, 3, 2, 1]);

    // The rows are kept with cleared_at, not deleted.
    const v3 = t.row<{ id: string }>(
      'SELECT id FROM proposal_versions WHERE negotiation_id = ? AND version_no = 3',
      nid,
    );
    expect(t.count('endorsements', 'version_id = ? AND cleared_at IS NOT NULL', v3?.id)).toBe(2);
    expect(t.count('endorsements', 'version_id = ? AND cleared_at IS NULL', v3?.id)).toBe(0);
    expect(
      t.count(
        'decisions',
        "version_id = ? AND kind = 'approve' AND cleared_at IS NOT NULL",
        v3?.id,
      ),
    ).toBe(1);
    expect(
      t.count('decisions', "negotiation_id = ? AND cleared_at IS NULL AND kind = 'approve'", nid),
    ).toBe(0);

    // The superseded and older versions can no longer be approved (US1 scenario 4).
    for (const stale of [3, 2]) {
      expectStatus(await approve(seller, nid, stale), 409, 'version_not_current');
    }
    expectStatus(await approve(buyer, nid, 3), 409, 'version_not_current');
    expect(t.count('deals')).toBe(0);
  });

  it('refuses an approval that cites version 2 while the negotiation is provisional on version 3 (scenario 4)', async () => {
    const nid = await provisionalOnV3();
    for (const who of [buyer, seller]) {
      expectStatus(await approve(who, nid, 2), 409, 'version_not_current');
    }
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');
    expect(t.count('decisions')).toBe(0);
    expect(t.count('deals')).toBe(0);
    // The exact current version still works.
    expect((await approveOk(buyer, nid, 3)).deal).toBeNull();
  });
});

describe('[US1] rejected versions (T13, D12)', () => {
  it('a rejected version can never be endorsed or approved again; the next move is a counter', async () => {
    const nid = await provisionalOnV3();
    await approveOk(seller, nid, 3); // one approval recorded before the rejection

    const rejected = await decide(buyer, nid, { kind: 'reject', version_no: 3, reason: 'no' });
    expectStatus(rejected, 201);
    expect(rejected.data.negotiation).toMatchObject({
      status: 'negotiating',
      current_version_no: 3,
    });
    const view = await getNegotiation(seller, nid);
    expect(view.versions.find((v: Json) => v.version_no === 3)).toMatchObject({
      status: 'rejected',
      endorsed_by: [],
      approved_by: [],
    });
    expect(
      t.row('SELECT status FROM proposal_versions WHERE negotiation_id = ? AND version_no = 3', nid)
        ?.status,
    ).toBe('rejected');

    // Neither side can bring version 3 back: endorsements and decisions naming it are refused.
    const decisionsBefore = t.count('decisions');
    for (const who of [seller, buyer]) {
      expectStatus(await endorse(who, nid, 3), 409, 'version_not_current');
      expectStatus(await approve(who, nid, 3), 409, 'version_not_current');
      expectStatus(
        await decide(who, nid, { kind: 'reject', version_no: 3 }),
        409,
        'version_not_current',
      );
    }
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', nid)).toBe(0);
    expect(t.count('decisions')).toBe(decisionsBefore);
    expect(t.count('decisions', 'cleared_at IS NULL')).toBe(0);
    expect(t.count('deals')).toBe(0);
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');

    // A counter naming the rejected version's number creates version 4, which works as usual.
    const v4 = await proposeOk(seller, nid, 3, terms({ amount: '9.80' }));
    expect(v4).toMatchObject({ status: 'negotiating', current_version_no: 4 });
    const after = await getNegotiation(buyer, nid);
    expect(after.versions.find((v: Json) => v.version_no === 3).status).toBe('rejected');
    await endorseOk(buyer, nid, 4);
    await endorseOk(seller, nid, 4);
    await approveOk(buyer, nid, 4);
    const deal = await approveOk(seller, nid, 4);
    expect(deal.deal).toMatchObject({ version_no: 4 });
    expect(t.count('deals')).toBe(1);
  });
});

describe('[US1] expiry', () => {
  it('a version that expires before the deadline cannot be approved; the negotiation returns to negotiating (T16)', async () => {
    const listing = await newListing();
    const expiresAt = new Date(t.clock.now() + HOUR).toISOString();
    const n = await openNegotiation(buyer, listing.id, {
      terms: terms({ amount: '9.50', expires_at: expiresAt }),
    });
    await endorseOk(seller, n.id, 1);
    await endorseOk(buyer, n.id, 1);
    expect((await getNegotiation(buyer, n.id)).status).toBe('provisional');

    t.clock.advance(2 * HOUR);

    // Reads show the effective state but never write.
    const eventsBefore = t.count('inbox_events');
    const auditBefore = t.count('audit_entries');
    const read = await getNegotiation(buyer, n.id);
    expect(read.status).toBe('negotiating');
    expect(read.versions.find((v: Json) => v.version_no === 1).status).toBe('expired');
    expect(t.row('SELECT status FROM negotiations WHERE id = ?', n.id)?.status).toBe('provisional');
    expect(t.count('inbox_events')).toBe(eventsBefore);
    expect(t.count('audit_entries')).toBe(auditBefore);

    // The next mutation commits the expiry and refuses the approval.
    expectStatus(await approve(buyer, n.id, 1), 409, 'version_expired');
    expect(t.row('SELECT status FROM negotiations WHERE id = ?', n.id)?.status).toBe('negotiating');
    expect(
      t.row(
        'SELECT status FROM proposal_versions WHERE negotiation_id = ? AND version_no = 1',
        n.id,
      )?.status,
    ).toBe('expired');
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', n.id)).toBe(0);
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'version.expired', n.id)).toHaveLength(1);
    }
    expect(t.count('decisions')).toBe(0);
    expect(t.count('deals')).toBe(0);
    // A fresh counter creates the next version.
    await proposeOk(seller, n.id, 1, terms({ amount: '9.60' }));
  });

  it('after the deadline an approval is refused, and the negotiation is expired (T15)', async () => {
    const listing = await newListing();
    const { negotiationId } = await reachProvisional(seller, buyer, listing.id);

    t.clock.advance(8 * DAY); // default deadline: 7 days
    expectStatus(await approve(buyer, negotiationId, 1), 409, 'negotiation_terminal');

    const view = await getNegotiation(seller, negotiationId);
    expect(view).toMatchObject({ status: 'expired', outcome_reason: 'deadline' });
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.expired', negotiationId)).toHaveLength(1);
    }
    expect(t.count('deals')).toBe(0);
    expect(t.count('decisions')).toBe(0);
  });

  it('reads show an overdue negotiation as expired but write nothing until a mutation or maintenance (owner ruling)', async () => {
    const listing = await newListing();
    const n = await openNegotiation(buyer, listing.id);
    t.clock.advance(8 * DAY);

    const events = t.count('inbox_events');
    const audit = t.count('audit_entries');
    const view = await getNegotiation(buyer, n.id);
    expect(view).toMatchObject({ status: 'expired', outcome_reason: 'deadline' });
    const list = await buyer.get('/v1/negotiations?active=true');
    expect(list.data.items.map((x: Json) => x.id)).not.toContain(n.id);
    await readAll(buyer);
    expect(t.row('SELECT status FROM negotiations WHERE id = ?', n.id)?.status).toBe('negotiating');
    expect(t.count('inbox_events', "kind = 'negotiation.expired'")).toBe(0);
    expect(t.count('inbox_events')).toBe(events);
    expect(t.count('audit_entries')).toBe(audit);

    // The next mutation commits the expiry and is refused.
    expectStatus(await message(seller, n.id, 'anyone there?'), 409, 'negotiation_terminal');
    expect(t.row('SELECT status, outcome_reason FROM negotiations WHERE id = ?', n.id)).toEqual({
      status: 'expired',
      outcome_reason: 'deadline',
    });
    expect(t.count('inbox_events', "kind = 'negotiation.expired'")).toBe(2);
  });
});

describe('[US1] version limit (T5)', () => {
  it('the counter that would create version 4 with NEGOTIATION_MAX_VERSIONS=3 expires the negotiation', async () => {
    await t.close();
    await setup({ NEGOTIATION_MAX_VERSIONS: 3 });
    const listing = await newListing();
    const n = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
    await proposeOk(seller, n.id, 1, terms({ amount: '10.00' }));
    await proposeOk(buyer, n.id, 2, terms({ amount: '9.75' }));
    expect((await getNegotiation(buyer, n.id)).max_versions).toBe(3);

    expectStatus(
      await propose(seller, n.id, 3, terms({ amount: '9.90' })),
      409,
      'version_limit_reached',
    );

    expect(await getNegotiation(seller, n.id)).toMatchObject({
      status: 'expired',
      outcome_reason: 'version_limit',
    });
    expect(t.count('proposal_versions', 'negotiation_id = ?', n.id)).toBe(3);
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.expired', n.id)).toHaveLength(1);
    }
    // Terminal: nothing further is accepted.
    expectStatus(await approve(buyer, n.id, 3), 409, 'negotiation_terminal');
  });
});

describe('[US1] withdrawn listing', () => {
  it('after the owner withdraws the listing an approval is refused (T20)', async () => {
    const listing = await newListing();
    const { negotiationId } = await reachProvisional(seller, buyer, listing.id);
    await approveOk(buyer, negotiationId, 1);

    const withdrawn = await seller.patch(`/v1/listings/${listing.id}`, { status: 'withdrawn' });
    expectStatus(withdrawn, 200);
    expect(withdrawn.data.status).toBe('withdrawn');

    expectStatus(await approve(seller, negotiationId, 1), 409, 'negotiation_terminal');
    expect(await getNegotiation(buyer, negotiationId)).toMatchObject({
      status: 'closed',
      outcome_reason: 'listing_withdrawn',
    });
    expect(t.count('deals')).toBe(0);
  });
});

describe('[US6] admin pause and close', () => {
  it('an approval during an admin pause is refused (negotiation_paused); after an admin close it is terminal', async () => {
    const root = admin(t, { handle: 'overseer' });
    const listing = await newListing();
    const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);

    expectStatus(
      await root.post(`/v1/admin/negotiations/${nid}/pause`, { reason: 'checking a report' }),
      200,
    );
    expect((await getNegotiation(buyer, nid)).status).toBe('paused');
    expectStatus(await approve(buyer, nid, 1), 409, 'negotiation_paused');
    expectStatus(await approve(seller, nid, 1), 409, 'negotiation_paused');
    expect(t.count('decisions')).toBe(0);

    expectStatus(
      await root.post(`/v1/admin/negotiations/${nid}/resume`, { reason: 'report cleared' }),
      200,
    );
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');

    expectStatus(
      await root.post(`/v1/admin/negotiations/${nid}/close`, { reason: 'listing misuse' }),
      200,
    );
    expect(await getNegotiation(buyer, nid)).toMatchObject({
      status: 'closed',
      outcome_reason: 'admin_close',
    });
    expectStatus(await approve(buyer, nid, 1), 409, 'negotiation_terminal');
    expectStatus(await approve(seller, nid, 1), 409, 'negotiation_terminal');
    expect(t.count('deals')).toBe(0);
  });
});
