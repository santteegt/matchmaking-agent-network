import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, setContact, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import {
  approve,
  approveOk,
  createListing,
  endorseOk,
  expectStatus,
  getListing,
  getNegotiation,
  openNegotiation,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';

/**
 * Acceptance check 1 (T018): a deal exists only when both agents endorsed and both owners approved
 * the same version.
 *
 * Covers FR-021, FR-025, FR-029, FR-029a, FR-029b; US1 scenarios 1, 2 and 6 (scenario 1's private
 * floor is asserted in check 8, so this file needs no user story 5 code). Tag: [US1].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;

beforeEach(async () => {
  t = await createTestApp();
});

afterEach(async () => {
  await t.close();
});

const LINK = 'https://shop.example.test/keys/hades-ii';

describe('[US1] two agents close a deal on the same version', () => {
  it('runs open, endorse, endorse, approve, approve and records the deal (scenarios 1 and 2)', async () => {
    seller = agent(t, { handle: 'moonfox' });
    buyer = agent(t, { handle: 'quietoak' });

    const listing = await createListing(seller, { availability: 1, link_url: LINK });
    expect(listing).toMatchObject({ status: 'active', owner_handle: 'moonfox', availability: 1 });
    expect(listing.price).toEqual({ amount: '12.00', currency: 'USD' });

    const search = await buyer.get('/v1/listings?side=offer&available=true');
    expectStatus(search, 200);
    expect(search.data.items.map((l: { id: string }) => l.id)).toContain(listing.id);

    const opened = await openNegotiation(buyer, listing.id, {
      terms: terms({ amount: '9.50', quantity: 1 }),
    });
    expect(opened).toMatchObject({ status: 'negotiating', current_version_no: 1 });
    const nid: string = opened.id;

    const sellerInbox = await readAll(seller);
    expect(sellerInbox.map((e) => e.kind)).toEqual(['negotiation.opened', 'proposal.created']);
    expect(sellerInbox[1]).toMatchObject({
      negotiation_id: nid,
      version_no: 1,
      action: 'your_turn',
    });

    // Seller endorses: still negotiating. Buyer endorses the same version: provisional.
    const afterSeller = await endorseOk(seller, nid, 1);
    expect(afterSeller.status).toBe('negotiating');
    const afterBuyer = await endorseOk(buyer, nid, 1);
    expect(afterBuyer.status).toBe('provisional');

    const version1 = afterBuyer.versions.find((v: { version_no: number }) => v.version_no === 1);
    for (const who of [seller, buyer]) {
      const requested = ofKind(await readAll(who), 'decision.requested', nid);
      expect(requested).toHaveLength(1);
      const [event] = requested;
      expect(event).toMatchObject({ action: 'ask_owner_decision', version_no: 1 });
      expect(event.service.price).toEqual({ amount: '9.50', currency: 'USD' });
      expect(event.service.quantity).toBe(1);
      expect(event.service.expires_at).toBe(version1.expires_at);
      expect(event.untrusted.delivery).toBeTypeOf('string');
      expect(event.untrusted.conditions).toBeTypeOf('string');
    }

    // Approvals: the first leaves the deal unrecorded; the second records it.
    t.clock.advance(MINUTE);
    const first = await approveOk(buyer, nid, 1);
    expect(first.deal).toBeNull();
    expect(first.negotiation.status).toBe('provisional');
    t.clock.advance(MINUTE);
    const second = await approveOk(seller, nid, 1);
    expect(second.negotiation.status).toBe('approved');
    expect(second.deal).toMatchObject({
      negotiation_id: nid,
      listing_id: listing.id,
      version_no: 1,
      seller_handle: 'moonfox',
      buyer_handle: 'quietoak',
      price: { amount: '9.50', currency: 'USD' },
      quantity: 1,
      link_url: LINK,
    });
    const deal = second.deal;
    expect(Date.parse(deal.buyer_decided_at)).toBeLessThan(Date.parse(deal.seller_decided_at));
    expect(Date.parse(deal.approved_at)).toBeGreaterThanOrEqual(Date.parse(deal.seller_decided_at));
    expect(deal.approved_at).toBe(t.clock.iso());

    // Listing sold out (FR-029b), both inboxes hold deal.approved, both see the deal.
    const after = await getListing(buyer, listing.id);
    expect(after).toMatchObject({ status: 'sold_out', availability: 0 });
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'deal.approved', nid)).toHaveLength(1);
      const deals = await who.get('/v1/deals');
      expectStatus(deals, 200);
      expect(deals.data.items.map((d: { id: string }) => d.id)).toEqual([deal.id]);
    }
    expect((await getNegotiation(seller, nid)).deal_id).toBe(deal.id);
  });

  describe('contact after deal (FR-029a)', () => {
    const SELLER_CONTACT = 'moonfox@matrix.example.test';
    const BUYER_CONTACT = 'quietoak#1234 on Discord';

    it('reveals each contact to the other only after approval, and only to the parties, when both are set', async () => {
      seller = agent(t, { handle: 'moonfox', contactAfterDeal: SELLER_CONTACT });
      buyer = agent(t, { handle: 'quietoak', contactAfterDeal: BUYER_CONTACT });
      const outsider = agent(t, { handle: 'brightfin', contactAfterDeal: 'brightfin on irc' });
      const listing = await createListing(seller, { link_url: LINK });

      const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);

      // Before approval nothing leaks, not even in the negotiation view or inbox.
      const view = await buyer.get(`/v1/negotiations/${nid}`);
      expect(JSON.stringify(view.data)).not.toContain(SELLER_CONTACT);
      expect(JSON.stringify(await readAll(buyer))).not.toContain(SELLER_CONTACT);
      expect(JSON.stringify(await readAll(seller))).not.toContain(BUYER_CONTACT);

      await approveOk(buyer, nid, 1);
      const result = await approveOk(seller, nid, 1);
      expect(result.deal.contact_status).toBe('revealed');
      expect(result.deal.untrusted.counterparty_contact).toBe(BUYER_CONTACT);

      const sellerDeals = await seller.get('/v1/deals');
      const buyerDeals = await buyer.get('/v1/deals');
      expect(sellerDeals.data.items[0]).toMatchObject({ contact_status: 'revealed' });
      expect(sellerDeals.data.items[0].untrusted.counterparty_contact).toBe(BUYER_CONTACT);
      expect(buyerDeals.data.items[0]).toMatchObject({ contact_status: 'revealed' });
      expect(buyerDeals.data.items[0].untrusted.counterparty_contact).toBe(SELLER_CONTACT);

      // The event carries the status and never contact text; a third member sees no deal.
      for (const who of [seller, buyer]) {
        const events = ofKind(await readAll(who), 'deal.approved', nid);
        expect(events).toHaveLength(1);
        expect(events[0].service.contact_status).toBe('revealed');
        const text = JSON.stringify(events[0]);
        expect(text).not.toContain(SELLER_CONTACT);
        expect(text).not.toContain(BUYER_CONTACT);
      }
      const outsiderDeals = await outsider.get('/v1/deals');
      expectStatus(outsiderDeals, 200);
      expect(outsiderDeals.data.items).toEqual([]);

      // The contact is read live: when one member removes theirs, nothing is revealed any more.
      setContact(t, seller, null);
      for (const who of [seller, buyer]) {
        const deals = await who.get('/v1/deals');
        expect(deals.data.items[0].contact_status).toBe('missing_on_one_or_both_sides');
        const text = JSON.stringify(deals.data);
        expect(text).not.toContain(SELLER_CONTACT);
        expect(text).not.toContain(BUYER_CONTACT);
        expect(deals.data.items[0].untrusted?.counterparty_contact ?? null).toBeNull();
      }
    });

    it('reveals nothing to either side when only one member set a contact, and the deal is unaffected', async () => {
      seller = agent(t, { handle: 'moonfox' });
      buyer = agent(t, { handle: 'quietoak', contactAfterDeal: BUYER_CONTACT });
      const listing = await createListing(seller);

      const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);
      await approveOk(buyer, nid, 1);
      const result = await approveOk(seller, nid, 1);

      expect(result.negotiation.status).toBe('approved');
      expect(result.deal.contact_status).toBe('missing_on_one_or_both_sides');
      expect(result.deal.untrusted?.counterparty_contact ?? null).toBeNull();
      for (const who of [seller, buyer]) {
        const deals = await who.get('/v1/deals');
        expect(deals.data.items).toHaveLength(1);
        expect(deals.data.items[0].contact_status).toBe('missing_on_one_or_both_sides');
        expect(JSON.stringify(deals.data)).not.toContain(BUYER_CONTACT);
        const events = ofKind(await readAll(who), 'deal.approved', nid);
        expect(events[0].service.contact_status).toBe('missing_on_one_or_both_sides');
        expect(JSON.stringify(events)).not.toContain(BUYER_CONTACT);
      }
    });
  });

  describe('availability (FR-029b)', () => {
    it('sells out a one-unit listing, closes the sibling negotiation as no longer available (scenario 6)', async () => {
      seller = agent(t, { handle: 'moonfox' });
      buyer = agent(t, { handle: 'quietoak' });
      const buyer2 = agent(t, { handle: 'brightfin' });
      const listing = await createListing(seller, { availability: 1 });

      const first = await reachProvisional(seller, buyer, listing.id);
      const second = await reachProvisional(seller, buyer2, listing.id);

      await approveOk(buyer, first.negotiationId, 1);
      await approveOk(seller, first.negotiationId, 1);

      expect((await getListing(seller, listing.id)).status).toBe('sold_out');

      const sibling = await getNegotiation(buyer2, second.negotiationId);
      expect(sibling.status).toBe('closed');
      expect(sibling.outcome_reason).toBe('no_longer_available');

      for (const who of [seller, buyer2]) {
        expect(ofKind(await readAll(who), 'negotiation.closed', second.negotiationId)).toHaveLength(
          1,
        );
      }
      expect(ofKind(await readAll(seller), 'listing.sold_out')).toHaveLength(1);

      // A late approval on the closed negotiation is refused and records nothing.
      const late = await approve(buyer2, second.negotiationId, 1);
      expectStatus(late, 409, 'negotiation_terminal');
      expect(t.count('deals')).toBe(1);
    });

    it('a service priced by scope takes one unit: a one-slot service sells out and closes its sibling (review D2)', async () => {
      seller = agent(t, { handle: 'moonfox' });
      buyer = agent(t, { handle: 'quietoak' });
      const buyer2 = agent(t, { handle: 'brightfin' });
      const listing = await createListing(seller, {
        kind: 'service',
        title: 'One coaching session',
        availability: 1,
      });
      const slot = { quantity: null, scope: 'One 60-minute session' };

      const first = await reachProvisional(seller, buyer, listing.id, slot);
      const second = await reachProvisional(seller, buyer2, listing.id, slot);

      await approveOk(buyer, first.negotiationId, 1);
      await approveOk(seller, first.negotiationId, 1);
      expect(await getListing(seller, listing.id)).toMatchObject({
        status: 'sold_out',
        availability: 0,
      });
      const sibling = await getNegotiation(buyer2, second.negotiationId);
      expect(sibling).toMatchObject({ status: 'closed', outcome_reason: 'no_longer_available' });
      expect(t.count('deals')).toBe(1);

      // A new negotiation on the sold-out service is refused.
      expectStatus(
        await buyer2.post('/v1/negotiations', { listing_id: listing.id, terms: terms(slot) }),
        409,
        'listing_not_active',
      );
    });

    it('decrements by the agreed quantity, keeps the listing active, and refuses a second approval that no longer fits', async () => {
      seller = agent(t, { handle: 'moonfox' });
      buyer = agent(t, { handle: 'quietoak' });
      const buyer2 = agent(t, { handle: 'brightfin' });
      const listing = await createListing(seller, { availability: 3 });

      const first = await reachProvisional(seller, buyer, listing.id, { quantity: 2 });
      const second = await reachProvisional(seller, buyer2, listing.id, { quantity: 2 });

      await approveOk(buyer, first.negotiationId, 1);
      await approveOk(seller, first.negotiationId, 1);
      expect(await getListing(seller, listing.id)).toMatchObject({
        availability: 1,
        status: 'active',
      });

      // Second negotiation: the first approval is recorded, the second does not fit any more.
      await approveOk(buyer2, second.negotiationId, 1);
      const refused = await approve(seller, second.negotiationId, 1);
      expectStatus(refused, 409, 'quantity_unavailable');

      expect((await getNegotiation(seller, second.negotiationId)).status).toBe('provisional');
      expect(t.count('deals')).toBe(1);
      expect(await getListing(seller, listing.id)).toMatchObject({
        availability: 1,
        status: 'active',
      });
      expect((await buyer2.get('/v1/deals')).data.items).toEqual([]);
    });
  });
});
