import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, MINUTE } from '../support/clock.js';
import {
  approve,
  createListing,
  decide,
  endorse,
  expectStatus,
  getNegotiation,
  message,
  openNegotiation,
  propose,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Acceptance check 6 (T023): guidance, no-deal and admin interventions appear in the timeline.
 *
 * Covers FR-023, FR-037, FR-038. Blocks: [US1] (guidance and decline behaviour), [US6] (the
 * actor-attributed admin timeline). Audit action names for guidance and decline are not fixed by the
 * data model, so the timeline is searched by pattern; the admin actions are `admin.pause`,
 * `admin.resume` and `admin.close` (T110).
 */

let t: TestApp;
let seller: Client;
let buyer: Client;
let root: Client;

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
  root = admin(t, { handle: 'overseer' });
});

afterEach(async () => {
  await t.close();
});

const QUESTION = 'Seller offers 10.50 with delivery in 24h. Accept, or counter at 10?';
const ANSWER = 'Counter at 10, no lower.';
const DECLINE = 'Owner decided not to buy this week.';

async function openAtV1(): Promise<string> {
  const listing = await createListing(seller, { availability: null });
  return (await openNegotiation(buyer, listing.id)).id;
}

const untrustedValues = (entry: Json): string[] =>
  Object.values(entry.untrusted ?? {}).filter((v) => typeof v === 'string') as string[];

describe('[US1] guidance and decline', () => {
  it('needs_guidance: the requester gets the question, the other side only a pending notice; state-changing operations are blocked', async () => {
    const nid = await openAtV1();

    const asked = await seller.post(`/v1/negotiations/${nid}/guidance`, { question: QUESTION });
    expectStatus(asked, 201);
    expect(asked.data.status).toBe('needs_guidance');

    const [requested] = ofKind(await readAll(seller), 'guidance.requested', nid);
    expect(requested.action).toBe('ask_owner_guidance');
    expect(untrustedValues(requested)).toContain(QUESTION);
    expect(JSON.stringify(requested.service)).not.toContain(QUESTION);

    const pending = ofKind(await readAll(buyer), 'guidance.pending', nid);
    expect(pending).toHaveLength(1);
    expect(pending[0].action ?? null).toBeNull();
    expect(JSON.stringify(pending[0])).not.toContain(QUESTION);

    const sellerView = await getNegotiation(seller, nid);
    expect(JSON.stringify(sellerView.guidance)).toContain(QUESTION);
    const buyerView = await getNegotiation(buyer, nid);
    expect(buyerView.guidance).toBeNull();
    expect(JSON.stringify(buyerView)).not.toContain(QUESTION);

    // Blocked for both sides.
    for (const who of [seller, buyer]) {
      expectStatus(
        await propose(who, nid, 1, terms({ amount: '10.00' })),
        409,
        'awaiting_guidance',
      );
      expectStatus(await endorse(who, nid, 1), 409, 'awaiting_guidance');
      expectStatus(await approve(who, nid, 1), 409, 'awaiting_guidance');
      expectStatus(
        await decide(who, nid, { kind: 'reject', version_no: 1 }),
        409,
        'awaiting_guidance',
      );
    }
    // Allowed: messages and questions.
    expectStatus(await message(buyer, nid, 'Take your time.'), 201);
    expectStatus(await message(seller, nid, 'Anything to add?', 'question'), 201);
    expect((await getNegotiation(seller, nid)).status).toBe('needs_guidance');

    // Only the requester's owner answers.
    expectStatus(
      await decide(buyer, nid, { kind: 'guidance_answer', answer: ANSWER }),
      409,
      'invalid_state',
    );
    t.clock.advance(MINUTE);
    const answered = await decide(seller, nid, { kind: 'guidance_answer', answer: ANSWER });
    expectStatus(answered, 201);
    expect(answered.data.negotiation.status).toBe('negotiating');
    expect(ofKind(await readAll(seller), 'guidance.answered', nid)).toHaveLength(1);
    expect((await getNegotiation(buyer, nid)).guidance).toBeNull();
    expect((await getNegotiation(seller, nid)).guidance).toBeNull();

    // The negotiation moves again.
    expectStatus(await propose(seller, nid, 1, terms({ amount: '10.00' })), 201);
  });

  it('the deadline keeps running during needs_guidance', async () => {
    const nid = await openAtV1();
    expectStatus(
      await buyer.post(`/v1/negotiations/${nid}/guidance`, { question: 'May I go above 10?' }),
      201,
    );
    t.clock.advance(8 * DAY);
    expect(await getNegotiation(buyer, nid)).toMatchObject({
      status: 'expired',
      outcome_reason: 'deadline',
    });
    expectStatus(await message(seller, nid, 'too late'), 409, 'negotiation_terminal');
  });

  it('a guidance request from provisional returns there after the answer', async () => {
    const nid = await openAtV1();
    await endorse(seller, nid, 1);
    await endorse(buyer, nid, 1);
    expect((await getNegotiation(buyer, nid)).status).toBe('provisional');
    expectStatus(
      await buyer.post(`/v1/negotiations/${nid}/guidance`, { question: 'Still fine at 9.50?' }),
      201,
    );
    expect((await getNegotiation(seller, nid)).status).toBe('needs_guidance');
    expectStatus(await decide(buyer, nid, { kind: 'guidance_answer', answer: 'Yes.' }), 201);
    expect((await getNegotiation(seller, nid)).status).toBe('provisional');
  });

  it('decline with a reason ends the negotiation as no_deal for both sides', async () => {
    const nid = await openAtV1();
    const res = await buyer.post(`/v1/negotiations/${nid}/decline`, { reason: DECLINE });
    expectStatus(res, 200);
    expect(res.data).toMatchObject({ status: 'no_deal', outcome_reason: 'declined' });
    expect(res.data.untrusted.outcome_note).toBe(DECLINE);
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.no_deal', nid)).toHaveLength(1);
    }
    expectStatus(await message(seller, nid, 'wait'), 409, 'negotiation_terminal');
    expectStatus(await propose(seller, nid, 1), 409, 'negotiation_terminal');
    expect(t.count('deals')).toBe(0);
  });
});

describe('[US6] the admin timeline', () => {
  it('records guidance requested, guidance answered and decline with their actors, question text only in untrusted', async () => {
    const nid = await openAtV1();
    t.clock.advance(MINUTE);
    expectStatus(
      await seller.post(`/v1/negotiations/${nid}/guidance`, { question: QUESTION }),
      201,
    );

    // While guidance is pending, a non-participant admin sees the question, marked untrusted.
    const midway = await root.get(`/v1/admin/negotiations/${nid}`);
    expectStatus(midway, 200);
    expect(JSON.stringify(midway.data.guidance)).toContain(QUESTION);

    t.clock.advance(MINUTE);
    expectStatus(await decide(seller, nid, { kind: 'guidance_answer', answer: ANSWER }), 201);
    t.clock.advance(MINUTE);
    expectStatus(await buyer.post(`/v1/negotiations/${nid}/decline`, { reason: DECLINE }), 200);

    const detail = await root.get(`/v1/admin/negotiations/${nid}`);
    expectStatus(detail, 200);
    const timeline: Json[] = detail.data.timeline;
    const at = timeline.map((e) => Date.parse(e.at));
    expect([...at].sort((x, y) => x - y)).toEqual(at);

    const find = (...patterns: RegExp[]): Json => {
      const entry = timeline.find((e) => patterns.every((p) => p.test(e.action)));
      expect(entry, `timeline actions: ${timeline.map((e) => e.action).join(', ')}`).toBeDefined();
      return entry as Json;
    };
    const requested = find(/guidance/, /request/);
    const answered = find(/guidance/, /answer/);
    const declined = find(/decline/);

    expect(requested).toMatchObject({
      actor_kind: 'agent',
      actor_handle: 'moonfox',
      actor_credential_prefix: seller.tokenPrefix,
    });
    expect(answered).toMatchObject({ actor_kind: 'agent', actor_handle: 'moonfox' });
    expect(declined).toMatchObject({
      actor_kind: 'agent',
      actor_handle: 'quietoak',
      actor_credential_prefix: buyer.tokenPrefix,
    });
    expect(untrustedValues(requested)).toContain(QUESTION);
    expect(untrustedValues(declined)).toContain(DECLINE);
    expect(JSON.stringify(requested.detail)).not.toContain(QUESTION);
    expect(JSON.stringify(declined.detail)).not.toContain(DECLINE);
    expect(at.indexOf(Date.parse(requested.at))).toBeLessThan(
      at.lastIndexOf(Date.parse(declined.at)),
    );
  });

  it('records admin pause, resume and close with the admin as actor, and notifies both participants', async () => {
    const nid = await openAtV1();
    const post = async (action: string, reason: string): Promise<Json> => {
      t.clock.advance(MINUTE);
      const res = await root.post(`/v1/admin/negotiations/${nid}/${action}`, { reason });
      expectStatus(res, 200);
      return res.data;
    };

    const paused = await post('pause', 'checking a report from another member');
    expect(paused.status).toBe('paused');
    // Participants are blocked while paused.
    expectStatus(
      await propose(buyer, nid, 1, terms({ amount: '9.60' })),
      409,
      'negotiation_paused',
    );
    const resumed = await post('resume', 'report cleared');
    expect(resumed.status).toBe('negotiating');
    const closed = await post('close', 'listing breaks the community rules');
    expect(closed).toMatchObject({ status: 'closed', outcome_reason: 'admin_close' });

    for (const who of [seller, buyer]) {
      const events = await readAll(who);
      for (const kind of ['negotiation.paused', 'negotiation.resumed', 'negotiation.closed']) {
        expect(ofKind(events, kind, nid), kind).toHaveLength(1);
      }
    }

    const detail = await root.get(`/v1/admin/negotiations/${nid}`);
    expectStatus(detail, 200);
    const timeline: Json[] = detail.data.timeline;
    const indexOf = (action: string): number => timeline.findIndex((e) => e.action === action);
    expect(indexOf('admin.pause')).toBeGreaterThan(-1);
    expect(indexOf('admin.pause')).toBeLessThan(indexOf('admin.resume'));
    expect(indexOf('admin.resume')).toBeLessThan(indexOf('admin.close'));

    const reasons: Record<string, string> = {
      'admin.pause': 'checking a report from another member',
      'admin.resume': 'report cleared',
      'admin.close': 'listing breaks the community rules',
    };
    for (const [action, reason] of Object.entries(reasons)) {
      const entry = timeline[indexOf(action)] as Json;
      expect(entry).toMatchObject({
        actor_kind: 'admin',
        actor_handle: 'overseer',
        actor_credential_prefix: root.tokenPrefix,
        subject_kind: expect.any(String),
      });
      expect(untrustedValues(entry)).toContain(reason);
      expect(JSON.stringify(entry.detail)).not.toContain(reason);
    }
    const at = timeline.map((e) => Date.parse(e.at));
    expect([...at].sort((x, y) => x - y)).toEqual(at);
  });
});
