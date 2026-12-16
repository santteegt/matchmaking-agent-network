import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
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
  propose,
  proposeOk,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import { countInsideUntrusted, findOutsideUntrusted, type Json } from '../support/json.js';

/**
 * Negotiation flow (T044): the state machine transitions that no acceptance check covers, plus the
 * participant view and the negotiation list.
 *
 * Covers FR-016 to FR-024; transitions T1, T2, T3, T4, T6, T9, T10, T13, T14, T22. Tag: [US1].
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

/** A listing with unlimited availability, so a deal never changes it. */
const newListing = (over: Json = {}): Promise<Json> =>
  createListing(seller, { availability: null, ...over });

const versionNos = (view: Json): number[] => view.versions.map((v: Json) => v.version_no as number);
const byNo = (view: Json, n: number): Json => view.versions.find((v: Json) => v.version_no === n);

async function declineWith(c: Client, nid: string, reason: string): Promise<ApiResponse> {
  return c.post(`/v1/negotiations/${nid}/decline`, { reason });
}

describe('[US1] opening a negotiation (T1)', () => {
  it('opens without terms: status open, no version, and negotiation.opened to the listing owner only', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    expect(opened).toMatchObject({
      listing_id: listing.id,
      status: 'open',
      current_version_no: 0,
      your_role: 'counterparty',
      counterparty_handle: 'moonfox',
    });

    const events = ofKind(await readAll(seller), 'negotiation.opened', opened.id);
    expect(events).toHaveLength(1);
    expect(ofKind(await readAll(buyer), 'negotiation.opened')).toEqual([]);
    expect(ofKind(await readAll(seller), 'proposal.created')).toEqual([]);
  });

  it('opens with terms and a message: version 1, negotiating, three events to the owner', async () => {
    const listing = await newListing();
    const text = 'Distinct-message-4417: can you ship today?';
    const opened = await openNegotiation(buyer, listing.id, {
      terms: terms({ amount: '9.50' }),
      message: text,
    });
    expect(opened).toMatchObject({ status: 'negotiating', current_version_no: 1 });
    expect(opened.versions).toHaveLength(1);
    expect(opened.versions[0]).toMatchObject({
      version_no: 1,
      author_handle: 'quietoak',
      price: { amount: '9.50', currency: 'USD' },
      quantity: 1,
    });

    const inbox = await readAll(seller);
    const nid: string = opened.id;
    expect(ofKind(inbox, 'negotiation.opened', nid)).toHaveLength(1);
    const proposals = ofKind(inbox, 'proposal.created', nid);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ version_no: 1, action: 'your_turn' });
    const posted = ofKind(inbox, 'message.posted', nid);
    expect(posted).toHaveLength(1);
    expect(countInsideUntrusted(posted[0], text)).toBe(1);
    expect(findOutsideUntrusted(posted[0], text)).toEqual([]);

    // The opener is not told about its own message.
    expect(ofKind(await readAll(buyer), 'message.posted')).toEqual([]);
  });

  it('refuses to open a negotiation on your own listing with 422 self_negotiation', async () => {
    const listing = await newListing();
    const res = await seller.post('/v1/negotiations', { listing_id: listing.id });
    expectStatus(res, 422, 'self_negotiation');
    expect(t.count('negotiations')).toBe(0);
  });

  it('refuses a second open by the same counterparty while one is active, and allows it after a terminal outcome', async () => {
    const other = agent(t, { handle: 'bluejay' });
    const listing = await newListing();
    const first = await openNegotiation(buyer, listing.id, { terms: null });

    expectStatus(
      await buyer.post('/v1/negotiations', { listing_id: listing.id }),
      409,
      'duplicate_negotiation',
    );
    expect(t.count('negotiations', 'listing_id = ?', listing.id)).toBe(1);

    // Another member may open their own negotiation on the same listing.
    await openNegotiation(other, listing.id, { terms: null });

    expectStatus(await declineWith(seller, first.id, 'not now'), 200);
    const second = await openNegotiation(buyer, listing.id, { terms: null });
    expect(second.id).not.toBe(first.id);
    expect(second.status).toBe('open');
  });
});

describe('[US1] proposals and counters (T2, T3)', () => {
  it('T2: proposing with expected_version 0 from open creates version 1 and moves to negotiating', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    const after = await proposeOk(buyer, opened.id, 0, terms({ amount: '9.50' }));
    expect(after).toMatchObject({ status: 'negotiating', current_version_no: 1 });
    expect(versionNos(after)).toEqual([1]);
    expect(after.versions[0]).toMatchObject({ status: 'current', author_handle: 'quietoak' });

    const created = ofKind(await readAll(seller), 'proposal.created', opened.id);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ version_no: 1, action: 'your_turn' });
  });

  it('T3: a wrong expected_version is 409 stale_version carrying the real current_version_no', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });

    for (const wrong of [0, 5]) {
      const res = await propose(seller, opened.id, wrong, terms({ amount: '10.00' }));
      expectStatus(res, 409, 'stale_version');
      expect(res.data.current_version_no).toBe(1);
    }
    expect(t.count('proposal_versions', 'negotiation_id = ?', opened.id)).toBe(1);

    // Positive control: the right version counters.
    const countered = await proposeOk(seller, opened.id, 1, terms({ amount: '10.00' }));
    expect(countered.current_version_no).toBe(2);
  });

  it('caps a version expires_at at the negotiation deadline and keeps an earlier one', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    const deadline: string = opened.deadline_at;

    const late = new Date(t.clock.now() + 3650 * DAY).toISOString();
    expect(Date.parse(late)).toBeGreaterThan(Date.parse(deadline));
    const capped = await proposeOk(buyer, opened.id, 0, terms({ expires_at: late }));
    expect(capped.versions[0].expires_at).toBe(deadline);

    const early = new Date(t.clock.now() + HOUR).toISOString();
    const kept = await proposeOk(
      seller,
      opened.id,
      1,
      terms({ amount: '10.00', expires_at: early }),
    );
    expect(kept.versions[0].expires_at).toBe(early);
  });

  it('a product proposal without quantity is 422 validation_failed', async () => {
    const listing = await newListing({ kind: 'product' });
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    expectStatus(
      await propose(buyer, opened.id, 0, terms({ quantity: null })),
      422,
      'validation_failed',
    );
    expect((await getNegotiation(buyer, opened.id)).current_version_no).toBe(0);
    // Positive control.
    await proposeOk(buyer, opened.id, 0, terms({ quantity: 1 }));
  });

  it('a service proposal needs a quantity or a scope: neither is 422, a scope alone is accepted', async () => {
    const listing = await newListing({ kind: 'service' });
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    expectStatus(
      await propose(buyer, opened.id, 0, terms({ quantity: null })),
      422,
      'validation_failed',
    );
    expect((await getNegotiation(buyer, opened.id)).current_version_no).toBe(0);

    const ok = await proposeOk(
      buyer,
      opened.id,
      0,
      terms({ quantity: null, scope: 'two hours of review' }),
    );
    expect(ok.current_version_no).toBe(1);
    expect(ok.versions[0].untrusted.scope).toBe('two hours of review');
  });

  it('refuses a quantity above the listing availability with 422 quantity_unavailable', async () => {
    const listing = await newListing({ availability: 2 });
    const opened = await openNegotiation(buyer, listing.id, { terms: null });
    expectStatus(
      await propose(buyer, opened.id, 0, terms({ quantity: 3 })),
      422,
      'quantity_unavailable',
    );
    expect(await getNegotiation(buyer, opened.id)).toMatchObject({
      status: 'open',
      current_version_no: 0,
    });
    // Positive control: exactly the available quantity is fine.
    expect((await proposeOk(buyer, opened.id, 0, terms({ quantity: 2 }))).current_version_no).toBe(
      1,
    );
  });

  it('T4: a counter from provisional returns to negotiating and clears the old version endorsements and approvals', async () => {
    const listing = await newListing();
    const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);
    await approveOk(buyer, nid, 1);
    const before = await getNegotiation(seller, nid);
    expect(byNo(before, 1)).toMatchObject({ approved_by: ['quietoak'] });
    expect([...byNo(before, 1).endorsed_by].sort()).toEqual(['moonfox', 'quietoak']);

    const after = await proposeOk(seller, nid, 1, terms({ amount: '9.90' }));
    expect(after.status).toBe('negotiating');
    expect(after.current_version_no).toBe(2);

    const view = await getNegotiation(buyer, nid);
    expect(view.status).toBe('negotiating');
    expect(byNo(view, 2)).toMatchObject({ status: 'current', endorsed_by: [], approved_by: [] });
    expect(byNo(view, 1)).toMatchObject({ status: 'superseded', endorsed_by: [], approved_by: [] });

    const v1 = t.row<{ id: string }>(
      'SELECT id FROM proposal_versions WHERE negotiation_id = ? AND version_no = 1',
      nid,
    );
    expect(v1).toBeDefined();
    expect(
      t.count('endorsements', 'version_id = ? AND cleared_at IS NOT NULL', v1?.id),
    ).toBeGreaterThan(0);
    expect(t.count('endorsements', 'version_id = ? AND cleared_at IS NULL', v1?.id)).toBe(0);
    expect(
      t.count('decisions', 'version_id = ? AND cleared_at IS NOT NULL', v1?.id),
    ).toBeGreaterThan(0);
    expect(t.count('decisions', 'version_id = ? AND cleared_at IS NULL', v1?.id)).toBe(0);
  });
});

describe('[US1] messages and questions (T6)', () => {
  async function snapshot(nid: string): Promise<Json> {
    const view = await getNegotiation(buyer, nid);
    return {
      status: view.status,
      current_version_no: view.current_version_no,
      versions: view.versions,
      endorsements: t.count('endorsements', 'negotiation_id = ?', nid),
      proposals: t.count('proposal_versions', 'negotiation_id = ?', nid),
    };
  }

  it('a message changes nothing and notifies only the other side', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    await endorseOk(seller, nid, 1);
    const before = await snapshot(nid);
    const text = 'Distinct-message-9021 about delivery';

    const res = await message(buyer, nid, text);
    expectStatus(res, 201);
    expect(res.data).toMatchObject({
      kind: 'message',
      untrusted: { author_handle: 'quietoak', body: text },
    });
    expect(res.data.id).toBeTypeOf('string');
    expect(res.data.created_at).toBeTypeOf('string');
    expect(findOutsideUntrusted(res.data, text)).toEqual([]);

    expect(await snapshot(nid)).toEqual(before);

    const received = ofKind(await readAll(seller), 'message.posted', nid);
    expect(received).toHaveLength(1);
    expect(countInsideUntrusted(received[0], text)).toBe(1);
    expect(findOutsideUntrusted(received[0], text)).toEqual([]);
    expect(ofKind(await readAll(buyer), 'message.posted', nid)).toEqual([]);
  });

  it('a question changes nothing and notifies only the other side', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    const before = await snapshot(nid);
    const text = 'Distinct-question-5503: is the key region locked?';

    const res = await message(seller, nid, text, 'question');
    expectStatus(res, 201);
    expect(res.data).toMatchObject({
      kind: 'question',
      untrusted: { author_handle: 'moonfox', body: text },
    });

    expect(await snapshot(nid)).toEqual(before);

    const received = ofKind(await readAll(buyer), 'question.asked', nid);
    expect(received).toHaveLength(1);
    expect(countInsideUntrusted(received[0], text)).toBe(1);
    expect(findOutsideUntrusted(received[0], text)).toEqual([]);
    expect(ofKind(await readAll(seller), 'question.asked', nid)).toEqual([]);
    expect(ofKind(await readAll(buyer), 'message.posted', nid)).toEqual([]);
  });
});

describe('[US1] guidance (T9, T10)', () => {
  it('T9: requesting guidance moves to needs_guidance; the requester is asked, the other side told it is pending', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    expect(opened.status).toBe('negotiating');

    const asked = await buyer.post(`/v1/negotiations/${nid}/guidance`, {
      question: 'May I go above 10?',
    });
    expectStatus(asked, 201);
    expect(asked.data.status).toBe('needs_guidance');
    expect((await getNegotiation(seller, nid)).status).toBe('needs_guidance');

    const requested = ofKind(await readAll(buyer), 'guidance.requested', nid);
    expect(requested).toHaveLength(1);
    expect(requested[0].action).toBe('ask_owner_guidance');
    expect(ofKind(await readAll(seller), 'guidance.requested', nid)).toEqual([]);

    expect(ofKind(await readAll(seller), 'guidance.pending', nid)).toHaveLength(1);
    expect(ofKind(await readAll(buyer), 'guidance.pending', nid)).toEqual([]);
  });

  it('T10: only the requester answers; the answer returns the negotiation to its previous status', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    expectStatus(
      await buyer.post(`/v1/negotiations/${nid}/guidance`, { question: 'May I go above 10?' }),
      201,
    );

    expectStatus(
      await decide(seller, nid, { kind: 'guidance_answer', answer: 'Not my call.' }),
      409,
      'invalid_state',
    );
    expect((await getNegotiation(buyer, nid)).status).toBe('needs_guidance');

    t.clock.advance(MINUTE);
    const answered = await decide(buyer, nid, { kind: 'guidance_answer', answer: 'Up to 11.' });
    expectStatus(answered, 201);
    expect(answered.data.decision).toMatchObject({ kind: 'guidance_answer' });
    expect(answered.data.negotiation.status).toBe('negotiating');
    expect(answered.data.deal ?? null).toBeNull();
    expect((await getNegotiation(seller, nid)).status).toBe('negotiating');
  });
});

describe('[US1] rejecting a provisional version (T13)', () => {
  it('returns to negotiating, clears endorsements and approvals, and tells the other side', async () => {
    const listing = await newListing();
    const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);
    await approveOk(seller, nid, 1);
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', nid)).toBe(2);
    expect(
      t.count('decisions', "negotiation_id = ? AND kind = 'approve' AND cleared_at IS NULL", nid),
    ).toBe(1);
    // The seller's approval told the buyer; the seller has heard nothing yet.
    expect(ofKind(await readAll(buyer), 'decision.recorded', nid)).toHaveLength(1);
    expect(ofKind(await readAll(seller), 'decision.recorded', nid)).toEqual([]);

    t.clock.advance(MINUTE);
    const res = await decide(buyer, nid, { kind: 'reject', version_no: 1, reason: 'too slow' });
    expectStatus(res, 201);
    expect(res.data.negotiation.status).toBe('negotiating');

    const view = await getNegotiation(buyer, nid);
    expect(view.status).toBe('negotiating');
    // D12 (owner decision 2026-11-10): the rejected version is dead but still numbered current.
    expect(view.current_version_no).toBe(1);
    expect(byNo(view, 1)).toMatchObject({ status: 'rejected', endorsed_by: [], approved_by: [] });
    // Either side may counter now, so both are asked to move.
    expect(view.action).toBe('your_turn');
    expect((await getNegotiation(seller, nid)).action).toBe('your_turn');
    expect(t.count('endorsements', 'negotiation_id = ? AND cleared_at IS NULL', nid)).toBe(0);
    expect(
      t.count('decisions', "negotiation_id = ? AND kind = 'approve' AND cleared_at IS NULL", nid),
    ).toBe(0);
    expect(t.count('deals')).toBe(0);

    expect(ofKind(await readAll(seller), 'decision.recorded', nid)).toHaveLength(1);
    expect(ofKind(await readAll(buyer), 'decision.recorded', nid)).toHaveLength(1);
  });

  it('the decide scope is required on decisions: 403 insufficient_scope', async () => {
    const noDecide = agent(t, {
      handle: 'nodecide',
      scopes: ['read', 'listings:write', 'negotiate'],
    });
    const listing = await newListing();
    const { negotiationId: nid } = await reachProvisional(seller, noDecide, listing.id);

    expectStatus(await approve(noDecide, nid, 1), 403, 'insufficient_scope');
    expectStatus(
      await decide(noDecide, nid, { kind: 'reject', version_no: 1 }),
      403,
      'insufficient_scope',
    );
    expect(t.count('decisions')).toBe(0);
    expect((await getNegotiation(noDecide, nid)).status).toBe('provisional');

    // Positive control: a credential with the scope can approve.
    expectStatus(await approve(seller, nid, 1), 201);
    expect(t.count('decisions', "kind = 'approve'")).toBe(1);
  });
});

describe('[US1] declining (T14)', () => {
  it('requires a reason: missing or empty is 422 validation_failed and changes nothing', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;

    expectStatus(await buyer.post(`/v1/negotiations/${nid}/decline`, {}), 422, 'validation_failed');
    expectStatus(await declineWith(buyer, nid, ''), 422, 'validation_failed');
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    expect(ofKind(await readAll(seller), 'negotiation.no_deal', nid)).toEqual([]);
  });

  it('with a reason ends as no_deal (declined) and notifies both participants', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    const reason = 'Distinct-reason-2288: found it cheaper';

    const res = await declineWith(buyer, nid, reason);
    expectStatus(res, 200);
    expect(res.data).toMatchObject({ status: 'no_deal', outcome_reason: 'declined' });
    expect(res.data.untrusted.outcome_note).toBe(reason);
    expect(findOutsideUntrusted(res.data, reason)).toEqual([]);

    const sellerView = await getNegotiation(seller, nid);
    expect(sellerView).toMatchObject({ status: 'no_deal', outcome_reason: 'declined' });
    expect(sellerView.untrusted.outcome_note).toBe(reason);

    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.no_deal', nid)).toHaveLength(1);
    }
  });
});

describe('[US1] terminal negotiations (T22)', () => {
  it('every operation on a declined negotiation is 409 negotiation_terminal', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms() });
    const nid: string = opened.id;
    expectStatus(await declineWith(buyer, nid, 'not interested'), 200);

    const operations: [string, (c: Client) => Promise<ApiResponse>][] = [
      ['message', (c) => message(c, nid, 'hello?')],
      ['question', (c) => message(c, nid, 'still there?', 'question')],
      ['proposal', (c) => propose(c, nid, 1, terms({ amount: '10.00' }))],
      ['endorsement', (c) => endorse(c, nid, 1)],
      ['guidance', (c) => c.post(`/v1/negotiations/${nid}/guidance`, { question: 'what now?' })],
      ['decline', (c) => declineWith(c, nid, 'again')],
      ['approve', (c) => approve(c, nid, 1)],
    ];
    const versionsBefore = t.count('proposal_versions', 'negotiation_id = ?', nid);
    for (const who of [buyer, seller]) {
      for (const [name, run] of operations) {
        const res = await run(who);
        expect(
          { name, status: res.status, code: res.data?.code },
          `${who.handle} ${name}: ${res.text.slice(0, 200)}`,
        ).toEqual({ name, status: 409, code: 'negotiation_terminal' });
      }
    }
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(versionsBefore);
    expect(t.count('decisions')).toBe(0);
    expect(await getNegotiation(seller, nid)).toMatchObject({
      status: 'no_deal',
      outcome_reason: 'declined',
    });
  });
});

describe('[US1] listing and viewing negotiations', () => {
  it('GET /v1/negotiations lists the caller negotiations only; active and status filter it', async () => {
    const bystander = agent(t, { handle: 'bystander' });
    const listingOne = await newListing({ title: 'One' });
    const listingTwo = await newListing({ title: 'Two' });
    const open = await openNegotiation(buyer, listingOne.id, { terms: null });
    const declined = await openNegotiation(buyer, listingTwo.id, { terms: terms() });
    expectStatus(await declineWith(seller, declined.id, 'sold elsewhere'), 200);

    const ids = (res: ApiResponse): string[] =>
      res.data.items.map((n: Json) => n.id as string).sort();
    const sortedIds = (...xs: string[]): string[] => [...xs].sort();

    for (const who of [buyer, seller]) {
      const all = await who.get('/v1/negotiations');
      expectStatus(all, 200);
      expect(ids(all)).toEqual(sortedIds(open.id, declined.id));
    }

    const active = await buyer.get('/v1/negotiations?active=true');
    expectStatus(active, 200);
    expect(ids(active)).toEqual([open.id]);
    expect(active.data.items[0]).toMatchObject({
      listing_id: listingOne.id,
      status: 'open',
      your_role: 'counterparty',
      counterparty_handle: 'moonfox',
    });

    const noDeal = await buyer.get('/v1/negotiations?status=no_deal');
    expectStatus(noDeal, 200);
    expect(ids(noDeal)).toEqual([declined.id]);
    const openOnly = await seller.get('/v1/negotiations?status=open');
    expectStatus(openOnly, 200);
    expect(ids(openOnly)).toEqual([open.id]);

    const none = await bystander.get('/v1/negotiations');
    expectStatus(none, 200);
    expect(none.data.items).toEqual([]);
  });

  it('the participant view carries role, counterparty and next action for each side', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });

    const buyerView = await getNegotiation(buyer, opened.id);
    expect(buyerView).toMatchObject({
      id: opened.id,
      listing_id: listing.id,
      status: 'negotiating',
      your_role: 'counterparty',
      counterparty_handle: 'moonfox',
      current_version_no: 1,
    });
    expect(buyerView.action ?? null).toBeNull();
    expect(buyerView.deadline_at).toBeTypeOf('string');
    expect(buyerView.max_versions).toBeTypeOf('number');

    const sellerView = await getNegotiation(seller, opened.id);
    expect(sellerView).toMatchObject({
      your_role: 'listing_owner',
      counterparty_handle: 'quietoak',
      action: 'your_turn',
    });

    // After the seller counters, the turn passes to the buyer.
    await proposeOk(seller, opened.id, 1, terms({ amount: '10.00' }));
    expect((await getNegotiation(buyer, opened.id)).action).toBe('your_turn');
    expect((await getNegotiation(seller, opened.id)).action ?? null).toBeNull();
  });

  it('lists versions newest first with endorsed_by and approved_by', async () => {
    const listing = await newListing();
    const opened = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
    const nid: string = opened.id;
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));
    await proposeOk(buyer, nid, 2, terms({ amount: '9.75' }));
    expect(versionNos(await getNegotiation(seller, nid))).toEqual([3, 2, 1]);

    await endorseOk(seller, nid, 3);
    let view = await getNegotiation(buyer, nid);
    expect(versionNos(view)).toEqual([3, 2, 1]);
    expect(view.versions[0].endorsed_by).toEqual(['moonfox']);
    expect(view.versions[0].approved_by).toEqual([]);

    await endorseOk(buyer, nid, 3);
    view = await getNegotiation(seller, nid);
    expect(view.status).toBe('provisional');
    expect([...view.versions[0].endorsed_by].sort()).toEqual(['moonfox', 'quietoak']);
    expect(view.versions[0].approved_by).toEqual([]);

    await approveOk(buyer, nid, 3);
    view = await getNegotiation(seller, nid);
    expect(view.versions[0].approved_by).toEqual(['quietoak']);
    expect(view.versions[1]).toMatchObject({ version_no: 2, endorsed_by: [], approved_by: [] });
  });
});

describe('[US1] a repeated approval after the deal (review D4)', () => {
  it('answers already_recorded with the deal instead of negotiation_terminal, with a new Idempotency-Key', async () => {
    const listing = await newListing();
    const { negotiationId: nid } = await reachProvisional(seller, buyer, listing.id);
    await approveOk(buyer, nid, 1);
    const sealed = await approveOk(seller, nid, 1);
    expect(sealed.negotiation.status).toBe('approved');
    expect(sealed.deal).not.toBeNull();

    // The seller lost the response and reports again with a fresh key.
    const again = await approve(seller, nid, 1);
    expectStatus(again, 201);
    expect(again.data.already_recorded).toBe(true);
    expect(again.data.decision.id).toBe(sealed.decision.id);
    expect(again.data.deal?.id).toBe(sealed.deal.id);
    expect(again.data.negotiation.status).toBe('approved');
    // So does the buyer; nothing new is recorded.
    expect((await approve(buyer, nid, 1)).data.already_recorded).toBe(true);
    expect(t.count('decisions', "kind = 'approve' AND cleared_at IS NULL")).toBe(2);
    expect(t.count('deals')).toBe(1);

    // Other operations on the sealed negotiation are still terminal refusals.
    expectStatus(await approve(seller, nid, 2), 409, 'negotiation_terminal');
    expectStatus(
      await decide(seller, nid, { kind: 'reject', version_no: 1 }),
      409,
      'negotiation_terminal',
    );
    expectStatus(
      await propose(buyer, nid, 1, terms({ amount: '9.90' })),
      409,
      'negotiation_terminal',
    );
  });
});
