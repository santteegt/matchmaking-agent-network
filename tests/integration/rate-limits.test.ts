import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agent,
  extraCredential,
  newIdempotencyKey,
  seedListing,
  type Client,
} from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
import {
  approve,
  approveOk,
  decide,
  endorse,
  endorseOk,
  expectStatus,
  listingBody,
  message,
  openNegotiation,
  propose,
  proposeOk,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Rate limits (T087): per credential, fixed UTC-aligned windows, refusals leave no trace except an
 * admin audit entry and are not stored as idempotency records.
 *
 * Covers FR-006a (research R8); limits 2 listings per day, 3 turns per hour, 2 messages per
 * negotiation per hour, 2 check-ins per minute. Tag: [US4].
 */

const LIMITS = {
  RATE_LISTINGS_PER_DAY: 2,
  RATE_TURNS_PER_HOUR: 3,
  RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: 2,
  RATE_CHECKINS_PER_MINUTE: 2,
};

let t: TestApp;
let seller: Client;
let buyer: Client;

beforeEach(async () => {
  t = await createTestApp({ config: LIMITS });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
  // A sub-second, sub-minute offset so the seconds left in a window are not round numbers.
  t.clock.advance(7 * MINUTE + 30_300);
});

afterEach(async () => {
  await t.close();
});

/** Seconds left in the fixed window the fake clock is in (the `Retry-After` the service owes). */
function msLeft(windowMs: number): number {
  const now = t.clock.now();
  return Math.floor(now / windowMs) * windowMs + windowMs - now;
}

function secondsLeft(windowMs: number): number {
  return Math.max(1, Math.ceil(msLeft(windowMs) / 1000));
}

/** Asserts a 429 `rate_limited` whose header and body agree with the window; returns `retry_after`. */
function expectRefused(res: ApiResponse, windowMs: number): number {
  expectStatus(res, 429, 'rate_limited');
  const expected = secondsLeft(windowMs);
  expect(Number(res.headers.get('retry-after'))).toBe(expected);
  expect(res.data.retry_after).toBe(expected);
  return expected;
}

const WINDOW_MS: Record<string, number> = {
  listings_per_day: DAY,
  turns_per_hour: HOUR,
  messages_per_negotiation_per_hour: HOUR,
  checkins_per_minute: MINUTE,
};

/** The counter of the window the fake clock is in (0 when no row exists). */
const used = (c: Client, limitKey: string, scopeId = ''): number => {
  const windowMs = WINDOW_MS[limitKey] as number;
  return (
    t.row<{ count: number }>(
      'SELECT count FROM rate_limit_counters WHERE credential_id = ? AND limit_key = ? AND scope_id = ? AND window_start = ?',
      c.credentialId,
      limitKey,
      scopeId,
      Math.floor(t.clock.now() / windowMs) * windowMs,
    )?.count ?? 0
  );
};

const refusalEntries = (): number =>
  t.count('audit_entries', "action = 'rate_limited' AND visibility = 'admin'");

const listingCount = (c: Client): number => t.count('listings', 'owner_member_id = ?', c.memberId);

const listing = (): string => seedListing(t, seller, { availability: null });

describe('[US4] listings per day', () => {
  it('refuses the third listing with the seconds left in the UTC day; nothing is created or counted', async () => {
    for (let i = 0; i < 2; i += 1) {
      expectStatus(await seller.post('/v1/listings', listingBody({ title: `Item ${i}` })), 201);
    }
    expect(used(seller, 'listings_per_day')).toBe(2);
    const audit = refusalEntries();

    const over = await seller.post('/v1/listings', listingBody({ title: 'Item 3' }));
    expect(expectRefused(over, DAY)).toBeLessThan(DAY / 1000);
    expect(listingCount(seller)).toBe(2);
    expect(used(seller, 'listings_per_day')).toBe(2);
    expect(refusalEntries()).toBe(audit + 1);

    // Limits are per credential: another credential of the same member and another member are free.
    const second = extraCredential(t, seller);
    expectStatus(await second.post('/v1/listings', listingBody({ title: 'Via second' })), 201);
    expectStatus(await buyer.post('/v1/listings', listingBody({ title: 'Buyer item' })), 201);
    expect(used(seller, 'listings_per_day')).toBe(2);
    expect(used(second, 'listings_per_day')).toBe(1);
  });

  it('allows the request again in the next window, and a retry with the refused Idempotency-Key succeeds', async () => {
    for (let i = 0; i < 2; i += 1)
      await seller.post('/v1/listings', listingBody({ title: `Item ${i}` }));
    const key = newIdempotencyKey('listing');
    const body = listingBody({ title: 'Third' });

    const refused = await seller.post('/v1/listings', body, { idempotencyKey: key });
    expectRefused(refused, DAY);
    expect(
      t.count('idempotency_records', 'credential_id = ? AND key = ?', seller.credentialId, key),
    ).toBe(0);

    t.clock.advance(msLeft(DAY) - 1);
    expectRefused(await seller.post('/v1/listings', listingBody({ title: 'Early' })), DAY);
    t.clock.advance(1); // exactly the start of the next UTC day
    const retried = await seller.post('/v1/listings', body, { idempotencyKey: key });
    expectStatus(retried, 201);
    expect(retried.headers.get('idempotent-replayed')).toBeNull();
    expect(listingCount(seller)).toBe(3);
    expect(used(seller, 'listings_per_day')).toBe(1);
  });
});

describe('[US4] negotiation turns per hour', () => {
  /** Three turns by the buyer: opening, endorsing the seller's counter, approving the provisional. */
  async function useThreeTurns(): Promise<{ nid: string; spare: string }> {
    const first = await openNegotiation(buyer, listing());
    await proposeOk(seller, first.id, 1, terms({ amount: '10.00' }));
    await endorseOk(buyer, first.id, 2);
    await endorseOk(seller, first.id, 2);
    await approveOk(buyer, first.id, 2);
    expect(used(buyer, 'turns_per_hour')).toBe(3);
    return { nid: first.id, spare: listing() };
  }

  it('refuses opening, proposals, endorsements, guidance, declines and decisions past the limit, leaving no trace', async () => {
    const { nid, spare } = await useThreeTurns();
    const sellerInbox = (await readAll(seller)).length;
    const buyerInbox = (await readAll(buyer)).length;
    const before = {
      negotiations: t.count('negotiations'),
      versions: t.count('proposal_versions'),
      endorsements: t.count('endorsements'),
      decisions: t.count('decisions'),
      messages: t.count('messages'),
    };
    const audit = refusalEntries();

    const attempts: Array<[string, () => Promise<ApiResponse>]> = [
      ['open', () => buyer.post('/v1/negotiations', { listing_id: spare, terms: terms() })],
      ['proposal', () => propose(buyer, nid, 2, terms({ amount: '9.00' }))],
      ['endorsement', () => endorse(buyer, nid, 2)],
      [
        'guidance',
        () => buyer.post(`/v1/negotiations/${nid}/guidance`, { question: 'Go higher?' }),
      ],
      ['decline', () => buyer.post(`/v1/negotiations/${nid}/decline`, { reason: 'No thanks' })],
      ['decision', () => decide(buyer, nid, { kind: 'reject', version_no: 2 })],
    ];
    for (const [name, attempt] of attempts) {
      const res = await attempt();
      expect(expectRefused(res, HOUR), name).toBeLessThanOrEqual(3600);
    }

    expect(refusalEntries()).toBe(audit + attempts.length);
    expect(used(buyer, 'turns_per_hour')).toBe(3);
    expect({
      negotiations: t.count('negotiations'),
      versions: t.count('proposal_versions'),
      endorsements: t.count('endorsements'),
      decisions: t.count('decisions'),
      messages: t.count('messages'),
    }).toEqual(before);
    expect((await readAll(seller)).length).toBe(sellerInbox);
    expect((await readAll(buyer)).length).toBe(buyerInbox);

    // Messages are not turns; another credential of the same member and the counterparty are free.
    expectStatus(await message(buyer, nid, 'Still allowed'), 201);
    const second = extraCredential(t, buyer);
    expectStatus(await second.post('/v1/negotiations', { listing_id: spare, terms: terms() }), 201);
    expectStatus(await approve(seller, nid, 2), 201);
    expect(used(buyer, 'turns_per_hour')).toBe(3);
  });

  it('allows the turn in the next window, and a retry with the refused Idempotency-Key succeeds', async () => {
    const { spare } = await useThreeTurns();
    const key = newIdempotencyKey('open');
    const body: Json = { listing_id: spare, terms: terms() };
    const negotiations = t.count('negotiations');

    const refused = await buyer.post('/v1/negotiations', body, { idempotencyKey: key });
    const wait = expectRefused(refused, HOUR);
    expect(
      t.count('idempotency_records', 'credential_id = ? AND key = ?', buyer.credentialId, key),
    ).toBe(0);

    t.clock.advance(wait * 1000);
    const retried = await buyer.post('/v1/negotiations', body, { idempotencyKey: key });
    expectStatus(retried, 201);
    expect(t.count('negotiations')).toBe(negotiations + 1);
    expect(used(buyer, 'turns_per_hour')).toBe(1);
  });
});

describe('[US4] messages per negotiation per hour', () => {
  it('refuses the third message in one negotiation only; a second negotiation still accepts messages', async () => {
    const n1 = (await openNegotiation(buyer, listing())).id as string;
    const n2 = (await openNegotiation(buyer, listing())).id as string;
    for (let i = 0; i < 2; i += 1) expectStatus(await message(buyer, n1, `Note ${i}`), 201);
    expect(used(buyer, 'messages_per_negotiation_per_hour', n1)).toBe(2);
    const sellerInbox = (await readAll(seller)).length;
    const audit = refusalEntries();

    expectRefused(await message(buyer, n1, 'One too many'), HOUR);
    expectRefused(await message(buyer, n1, 'A question too many', 'question'), HOUR);
    expect(t.count('messages', 'negotiation_id = ?', n1)).toBe(2);
    expect(used(buyer, 'messages_per_negotiation_per_hour', n1)).toBe(2);
    expect(refusalEntries()).toBe(audit + 2);
    expect((await readAll(seller)).length).toBe(sellerInbox);

    expectStatus(await message(buyer, n2, 'Other negotiation'), 201);
    expect(used(buyer, 'messages_per_negotiation_per_hour', n2)).toBe(1);
    // The counterparty has its own budget in the same negotiation.
    expectStatus(await message(seller, n1, 'Reply'), 201);
    expectStatus(await message(extraCredential(t, buyer), n1, 'Via second credential'), 201);
  });

  it('allows messages in the next window, and a retry with the refused Idempotency-Key succeeds', async () => {
    const n1 = (await openNegotiation(buyer, listing())).id as string;
    for (let i = 0; i < 2; i += 1) await message(buyer, n1, `Note ${i}`);
    const key = newIdempotencyKey('msg');
    const body = { kind: 'message', body: 'Delivered after the wait' };

    const refused = await buyer.post(`/v1/negotiations/${n1}/messages`, body, {
      idempotencyKey: key,
    });
    const wait = expectRefused(refused, HOUR);
    expect(
      t.count('idempotency_records', 'credential_id = ? AND key = ?', buyer.credentialId, key),
    ).toBe(0);

    t.clock.advance(wait * 1000);
    const retried = await buyer.post(`/v1/negotiations/${n1}/messages`, body, {
      idempotencyKey: key,
    });
    expectStatus(retried, 201);
    expect(t.count('messages', 'negotiation_id = ?', n1)).toBe(3);
    expect(used(buyer, 'messages_per_negotiation_per_hour', n1)).toBe(1);
  });
});

describe('[US4] check-ins per minute', () => {
  it('shares one budget between GET /v1/home and GET /v1/inbox; a refused check-in moves nothing', async () => {
    const firstHome = await buyer.get('/v1/home');
    expectStatus(firstHome, 200);
    t.clock.advance(10_000);
    expectStatus(await buyer.get('/v1/inbox'), 200);
    t.clock.advance(5_000);
    expect(used(buyer, 'checkins_per_minute')).toBe(2);
    const stamps = t.row(
      'SELECT last_checkin_at, previous_checkin_at FROM credentials WHERE id = ?',
      buyer.credentialId,
    );
    const audit = refusalEntries();

    const homeRefused = await buyer.get('/v1/home');
    const wait = expectRefused(homeRefused, MINUTE);
    expectRefused(await buyer.get('/v1/inbox'), MINUTE);
    expect(wait).toBeLessThanOrEqual(60);
    expect(used(buyer, 'checkins_per_minute')).toBe(2);
    expect(refusalEntries()).toBe(audit + 2);
    expect(
      t.row(
        'SELECT last_checkin_at, previous_checkin_at FROM credentials WHERE id = ?',
        buyer.credentialId,
      ),
    ).toEqual(stamps);

    // Per credential: the member's other credential and the other member are unaffected.
    expectStatus(await extraCredential(t, buyer).get('/v1/home'), 200);
    expectStatus(await seller.get('/v1/home'), 200);

    t.clock.advance(wait * 1000);
    const next = await buyer.get('/v1/home');
    expectStatus(next, 200);
    expect(next.data.previous_checkin_at).toBe(firstHome.data.now);
    expect(used(buyer, 'checkins_per_minute')).toBe(1);
  });
});

describe('[US4] limits in force are stated to agents', () => {
  it('GET /v1/me, /v1/home and /v1/skill.md carry the configured limits', async () => {
    const me = await buyer.get('/v1/me');
    expectStatus(me, 200);
    expect(me.data.limits).toEqual(t.config.limits);
    expect(me.data.limits).toMatchObject({
      listings_per_day: 2,
      turns_per_hour: 3,
      messages_per_negotiation_per_hour: 2,
      checkins_per_minute: 2,
    });

    const home = await buyer.get('/v1/home');
    expectStatus(home, 200);
    expect(home.data.limits).toEqual(t.config.limits);

    const skill = await t.request('GET', '/v1/skill.md');
    expectStatus(skill, 200);
    expect(skill.text).toContain('2 listings per day');
    expect(skill.text).toContain('3 negotiation turns per hour');
    expect(skill.text).toContain('2 messages per negotiation per hour');
    expect(skill.text).toContain('2 check-ins per minute');
  });
});
