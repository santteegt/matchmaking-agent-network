import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, newIdempotencyKey, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import {
  approve,
  createListing,
  endorseOk,
  expectStatus,
  getNegotiation,
  message,
  openNegotiation,
  proposeOk,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Acceptance check 3 (T020): an agent that was offline reads every event once, in order; retries
 * create nothing new; acknowledging changes nothing.
 *
 * Covers FR-030 to FR-034, FR-040; US4 scenarios 1 to 4. Tag: [US4].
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

interface Offline {
  n1: string;
  n2: string;
  n3: string;
}

/**
 * While the buyer is "offline" exactly ten events are created for it (data-model T2, T3, T6, T7):
 * n1: own proposal.created, endorsement.recorded, proposal.created (counter), message.posted,
 * question.asked; n2: own proposal.created, proposal.created (counter), message.posted,
 * question.asked; n3: proposal.created (the seller proposes after an open without terms).
 */
async function tenEventsWhileOffline(): Promise<Offline> {
  const l1 = await createListing(seller, { title: 'First', availability: null });
  const l2 = await createListing(seller, { title: 'Second', availability: null });
  const l3 = await createListing(seller, { title: 'Third', availability: null });

  const n1 = await openNegotiation(buyer, l1.id, { terms: terms({ amount: '9.50' }) }); // buyer 1
  await endorseOk(seller, n1.id, 1); // buyer 2
  await proposeOk(seller, n1.id, 1, terms({ amount: '10.00' })); // buyer 3
  expect((await message(seller, n1.id, 'Is 10.00 fine?')).status).toBe(201); // buyer 4
  expect((await message(seller, n1.id, 'Do you need the key today?', 'question')).status).toBe(201); // buyer 5

  const n2 = await openNegotiation(buyer, l2.id, { terms: terms({ amount: '9.50' }) }); // buyer 6
  await proposeOk(seller, n2.id, 1, terms({ amount: '10.50' })); // buyer 7
  expect((await message(seller, n2.id, 'Second listing note')).status).toBe(201); // buyer 8
  expect((await message(seller, n2.id, 'Second listing question?', 'question')).status).toBe(201); // buyer 9

  const n3 = await openNegotiation(buyer, l3.id, { terms: null }); // none for the buyer
  await proposeOk(seller, n3.id, 0, terms({ amount: '11.00' })); // buyer 10

  return { n1: n1.id, n2: n2.id, n3: n3.id };
}

describe('[US4] offline catch-up', () => {
  it('summarises, pages every event exactly once in creation order, and repeated reads are harmless (scenarios 1 and 4)', async () => {
    const { n1, n2, n3 } = await tenEventsWhileOffline();
    expect(t.count('inbox_events', 'member_id = ?', buyer.memberId)).toBe(10);

    const home1 = await buyer.get('/v1/home');
    expectStatus(home1, 200);
    expect(home1.data).toMatchObject({
      handle: 'quietoak',
      unread_events: 10,
      next_after: 0,
      previous_checkin_at: null,
      now: t.clock.iso(),
    });
    expect(home1.data.awaiting.your_turn.count).toBe(3);
    expect([...home1.data.awaiting.your_turn.negotiation_ids].sort()).toEqual([n1, n2, n3].sort());
    expect(home1.data.awaiting.owner_decisions).toMatchObject({ count: 0, negotiation_ids: [] });
    expect(home1.data.awaiting.owner_guidance.count).toBe(0);
    expect(home1.data.skill_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(home1.data.limits).toMatchObject({ checkins_per_minute: expect.any(Number) });

    // The second check-in shows the time of the first (FR-031).
    const firstAt: string = home1.data.now;
    t.clock.advance(5 * MINUTE);
    const home2 = await buyer.get('/v1/home');
    expect(home2.data.previous_checkin_at).toBe(firstAt);
    expect(home2.data.now).toBe(t.clock.iso());

    // Page with a small limit from the cursor the summary gave.
    const seen: Json[] = [];
    let after: number = home1.data.next_after;
    const pageSizes: number[] = [];
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await buyer.get(`/v1/inbox?after=${after}&limit=4`);
      expectStatus(page, 200);
      pageSizes.push(page.data.events.length);
      seen.push(...page.data.events);
      after = page.data.next_after;
      if (!page.data.has_more) break;
    }
    expect(pageSizes).toEqual([4, 4, 2]);
    const seqs = seen.map((e) => e.seq);
    expect(seqs).toHaveLength(10);
    expect(new Set(seqs).size).toBe(10);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    expect(seen.map((e) => e.kind)).toEqual([
      'proposal.created',
      'endorsement.recorded',
      'proposal.created',
      'message.posted',
      'question.asked',
      'proposal.created',
      'proposal.created',
      'message.posted',
      'question.asked',
      'proposal.created',
    ]);
    expect(after).toBe(seqs[9]);

    // Re-reading the same cursor returns the same events and does not touch first_delivered_at.
    const delivered = t.rows<{
      seq: number;
      first_delivered_at: number | null;
      received_at: number | null;
    }>(
      'SELECT seq, first_delivered_at, received_at FROM inbox_events WHERE member_id = ? ORDER BY seq',
      buyer.memberId,
    );
    expect(delivered.every((r) => r.first_delivered_at !== null)).toBe(true);
    expect(delivered.every((r) => r.received_at === null)).toBe(true);
    t.clock.advance(MINUTE);
    const again = await readAll(buyer, { limit: 4 });
    expect(again).toEqual(seen);
    const afterReread = t.rows<{ seq: number; first_delivered_at: number | null }>(
      'SELECT seq, first_delivered_at FROM inbox_events WHERE member_id = ? ORDER BY seq',
      buyer.memberId,
    );
    expect(afterReread.map((r) => r.first_delivered_at)).toEqual(
      delivered.map((r) => r.first_delivered_at),
    );
  });

  it('acknowledging marks received and owner-notified, changes nothing else (scenario 2)', async () => {
    const l = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, l.id);
    await endorseOk(seller, n.id, 1);
    await endorseOk(buyer, n.id, 1);
    expect((await getNegotiation(buyer, n.id)).status).toBe('provisional');

    const [request] = ofKind(await readAll(buyer), 'decision.requested', n.id);
    expect(request).toMatchObject({ action: 'ask_owner_decision', version_no: 1 });

    const ack = await buyer.post('/v1/inbox/ack', { seqs: [request.seq] });
    expectStatus(ack, 200);
    expect(ack.data.acknowledged).toBe(1);
    const row = () =>
      t.row<{
        received_at: number | null;
        owner_notified_at: number | null;
        decided_at: number | null;
      }>(
        'SELECT received_at, owner_notified_at, decided_at FROM inbox_events WHERE member_id = ? AND seq = ?',
        buyer.memberId,
        request.seq,
      );
    expect(row()).toEqual({
      received_at: t.clock.now(),
      owner_notified_at: null,
      decided_at: null,
    });
    expect((await getNegotiation(buyer, n.id)).status).toBe('provisional');
    expect(t.count('decisions')).toBe(0);

    t.clock.advance(MINUTE);
    const notified = await buyer.post('/v1/inbox/ack', {
      seqs: [request.seq],
      owner_notified: true,
    });
    expectStatus(notified, 200);
    expect(row()?.owner_notified_at).toBe(t.clock.now());
    expect((await getNegotiation(buyer, n.id)).status).toBe('provisional');
    expect(t.count('decisions')).toBe(0);
    expect(t.count('deals')).toBe(0);

    // The event stays readable after acknowledgement, now marked received.
    const reread = ofKind(await readAll(buyer), 'decision.requested', n.id)[0];
    expect(reread.received_at).not.toBeNull();
  });

  it('records the decision time on the decision request and treats repeats as one decision (scenario 3)', async () => {
    const l = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, l.id);
    await endorseOk(seller, n.id, 1);
    await endorseOk(buyer, n.id, 1);

    const key = newIdempotencyKey('approve');
    t.clock.advance(MINUTE);
    const first = await buyer.post(
      `/v1/negotiations/${n.id}/decisions`,
      { kind: 'approve', version_no: 1 },
      { idempotencyKey: key },
    );
    expectStatus(first, 201);
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    expect(first.data.already_recorded ?? false).toBe(false);

    const decidedAt = t.row<{ decided_at: number | null }>(
      "SELECT decided_at FROM inbox_events WHERE member_id = ? AND kind = 'decision.requested' AND negotiation_id = ?",
      buyer.memberId,
      n.id,
    );
    expect(decidedAt?.decided_at).toBe(t.clock.now());
    const decisionRows = () =>
      t.count(
        'decisions',
        "member_id = ? AND kind = 'approve' AND cleared_at IS NULL",
        buyer.memberId,
      );
    expect(decisionRows()).toBe(1);

    // Same key, same body: the stored response is replayed byte for byte.
    const replay = await buyer.post(
      `/v1/negotiations/${n.id}/decisions`,
      { kind: 'approve', version_no: 1 },
      { idempotencyKey: key },
    );
    expectStatus(replay, 201);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(replay.text).toBe(first.text);
    expect(decisionRows()).toBe(1);

    // New key, same approval: accepted as a repeat, no second decision.
    t.clock.advance(MINUTE);
    const repeat = await approve(buyer, n.id, 1);
    expectStatus(repeat, 201);
    expect(repeat.data.already_recorded).toBe(true);
    expect(repeat.data.decision.id).toBe(first.data.decision.id);
    expect(decisionRows()).toBe(1);

    // Same key, different body: refused.
    const reused = await buyer.post(
      `/v1/negotiations/${n.id}/decisions`,
      { kind: 'reject', version_no: 1 },
      { idempotencyKey: key },
    );
    expectStatus(reused, 422, 'idempotency_key_reused');
    expect((await getNegotiation(buyer, n.id)).status).toBe('provisional');
    expect(t.count('decisions', "member_id = ? AND kind = 'reject'", buyer.memberId)).toBe(0);
  });

  it('replaying a proposal or a message with its key creates no second version or message', async () => {
    const l = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, l.id);
    await proposeOk(seller, n.id, 1, terms({ amount: '10.50' })); // version 2 by the seller

    const counterKey = newIdempotencyKey('counter');
    const body = { expected_version: 2, terms: terms({ amount: '9.75' }) };
    const first = await buyer.post(`/v1/negotiations/${n.id}/proposals`, body, {
      idempotencyKey: counterKey,
    });
    expectStatus(first, 201);
    const replay = await buyer.post(`/v1/negotiations/${n.id}/proposals`, body, {
      idempotencyKey: counterKey,
    });
    expectStatus(replay, 201);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(replay.data).toEqual(first.data);
    expect(t.count('proposal_versions', 'negotiation_id = ?', n.id)).toBe(3);
    expect(
      t.count(
        'inbox_events',
        "negotiation_id = ? AND kind = 'proposal.created' AND version_no = 3",
        n.id,
      ),
    ).toBe(2);

    const messageKey = newIdempotencyKey('msg');
    const msg = { kind: 'message', body: 'Same text, sent twice by a flaky network' };
    const m1 = await buyer.post(`/v1/negotiations/${n.id}/messages`, msg, {
      idempotencyKey: messageKey,
    });
    const m2 = await buyer.post(`/v1/negotiations/${n.id}/messages`, msg, {
      idempotencyKey: messageKey,
    });
    expectStatus(m1, 201);
    expectStatus(m2, 201);
    expect(m2.data).toEqual(m1.data);
    expect(m2.headers.get('idempotent-replayed')).toBe('true');
    expect(t.count('messages', 'negotiation_id = ?', n.id)).toBe(1);
    expect(t.count('inbox_events', "negotiation_id = ? AND kind = 'message.posted'", n.id)).toBe(1);
  });
});
