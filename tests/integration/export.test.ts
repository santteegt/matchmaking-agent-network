import { MemberExport } from '@mm/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, setContact, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { HOUR } from '../support/clock.js';
import {
  approveOk,
  createListing,
  endorseOk,
  expectStatus,
  message,
  openNegotiation,
  proposeOk,
  putPolicy,
  reachDeal,
  terms,
} from '../support/flows.js';
import { clientFromToken, createAgentToken, signedIn } from '../support/identity.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';
import { WebBrowser } from '../support/web.js';

/**
 * Member self-export (T093): `GET /v1/export` and the web download.
 *
 * Covers FR-043; research R12; web-flows F8. Tag: [US5].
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

/** `GET /v1/export` as `c`: asserts 200 and the `MemberExport` schema; returns the raw body and its text. */
async function exportOf(c: Client): Promise<{ body: Json; text: string }> {
  const res = await c.get('/v1/export');
  expectStatus(res, 200);
  const parsed = MemberExport.safeParse(res.data);
  expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  return { body: res.data, text: res.text };
}

const ids = (items: Json[]): string[] => items.map((i) => i.id as string).sort();

const exportAudits = (c: Client): Json[] =>
  t.rows(
    "SELECT actor_member_id, visibility, detail FROM audit_entries WHERE action = 'member.export' AND actor_member_id = ?",
    c.memberId,
  );

const SELLER_CONTACT = 'seller-contact-signal-111';
const BUYER_CONTACT = 'buyer-contact-matrix-222';

describe('[US5] GET /v1/export (FR-043)', () => {
  it('answers a document that validates and describes a member with nothing yet', async () => {
    const { body } = await exportOf(seller);
    expect(body).toMatchObject({
      format: 'a2a-ccn.member-export',
      format_version: 1,
      exported_at: t.clock.iso(),
      community_id: t.config.communityId,
      member: { handle: 'moonfox', admission_source: 'invite' },
      listings: [],
      negotiations: [],
      deals: [],
      inbox_events: [],
    });
    expect(body.member.contact_after_deal ?? null).toBeNull();
    setContact(t, seller, SELLER_CONTACT);
    expect((await exportOf(seller)).body.member.contact_after_deal).toBe(SELLER_CONTACT);
  });

  it("holds the member's listings with its own policies, its negotiations, deals and inbox, and no one else's private data", async () => {
    const l1 = await createListing(seller, { availability: 5, title: 'Seller listing one' });
    const l2 = await createListing(seller, { availability: 5, title: 'Seller listing two' });
    const lOther = await createListing(other, { title: 'Unrelated listing' });
    await putPolicy(seller, l1.id, { min_amount: '8.88' }, 'seller-soft-pref-xyz');
    await putPolicy(buyer, l1.id, { max_amount: '13.37' }, 'buyer-soft-pref-abc');
    setContact(t, seller, SELLER_CONTACT);
    setContact(t, buyer, BUYER_CONTACT);

    const n1 = (await openNegotiation(buyer, l1.id, { message: 'hello from the buyer' })).id;
    expectStatus(await message(seller, n1, 'seller says hi'), 201);
    await proposeOk(seller, n1, 1, terms({ amount: '10.00' }));
    await endorseOk(buyer, n1, 2);
    await endorseOk(seller, n1, 2);
    await approveOk(buyer, n1, 2);
    const closing = await approveOk(seller, n1, 2);
    expect(closing.deal).not.toBeNull();
    const n2 = (await openNegotiation(buyer, l2.id)).id;
    const n3 = (await openNegotiation(root, lOther.id)).id; // seller and buyer take no part

    const mine = await exportOf(seller);
    expect(ids(mine.body.listings)).toEqual(ids([l1, l2]));
    const own = mine.body.listings.find((l: Json) => l.id === l1.id);
    expect(own.policy).toMatchObject({
      listing_id: l1.id,
      hard_limits: { min_amount: '8.88' },
      soft_preferences: 'seller-soft-pref-xyz',
    });
    expect(mine.body.listings.find((l: Json) => l.id === l2.id).policy ?? null).toBeNull();

    // Participant view of exactly the negotiations the seller took part in.
    expect(ids(mine.body.negotiations)).toEqual(ids([{ id: n1 }, { id: n2 }]));
    const done = mine.body.negotiations.find((n: Json) => n.id === n1);
    expect(done).toMatchObject({
      status: 'approved',
      your_role: 'listing_owner',
      counterparty_handle: 'quietoak',
      deal_id: closing.deal.id,
    });
    expect(done.versions.map((v: Json) => v.version_no).sort()).toEqual([1, 2]);
    expect(done.versions.find((v: Json) => v.version_no === 2).approved_by.sort()).toEqual([
      'moonfox',
      'quietoak',
    ]);
    expect(JSON.stringify(done.messages)).toContain('seller says hi');
    expect(mine.body.deals).toHaveLength(1);
    expect(mine.body.deals[0]).toMatchObject({
      id: closing.deal.id,
      seller_handle: 'moonfox',
      buyer_handle: 'quietoak',
      contact_status: 'revealed',
    });
    expect(mine.body.inbox_events).toEqual(await readAll(seller));
    expect(mine.body.inbox_events.length).toBeGreaterThan(0);

    // The counterparty contact appears only in the approved deal, where both set one.
    expect(mine.body.deals[0].untrusted.counterparty_contact).toBe(BUYER_CONTACT);
    const { deals, ...rest } = mine.body;
    expect(deals).toHaveLength(1);
    expect(JSON.stringify(rest)).not.toContain(BUYER_CONTACT);
    expect(rest.member.contact_after_deal).toBe(SELLER_CONTACT);

    // Nothing belonging to another member: policy values, soft text, identity values.
    for (const secret of ['13.37', 'buyer-soft-pref-abc', 'Unrelated listing', n3]) {
      expect(mine.text).not.toContain(secret);
    }
    for (const who of [seller, buyer, other, root]) {
      for (const value of who.identityStrings()) expect(mine.text).not.toContain(value);
    }

    // The buyer's export is its own mirror image.
    const theirs = await exportOf(buyer);
    expect(theirs.body.listings).toEqual([]);
    expect(ids(theirs.body.negotiations)).toEqual(ids([{ id: n1 }, { id: n2 }]));
    expect(theirs.body.negotiations.every((n: Json) => n.your_role === 'counterparty')).toBe(true);
    expect(theirs.body.deals[0].untrusted.counterparty_contact).toBe(SELLER_CONTACT);
    expect(theirs.body.inbox_events).toEqual(await readAll(buyer));
    for (const secret of ['8.88', 'seller-soft-pref-xyz'])
      expect(theirs.text).not.toContain(secret);
    for (const who of [seller, buyer, other, root]) {
      for (const value of who.identityStrings()) expect(theirs.text).not.toContain(value);
    }

    // Members outside a negotiation, admins included, get only the negotiations they took part in.
    const outsider = await exportOf(root);
    expect(ids(outsider.body.negotiations)).toEqual([n3]);
    expect(outsider.body.deals).toEqual([]);
    expect(outsider.text).not.toContain(n1);
    const bystander = await exportOf(other);
    expect(ids(bystander.body.negotiations)).toEqual([n3]); // the owner of the listing root asked about
    expect(ids(bystander.body.listings)).toEqual([lOther.id]);
  });

  it('keeps the other side contact out of the export unless both members set one', async () => {
    const listing = await createListing(seller, { availability: 5 });
    setContact(t, seller, SELLER_CONTACT); // the buyer sets none
    const { result } = await reachDeal(seller, buyer, listing.id);
    expect(result.deal).not.toBeNull();

    for (const c of [seller, buyer]) {
      const { body, text } = await exportOf(c);
      expect(body.deals).toHaveLength(1);
      expect(body.deals[0].contact_status).toBe('missing_on_one_or_both_sides');
      expect(body.deals[0].untrusted?.counterparty_contact ?? null).toBeNull();
      if (c === buyer) expect(text).not.toContain(SELLER_CONTACT);
    }
  });

  it('reflects the state at request time and changes nothing but its own audit entry', async () => {
    const listing = await createListing(seller, { availability: 5 });
    const nid: string = (await openNegotiation(buyer, listing.id)).id;

    const first = (await exportOf(seller)).body;
    expect(first.negotiations).toHaveLength(1);
    expect(first.negotiations[0]).toMatchObject({
      id: nid,
      status: 'negotiating',
      current_version_no: 1,
    });
    expect(first.negotiations[0].versions).toHaveLength(1);
    expect(first.deals).toEqual([]);

    const before = {
      negotiations: t.count('negotiations'),
      versions: t.count('proposal_versions'),
      events: t.count('inbox_events'),
    };
    await exportOf(seller);
    expect({
      negotiations: t.count('negotiations'),
      versions: t.count('proposal_versions'),
      events: t.count('inbox_events'),
    }).toEqual(before);

    t.clock.advance(HOUR);
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));
    const second = (await exportOf(buyer)).body;
    expect(second.exported_at).toBe(t.clock.iso());
    expect(second.negotiations[0]).toMatchObject({ status: 'negotiating', current_version_no: 2 });
    expect(second.negotiations[0].versions).toHaveLength(2);
    const created = ofKind(second.inbox_events, 'proposal.created', nid);
    expect(created.map((e) => e.version_no)).toContain(2);
  });

  it('requires a credential with scope read and audits each served export as member.export', async () => {
    const res = await t.request('GET', '/v1/export');
    expect(res.status).toBe(401);
    const writer = agent(t, { handle: 'writeonly', scopes: ['listings:write', 'negotiate'] });
    expectStatus(await writer.get('/v1/export'), 403, 'insufficient_scope');
    expect(exportAudits(writer)).toEqual([]);

    const listing = await createListing(seller);
    await putPolicy(seller, listing.id, { min_amount: '8.88' }, 'seller-soft-pref-xyz');
    setContact(t, seller, SELLER_CONTACT);
    await exportOf(seller);
    await exportOf(seller);
    await exportOf(buyer);

    const rows = exportAudits(seller);
    expect(rows).toHaveLength(2);
    expect(exportAudits(buyer)).toHaveLength(1);
    for (const row of rows) {
      expect(['owner', 'admin']).toContain(row.visibility);
      for (const secret of ['8.88', 'seller-soft-pref-xyz', SELLER_CONTACT, listing.id]) {
        expect(String(row.detail)).not.toContain(secret);
      }
    }
  });
});

describe('[US5] web download (F8)', () => {
  it('offers the My data page to members, sends the export as an attachment, audits it and sends guests home', async () => {
    const listing = await createListing(seller, { availability: 5 });
    const browser = await signedIn(t, { handle: 'tealwren' });
    const { token } = await createAgentToken(browser);
    const robot = clientFromToken(t, token as string);
    const nid: string = (await openNegotiation(robot, listing.id)).id;

    const page = await browser.get('/app/data');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Download export');
    expect(page.text).toContain('/app/data/export');

    const day = t.clock.iso().slice(0, 10);
    const download = await browser.get('/app/data/export');
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toContain('application/json');
    expect(download.headers.get('content-disposition')).toBe(
      `attachment; filename="matchmaker-export-tealwren-${day}.json"`,
    );
    const parsed = MemberExport.safeParse(JSON.parse(download.text));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    const body: Json = JSON.parse(download.text);
    expect(body).toMatchObject({
      format: 'a2a-ccn.member-export',
      format_version: 1,
      exported_at: t.clock.iso(),
      member: { handle: 'tealwren', admission_source: 'portal' },
    });
    expect(ids(body.negotiations)).toEqual([nid]);
    expect(body.negotiations[0].counterparty_handle).toBe('moonfox');
    expect(download.text).not.toContain(seller.identityStrings()[0] as string);

    // The same data as the API export, and one audit entry per download or call.
    const viaApi = (await exportOf(robot)).body;
    expect(viaApi).toEqual(body);
    expect(exportAudits(robot)).toHaveLength(2);

    for (const path of ['/app/data', '/app/data/export']) {
      const guest = await new WebBrowser(t).get(path, { follow: false });
      expect([302, 303]).toContain(guest.status);
      expect(guest.headers.get('location')).toBe('/');
      expect(guest.text).not.toContain('a2a-ccn.member-export');
    }
  });
});
