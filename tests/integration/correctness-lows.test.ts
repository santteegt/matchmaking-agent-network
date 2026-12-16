import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, newIdempotencyKey, type Client } from '../support/actors.js';
import { createTestApp, type Faults, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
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
  reachProvisional,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * The correctness lows of the two reviews of feature 001 (MVP review D5 to D11, implementation
 * review D8, D9, D12 to D14), closed on 2026-11-10. D11 lives in `schema.test.ts`, D12 in
 * `tests/unit/rate-limit-middleware.test.ts`. Tag: [polish].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;
let faults: Faults;

async function setup(config: Record<string, string | number> = {}): Promise<void> {
  faults = {};
  t = await createTestApp({ config, faults });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
}

afterEach(async () => {
  await t.close();
});

interface AuditRow {
  action: string;
  visibility: string;
  detail: Json;
  untrusted: Json;
  actor_member_id: string | null;
}

/** Audit rows of a negotiation (or of any subject when `nid` is omitted), oldest first. */
function audits(action: string, nid?: string): AuditRow[] {
  const rows = t.rows<Record<string, unknown>>(
    `SELECT * FROM audit_entries WHERE action = ?${nid ? ' AND negotiation_id = ?' : ''} ORDER BY at, id`,
    ...(nid ? [action, nid] : [action]),
  );
  return rows.map((r) => ({
    action: r.action as string,
    visibility: r.visibility as string,
    detail: JSON.parse(r.detail as string),
    untrusted: r.untrusted === null ? null : JSON.parse(r.untrusted as string),
    actor_member_id: (r.actor_member_id as string | null) ?? null,
  }));
}

const inHours = (h: number): string => new Date(t.clock.now() + h * HOUR).toISOString();

describe('[polish] D5: refused approvals and rejections are audited for the owner', () => {
  beforeEach(() => setup());

  it('writes decision.refused with the code and the cited version for version_not_current, invalid_state and awaiting_guidance', async () => {
    const listing = await createListing(seller, { availability: null });

    // invalid_state: version 1 exists but nobody endorsed it yet.
    const early = await openNegotiation(buyer, listing.id);
    expectStatus(await approve(buyer, early.id, 1), 409, 'invalid_state');
    const [invalid] = audits('decision.refused', early.id);
    expect(invalid).toMatchObject({
      visibility: 'owner',
      actor_member_id: buyer.memberId,
      detail: { kind: 'approve', code: 'invalid_state', version_no: 1 },
    });

    // version_not_current: a provisional negotiation, a rejection citing version 2.
    const second = await createListing(seller, { availability: null, title: 'Second key' });
    const { negotiationId } = await reachProvisional(seller, buyer, second.id);
    expectStatus(
      await decide(seller, negotiationId, { kind: 'reject', version_no: 2 }),
      409,
      'version_not_current',
    );
    const [notCurrent] = audits('decision.refused', negotiationId);
    expect(notCurrent).toMatchObject({
      visibility: 'owner',
      actor_member_id: seller.memberId,
      detail: { kind: 'reject', code: 'version_not_current', version_no: 2, current_version_no: 1 },
    });

    // awaiting_guidance: the seller asked its owner; the buyer's approval is refused.
    expectStatus(
      await seller.post(`/v1/negotiations/${negotiationId}/guidance`, { question: 'Go on?' }),
      201,
    );
    expectStatus(await approve(buyer, negotiationId, 1), 409, 'awaiting_guidance');
    const refused = audits('decision.refused', negotiationId);
    expect(refused).toHaveLength(2);
    expect(refused[1]).toMatchObject({
      visibility: 'owner',
      actor_member_id: buyer.memberId,
      detail: { kind: 'approve', code: 'awaiting_guidance', version_no: 1 },
    });
    // Nothing reached the other side.
    expect(JSON.stringify(await readAll(seller))).not.toContain('decision.refused');
  });

  it('writes decision.refused for version_expired, and a stored retry replays without a second row', async () => {
    const listing = await createListing(seller, { availability: null });
    const { negotiationId } = await reachProvisional(seller, buyer, listing.id, {
      expires_at: inHours(1),
    });
    t.clock.advance(2 * HOUR);
    const key = newIdempotencyKey('approve');
    const body = { kind: 'approve', version_no: 1 };
    const path = `/v1/negotiations/${negotiationId}/decisions`;
    expectStatus(await buyer.post(path, body, { idempotencyKey: key }), 409, 'version_expired');
    const replay = await buyer.post(path, body, { idempotencyKey: key });
    expectStatus(replay, 409, 'version_expired');
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    const rows = audits('decision.refused', negotiationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      visibility: 'owner',
      detail: { kind: 'approve', code: 'version_expired', version_no: 1 },
    });
  });
});

describe('[polish] D6 and D7: guidance state changes are visible to both sides, without text', () => {
  beforeEach(() => setup());

  it('audits T9 and T10 for participants with no text, keeps the text owner-only, and tells the other side the guidance was answered', async () => {
    const QUESTION = 'Accept 10.50 with delivery in 24h?';
    const ANSWER = 'Counter at 10, no lower.';
    const listing = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, listing.id);

    expectStatus(
      await seller.post(`/v1/negotiations/${n.id}/guidance`, { question: QUESTION }),
      201,
    );
    const [requested] = audits('negotiation.guidance_requested', n.id);
    expect(requested).toMatchObject({
      visibility: 'participants',
      untrusted: null,
      detail: { transition: 'T9', from: 'negotiating', to: 'needs_guidance' },
    });
    const [question] = audits('guidance.request', n.id);
    expect(question).toMatchObject({ visibility: 'owner', untrusted: { question: QUESTION } });

    t.clock.advance(MINUTE);
    expectStatus(await decide(seller, n.id, { kind: 'guidance_answer', answer: ANSWER }), 201);
    const [answered] = audits('negotiation.guidance_answered', n.id);
    expect(answered).toMatchObject({
      visibility: 'participants',
      untrusted: null,
      detail: { transition: 'T10', from: 'needs_guidance', to: 'negotiating' },
    });
    const [answer] = audits('decision.guidance_answer', n.id);
    expect(answer).toMatchObject({ visibility: 'owner', untrusted: { answer: ANSWER } });
    expect(JSON.stringify(requested)).not.toContain(QUESTION);
    expect(JSON.stringify(answered)).not.toContain(ANSWER);

    // The other side: guidance.pending, then a text-free guidance.answered.
    const buyerEvents = await readAll(buyer);
    const pending = ofKind(buyerEvents, 'guidance.pending', n.id);
    const cleared = ofKind(buyerEvents, 'guidance.answered', n.id);
    expect(pending).toHaveLength(1);
    expect(cleared).toHaveLength(1);
    expect(cleared[0].seq).toBeGreaterThan(pending[0].seq);
    expect(cleared[0].untrusted ?? null).toBeNull();
    expect(cleared[0].service.status).toBe('negotiating');
    expect(JSON.stringify(buyerEvents)).not.toContain(ANSWER);
    expect(JSON.stringify(buyerEvents)).not.toContain(QUESTION);

    // The requester still gets the answer in untrusted.
    const [own] = ofKind(await readAll(seller), 'guidance.answered', n.id);
    expect(own.untrusted).toMatchObject({ author_handle: 'moonfox', answer: ANSWER });
  });
});

describe('[polish] D8 (review): the 24-hour idempotency window holds at lookup', () => {
  beforeEach(() => setup());

  it('replays within 24 hours and runs the request anew afterwards, without a maintenance purge', async () => {
    const listing = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, listing.id);
    const key = newIdempotencyKey('msg');
    const path = `/v1/negotiations/${n.id}/messages`;
    const body = { kind: 'message', body: 'Still interested.' };
    const messages = (): number => t.count('messages', 'negotiation_id = ?', n.id);

    expectStatus(await buyer.post(path, body, { idempotencyKey: key }), 201);
    expect(messages()).toBe(1);

    t.clock.advance(DAY - 1);
    const replay = await buyer.post(path, body, { idempotencyKey: key });
    expectStatus(replay, 201);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(messages()).toBe(1);

    t.clock.advance(1);
    const fresh = await buyer.post(path, body, { idempotencyKey: key });
    expectStatus(fresh, 201);
    expect(fresh.headers.get('idempotent-replayed')).toBeNull();
    expect(messages()).toBe(2);
    // The old record was replaced, so the key now replays the new response.
    const again = await buyer.post(path, body, { idempotencyKey: key });
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(again.data.id).toBe(fresh.data.id);
    expect(
      t.count('idempotency_records', 'credential_id = ? AND key = ?', buyer.credentialId, key),
    ).toBe(1);
  });
});

describe('[polish] D9: refused turns count against turns_per_hour', () => {
  beforeEach(() => setup({ RATE_TURNS_PER_HOUR: 3, RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: 1 }));

  it('counts a refused message against the per-negotiation message limit', async () => {
    const listing = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, listing.id);
    expectStatus(await buyer.post(`/v1/negotiations/${n.id}/decline`, { reason: 'No.' }), 200);
    expectStatus(await message(buyer, n.id, 'Wait!'), 409, 'negotiation_terminal');
    expectStatus(await message(buyer, n.id, 'Wait!'), 429, 'rate_limited');
    expect(audits('message.refused_terminal', n.id)).toHaveLength(1);
  });

  it('limits an agent looping on a terminal negotiation like a busy one; a replay of a refusal is free', async () => {
    const listing = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, listing.id); // turn 1
    expectStatus(await buyer.post(`/v1/negotiations/${n.id}/decline`, { reason: 'No.' }), 200); // turn 2

    const key = newIdempotencyKey('endorse');
    const path = `/v1/negotiations/${n.id}/endorsements`;
    expectStatus(
      await buyer.post(path, { version_no: 1 }, { idempotencyKey: key }),
      409,
      'negotiation_terminal',
    ); // turn 3, refused
    const replay = await buyer.post(path, { version_no: 1 }, { idempotencyKey: key });
    expectStatus(replay, 409, 'negotiation_terminal');
    expect(replay.headers.get('idempotent-replayed')).toBe('true');

    // The budget is spent: the next attempt is a 429, and the 429 itself counts nothing.
    expectStatus(await endorse(buyer, n.id, 1), 429, 'rate_limited');
    expectStatus(await endorse(buyer, n.id, 1), 429, 'rate_limited');
    expect(audits('endorse.refused_terminal', n.id)).toHaveLength(1);
    expect(audits('rate_limited')).toHaveLength(2);
    const counted = t.row<{ n: number }>(
      "SELECT COALESCE(SUM(count), 0) AS n FROM rate_limit_counters WHERE credential_id = ? AND limit_key = 'turns_per_hour'",
      buyer.credentialId,
    )?.n;
    expect(counted).toBe(3);
  });
});

describe('[polish] D10: an expired version shows no endorsements or approvals', () => {
  beforeEach(() => setup());

  it('returns empty endorsed_by and approved_by for a version past expires_at, to participants and admins, without writing', async () => {
    const root = admin(t, { handle: 'overseer' });
    const listing = await createListing(seller, { availability: null });
    const { negotiationId } = await reachProvisional(seller, buyer, listing.id, {
      expires_at: inHours(1),
    });
    await approveOk(buyer, negotiationId, 1);
    const live = await getNegotiation(buyer, negotiationId);
    expect(live.versions[0].endorsed_by.sort()).toEqual(['moonfox', 'quietoak']);
    expect(live.versions[0].approved_by).toEqual(['quietoak']);

    t.clock.advance(2 * HOUR);
    for (const view of [
      await getNegotiation(buyer, negotiationId),
      await getNegotiation(seller, negotiationId),
      (await root.get(`/v1/admin/negotiations/${negotiationId}`)).data,
    ]) {
      expect(view.versions[0].status).toBe('expired');
      expect(view.versions[0].endorsed_by).toEqual([]);
      expect(view.versions[0].approved_by).toEqual([]);
    }
    // Reads never write: the rows are cleared by the next mutation (T16), not by the read.
    expect(t.count('decisions', 'negotiation_id = ? AND cleared_at IS NULL', negotiationId)).toBe(
      1,
    );
  });
});

describe('[polish] D13: a sibling past its deadline expires as deadline before a close', () => {
  beforeEach(() => setup());

  const stored = (nid: string) =>
    t.row<{ status: string; outcome_reason: string }>(
      'SELECT status, outcome_reason FROM negotiations WHERE id = ?',
      nid,
    );

  it('T21: a sell-out expires an overdue sibling (T15) instead of closing it', async () => {
    const late = agent(t, { handle: 'latebird' });
    const listing = await createListing(seller, { availability: 1 });
    const overdue = await openNegotiation(late, listing.id); // deadline in 7 days
    t.clock.advance(6 * DAY);
    const { negotiationId } = await reachProvisional(seller, buyer, listing.id, {
      expires_at: inHours(72),
    });
    t.clock.advance(DAY + HOUR); // past the sibling's deadline only
    await approveOk(buyer, negotiationId, 1);
    const done = await approveOk(seller, negotiationId, 1);
    expect(done.deal).not.toBeNull();

    expect(stored(overdue.id)).toEqual({ status: 'expired', outcome_reason: 'deadline' });
    expect(audits('negotiation.expire', overdue.id)).toHaveLength(1);
    expect(audits('negotiation.close_no_longer_available', overdue.id)).toHaveLength(0);
    const events = await readAll(late);
    expect(ofKind(events, 'negotiation.expired', overdue.id)).toHaveLength(1);
    expect(ofKind(events, 'negotiation.closed', overdue.id)).toHaveLength(0);
  });

  it('T20: a withdrawal expires an overdue negotiation and closes the others', async () => {
    const late = agent(t, { handle: 'latebird' });
    const listing = await createListing(seller, { availability: null });
    const overdue = await openNegotiation(late, listing.id);
    t.clock.advance(6 * DAY);
    const current = await openNegotiation(buyer, listing.id);
    t.clock.advance(DAY + HOUR);
    expectStatus(await seller.patch(`/v1/listings/${listing.id}`, { status: 'withdrawn' }), 200);

    expect(stored(overdue.id)).toEqual({ status: 'expired', outcome_reason: 'deadline' });
    expect(stored(current.id)).toEqual({ status: 'closed', outcome_reason: 'listing_withdrawn' });
    expect(audits('negotiation.close_listing_withdrawn', overdue.id)).toHaveLength(0);
  });
});

describe('[polish] D14: a credential revoked or disabled after authentication stops the mutation', () => {
  beforeEach(() => setup());

  /** Sets `column` on the buyer's credential inside the mutation's own transaction, once. */
  function changeDuringRequest(column: 'revoked_at' | 'disabled_at'): void {
    faults['auth.findCredentialById'] = () => {
      delete faults['auth.findCredentialById'];
      t.sqlite
        .prepare(`UPDATE credentials SET ${column} = ? WHERE id = ?`)
        .run(t.clock.now(), buyer.credentialId);
    };
  }

  it.each([
    ['revoked_at', 401, 'credential_revoked', 'credential.refused_revoked'],
    ['disabled_at', 403, 'credential_disabled', 'credential.refused_disabled'],
  ] as const)(
    '%s set in flight: %i %s, nothing written but the admin audit entry',
    async (column, status, code, action) => {
      const listing = await createListing(seller, { availability: null });
      const n = await openNegotiation(buyer, listing.id);
      const before = {
        messages: t.count('messages'),
        events: t.count('inbox_events'),
        records: t.count('idempotency_records'),
      };
      changeDuringRequest(column);
      expectStatus(await message(buyer, n.id, 'One more thing.'), status, code);
      expect({
        messages: t.count('messages'),
        events: t.count('inbox_events'),
        records: t.count('idempotency_records'),
      }).toEqual(before);
      const [row] = audits(action);
      expect(row).toMatchObject({ visibility: 'admin', detail: { stage: 'mutation' } });
      // The next request is refused by the authenticator as usual.
      expectStatus(await endorse(buyer, n.id, 1), status, code);
    },
  );

  it('lets the mutation through when the credential is unchanged', async () => {
    const listing = await createListing(seller, { availability: null });
    const n = await openNegotiation(buyer, listing.id);
    await endorseOk(seller, n.id, 1);
    expectStatus(await message(buyer, n.id, 'Thanks.'), 201);
  });
});
