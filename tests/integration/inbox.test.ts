import { schema } from '@mm/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, extraCredential, newToken, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
import {
  approveOk,
  createListing,
  expectStatus,
  openNegotiation,
  proposeOk,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Home summary and acknowledgement (T086): `GET /v1/home` and `POST /v1/inbox/ack`.
 *
 * Covers FR-030 to FR-034; US4 scenarios 1, 2 and 4; research R4 (one inbox per member, check-in
 * times per credential). Tag: [US4].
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

const newListing = (over: Json = {}): Promise<Json> =>
  createListing(seller, { availability: null, ...over });

const sorted = (ids: string[]): string[] => [...ids].sort();

async function home(c: Client): Promise<Json> {
  const res = await c.get('/v1/home');
  expectStatus(res, 200);
  return res.data;
}

const checkins = (c: Client) =>
  t.row<{ last_checkin_at: number | null; previous_checkin_at: number | null }>(
    'SELECT last_checkin_at, previous_checkin_at FROM credentials WHERE id = ?',
    c.credentialId,
  );

const inboxRow = (memberId: string, seq: number) =>
  t.row<{ received_at: number | null; owner_notified_at: number | null }>(
    'SELECT received_at, owner_notified_at FROM inbox_events WHERE member_id = ? AND seq = ?',
    memberId,
    seq,
  );

/** The seller's events after the buyer opened three negotiations (several events, ascending seq). */
async function sellerWithEvents(): Promise<number[]> {
  for (let i = 0; i < 3; i += 1) {
    const l = await newListing({ title: `Listing ${i}` });
    await openNegotiation(buyer, l.id);
  }
  const seqs = (await readAll(seller)).map((e) => e.seq as number);
  expect(seqs.length).toBeGreaterThanOrEqual(3);
  return seqs;
}

describe('[US4] GET /v1/home summary (FR-031)', () => {
  it('answers an empty summary with all four groups, the hints and the limits, and moves the check-in times', async () => {
    const first = await home(buyer);
    expect(first).toMatchObject({
      handle: 'quietoak',
      now: t.clock.iso(),
      previous_checkin_at: null,
      unread_events: 0,
      next_after: 0,
      poll_hint_seconds: 900,
    });
    for (const group of ['your_turn', 'owner_decisions', 'owner_guidance', 'expiring_within_24h']) {
      expect(first.awaiting[group], group).toEqual({ count: 0, negotiation_ids: [] });
    }
    expect(first.skill_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(first.limits).toEqual(t.config.limits);
    expect(checkins(buyer)).toEqual({ last_checkin_at: t.clock.now(), previous_checkin_at: null });

    const firstNow = t.clock.now();
    t.clock.advance(5 * MINUTE);
    const second = await home(buyer);
    expect(second.previous_checkin_at).toBe(first.now);
    expect(second.now).toBe(t.clock.iso());
    expect(checkins(buyer)).toEqual({
      last_checkin_at: t.clock.now(),
      previous_checkin_at: firstNow,
    });

    const secondNow = t.clock.now();
    t.clock.advance(HOUR);
    expect((await home(buyer)).previous_checkin_at).toBe(second.now);
    expect(checkins(buyer)).toEqual({
      last_checkin_at: t.clock.now(),
      previous_checkin_at: secondNow,
    });
  });

  it('groups what awaits the member: your_turn, owner_decisions and owner_guidance with counts and ids', async () => {
    const [l1, l2, l3, l4] = [
      await newListing({ title: 'One' }),
      await newListing({ title: 'Two' }),
      await newListing({ title: 'Three' }),
      await newListing({ title: 'Four' }),
    ];
    const n1 = (await openNegotiation(buyer, l1.id)).id as string; // buyer offers terms
    const n2 = (await openNegotiation(buyer, l2.id, { terms: null })).id as string; // owner must propose

    // The seller owes a move on both; the buyer owes nothing yet.
    let s = await home(seller);
    expect(s.awaiting.your_turn.count).toBe(2);
    expect(sorted(s.awaiting.your_turn.negotiation_ids)).toEqual(sorted([n1, n2]));
    expect((await home(buyer)).awaiting.your_turn).toEqual({ count: 0, negotiation_ids: [] });

    // The seller counters n1: the turn passes to the buyer.
    await proposeOk(seller, n1, 1, terms({ amount: '10.00' }));
    s = await home(seller);
    expect(s.awaiting.your_turn.negotiation_ids).toEqual([n2]);
    const b = await home(buyer);
    expect(b.awaiting.your_turn).toEqual({ count: 1, negotiation_ids: [n1] });

    // A provisional negotiation waits for each owner's decision until that owner approves.
    const { negotiationId: n3, versionNo } = await reachProvisional(seller, buyer, l3.id);
    for (const c of [seller, buyer]) {
      const g = (await home(c)).awaiting;
      expect(g.owner_decisions).toEqual({ count: 1, negotiation_ids: [n3] });
      expect(g.your_turn.negotiation_ids).not.toContain(n3);
    }
    await approveOk(buyer, n3, versionNo);
    expect((await home(buyer)).awaiting.owner_decisions).toEqual({ count: 0, negotiation_ids: [] });
    expect((await home(seller)).awaiting.owner_decisions).toEqual({
      count: 1,
      negotiation_ids: [n3],
    });

    // Guidance is owed by the member who asked, not by the other side.
    const n4 = (await openNegotiation(buyer, l4.id)).id as string;
    expectStatus(
      await buyer.post(`/v1/negotiations/${n4}/guidance`, { question: 'Go higher?' }),
      201,
    );
    expect((await home(buyer)).awaiting.owner_guidance).toEqual({
      count: 1,
      negotiation_ids: [n4],
    });
    expect((await home(seller)).awaiting.owner_guidance).toEqual({ count: 0, negotiation_ids: [] });
  });

  it('lists a negotiation whose deadline is within 24 hours, for both sides, and nothing earlier', async () => {
    const l1 = await newListing({ title: 'Early' });
    const l2 = await newListing({ title: 'Late' });
    const early = (await openNegotiation(buyer, l1.id)).id as string;
    for (const c of [seller, buyer]) {
      expect((await home(c)).awaiting.expiring_within_24h).toEqual({
        count: 0,
        negotiation_ids: [],
      });
    }

    t.clock.advance(3 * DAY);
    const late = (await openNegotiation(buyer, l2.id)).id as string;
    t.clock.advance(3 * DAY + HOUR); // 6 days 1 hour after `early` opened: its 7-day deadline is 23 hours away
    for (const c of [seller, buyer]) {
      const g = (await home(c)).awaiting.expiring_within_24h;
      expect(g, c.handle).toEqual({ count: 1, negotiation_ids: [early] });
      expect(g.negotiation_ids).not.toContain(late);
    }
  });

  it('lists a negotiation whose current version expires within 24 hours', async () => {
    const l1 = await newListing({ title: 'Short offer' });
    const l2 = await newListing({ title: 'Long offer' });
    const expiresIn = (ms: number): string => new Date(t.clock.now() + ms).toISOString();
    const short = await openNegotiation(buyer, l1.id, {
      terms: terms({ expires_at: expiresIn(12 * HOUR) }),
    });
    await openNegotiation(buyer, l2.id, { terms: terms({ expires_at: expiresIn(3 * DAY) }) });
    for (const c of [seller, buyer]) {
      expect((await home(c)).awaiting.expiring_within_24h).toEqual({
        count: 1,
        negotiation_ids: [short.id],
      });
    }
  });
});

describe('[US4] unread_events and next_after (FR-031, FR-033)', () => {
  it('counts unacknowledged events; next_after is the lowest unacknowledged seq minus 1, else the latest seq', async () => {
    const seqs = await sellerWithEvents();
    let h = await home(seller);
    expect(h.unread_events).toBe(seqs.length);
    expect(h.next_after).toBe(seqs[0] - 1);

    // Acknowledging the first and the third leaves a gap at the second: the cursor stays before it.
    expectStatus(await seller.post('/v1/inbox/ack', { seqs: [seqs[0], seqs[2]] }), 200);
    h = await home(seller);
    expect(h.unread_events).toBe(seqs.length - 2);
    expect(h.next_after).toBe(seqs[1] - 1);

    // Everything acknowledged: the cursor is the latest seq the member has.
    const last = seqs[seqs.length - 1];
    expectStatus(await seller.post('/v1/inbox/ack', { up_to: last }), 200);
    h = await home(seller);
    expect(h.unread_events).toBe(0);
    expect(h.next_after).toBe(
      t.row<{ m: number }>(
        'SELECT MAX(seq) AS m FROM inbox_events WHERE member_id = ?',
        seller.memberId,
      )?.m,
    );

    // Acknowledged events stay readable and carry received_at.
    const events = await readAll(seller);
    expect(events.map((e) => e.seq)).toEqual(seqs);
    expect(events.every((e) => e.received_at !== null && e.received_at !== undefined)).toBe(true);
  });

  it("does not count another member's events", async () => {
    const seqs = await sellerWithEvents();
    const mine = t.count('inbox_events', 'member_id = ?', buyer.memberId);
    expect((await home(buyer)).unread_events).toBe(mine);
    expect((await home(seller)).unread_events).toBe(seqs.length);
  });
});

describe('[US4] POST /v1/inbox/ack (FR-033, FR-034)', () => {
  it('sets received_at once by seqs; a repeat acknowledges nothing and moves nothing', async () => {
    const seqs = await sellerWithEvents();
    const first = await seller.post('/v1/inbox/ack', { seqs: [seqs[0], seqs[1]] });
    expectStatus(first, 200);
    expect(first.data.acknowledged).toBe(2);
    const ackedAt = t.clock.now();
    expect(inboxRow(seller.memberId, seqs[0])).toEqual({
      received_at: ackedAt,
      owner_notified_at: null,
    });
    expect(inboxRow(seller.memberId, seqs[2])?.received_at).toBeNull();

    t.clock.advance(MINUTE);
    const repeat = await seller.post('/v1/inbox/ack', { seqs: [seqs[0], seqs[1]] });
    expectStatus(repeat, 200);
    expect(repeat.data.acknowledged).toBe(0);
    expect(inboxRow(seller.memberId, seqs[0])?.received_at).toBe(ackedAt);

    // A mix of acknowledged and new seqs counts only the new one.
    const mixed = await seller.post('/v1/inbox/ack', { seqs: [seqs[1], seqs[2]] });
    expect(mixed.data.acknowledged).toBe(1);
    expect(inboxRow(seller.memberId, seqs[2])?.received_at).toBe(t.clock.now());
    expect(inboxRow(seller.memberId, seqs[1])?.received_at).toBe(ackedAt);
  });

  it('up_to acknowledges every event up to and including that seq and no later one', async () => {
    const seqs = await sellerWithEvents();
    const res = await seller.post('/v1/inbox/ack', { up_to: seqs[1] });
    expectStatus(res, 200);
    expect(res.data.acknowledged).toBe(2);
    expect(inboxRow(seller.memberId, seqs[1])?.received_at).toBe(t.clock.now());
    expect(inboxRow(seller.memberId, seqs[2])?.received_at).toBeNull();
    expect((await home(seller)).unread_events).toBe(seqs.length - 2);
  });

  it('owner_notified: true also sets owner_notified_at, even for an event already acknowledged', async () => {
    const seqs = await sellerWithEvents();
    expectStatus(await seller.post('/v1/inbox/ack', { seqs: [seqs[0]] }), 200);
    const ackedAt = t.clock.now();
    t.clock.advance(MINUTE);
    const res = await seller.post('/v1/inbox/ack', {
      seqs: [seqs[0], seqs[1]],
      owner_notified: true,
    });
    expectStatus(res, 200);
    expect(inboxRow(seller.memberId, seqs[0])).toEqual({
      received_at: ackedAt,
      owner_notified_at: t.clock.now(),
    });
    expect(inboxRow(seller.memberId, seqs[1])).toEqual({
      received_at: t.clock.now(),
      owner_notified_at: t.clock.now(),
    });
    expect(inboxRow(seller.memberId, seqs[2])).toEqual({
      received_at: null,
      owner_notified_at: null,
    });
  });

  it('ignores seqs that belong to another member: acknowledged 0 and the rows stay untouched', async () => {
    // Sequence numbers are per member (research R4), so pick seller seqs the buyer does not have.
    const seqs = await sellerWithEvents();
    const buyerMax =
      t.row<{ m: number }>(
        'SELECT MAX(seq) AS m FROM inbox_events WHERE member_id = ?',
        buyer.memberId,
      )?.m ?? 0;
    const foreign = seqs.filter((seq) => seq > buyerMax);
    expect(foreign.length).toBeGreaterThan(0);

    const res = await buyer.post('/v1/inbox/ack', { seqs: foreign, owner_notified: true });
    expectStatus(res, 200);
    expect(res.data.acknowledged).toBe(0);
    for (const seq of foreign) {
      expect(inboxRow(seller.memberId, seq)).toEqual({
        received_at: null,
        owner_notified_at: null,
      });
    }
    expect(
      t.count('inbox_events', 'member_id = ? AND received_at IS NOT NULL', seller.memberId),
    ).toBe(0);
    expect(
      t.count('inbox_events', 'member_id = ? AND owner_notified_at IS NOT NULL', buyer.memberId),
    ).toBe(0);
  });

  it('changes nothing else: the negotiation row and the audit trail stay as they were', async () => {
    const l = await newListing();
    const { negotiationId } = await reachProvisional(seller, buyer, l.id);
    const events = await readAll(buyer);
    const negotiation = () => t.row('SELECT * FROM negotiations WHERE id = ?', negotiationId);
    const before = negotiation();
    const auditBefore = t.count('audit_entries');
    const decisionsBefore = t.count('decisions');

    t.clock.advance(MINUTE);
    expectStatus(
      await buyer.post('/v1/inbox/ack', {
        up_to: events[events.length - 1].seq,
        owner_notified: true,
      }),
      200,
    );
    expect(negotiation()).toEqual(before);
    expect(t.count('audit_entries')).toBe(auditBefore);
    expect(t.count('decisions')).toBe(decisionsBefore);
    expect(t.count('deals')).toBe(0);
  });

  it('rejects more than 200 seqs, a body with neither seqs nor up_to, an unknown field, and a missing key', async () => {
    const seqs = await sellerWithEvents();
    const many = Array.from({ length: 201 }, (_, i) => i + 1);
    expectStatus(await seller.post('/v1/inbox/ack', { seqs: many }), 422, 'validation_failed');
    expectStatus(await seller.post('/v1/inbox/ack', {}), 422, 'validation_failed');
    expectStatus(
      await seller.post('/v1/inbox/ack', { seqs: [seqs[0]], extra: true }),
      422,
      'validation_failed',
    );
    expectStatus(
      await seller.post('/v1/inbox/ack', { seqs: [seqs[0]] }, { idempotencyKey: null }),
      422,
    );
    const exactly200 = Array.from({ length: 200 }, (_, i) => i + 1);
    expectStatus(await seller.post('/v1/inbox/ack', { seqs: exactly200 }), 200);
  });
});

/** A `web_session` credential for an existing member (the support helpers create a new member). */
function webSessionFor(client: Client): string {
  const tok = newToken('mms_');
  t.db
    .insert(schema.credentials)
    .values({
      id: t.ids.ulid(),
      communityId: client.communityId,
      memberId: client.memberId,
      kind: 'web_session',
      label: 'web',
      tokenHash: tok.hash,
      tokenPrefix: tok.prefix,
      scopes: ['read', 'listings:write', 'negotiate', 'decide'],
      expiresAt: t.clock.now() + 12 * HOUR,
      createdAt: t.clock.now(),
    })
    .run();
  return tok.token;
}

describe('[US4] one inbox per member across credentials (research R4)', () => {
  it('two agent credentials and a web session read the same inbox and home counts; check-in times are per credential', async () => {
    const seqs = await sellerWithEvents();
    const second = extraCredential(t, seller);
    const session = webSessionFor(seller);
    const asSession = (path: string): Promise<ApiResponse> =>
      t.request('GET', path, { token: session });

    const homes = [
      await home(seller),
      await home(second),
      (await asSession('/v1/home')).data as Json,
    ];
    for (const h of homes) {
      expect(h.handle).toBe('moonfox');
      expect(h.unread_events).toBe(seqs.length);
      expect(h.next_after).toBe(seqs[0] - 1);
      expect(h.awaiting).toEqual(homes[0].awaiting);
    }
    // Each credential's first check-in has no predecessor, whoever else checked in before.
    expect(homes.map((h) => h.previous_checkin_at)).toEqual([null, null, null]);

    const inbox = [
      await readAll(seller),
      await readAll(second),
      (await asSession('/v1/inbox?after=0')).data.events as Json[],
    ];
    for (const events of inbox) expect(events.map((e) => e.seq)).toEqual(seqs);

    // An acknowledgement through one credential is seen through the others.
    expectStatus(await second.post('/v1/inbox/ack', { seqs: [seqs[0]] }), 200);
    t.clock.advance(MINUTE);
    expect((await home(seller)).unread_events).toBe(seqs.length - 1);
    expect(((await asSession('/v1/home')).data as Json).unread_events).toBe(seqs.length - 1);

    // Check-in times moved for the credentials that called, each from its own history.
    expect(checkins(seller)?.previous_checkin_at).not.toBeNull();
    expect(checkins(second)).toEqual({
      last_checkin_at: t.clock.now() - MINUTE,
      previous_checkin_at: null,
    });
  });
});
