import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, seedListing, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import {
  createListing,
  endorseOk,
  expectStatus,
  getNegotiation,
  openNegotiation,
  putPolicy,
  reachDeal,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import type { Json } from '../support/json.js';

/**
 * Acceptance check 2 (T019): private threads and private policies are unreadable by others.
 *
 * Covers FR-004, FR-011, FR-012, FR-016, FR-041. Blocks: [US1] (threads, community scope, identity
 * leak scan), [US2] (/v1/me), [US5] (policies), [US6] (admin identity and admin views).
 *
 * Every "404 for outsiders" assertion has a positive control (the participant gets 200 first), so a
 * missing route cannot satisfy it.
 */

let t: TestApp;
let a: Client; // listing owner, handle moonfox
let b: Client; // counterparty, handle quietoak
let c: Client; // unrelated member, handle brightfin
let root: Client; // admin who is not a participant

beforeEach(async () => {
  t = await createTestApp();
  a = agent(t, { handle: 'moonfox' });
  b = agent(t, { handle: 'quietoak' });
  c = agent(t, { handle: 'brightfin' });
  root = admin(t, { handle: 'overseer' });
});

afterEach(async () => {
  await t.close();
});

function noIdentity(json: unknown, ...clients: Client[]): void {
  const text = JSON.stringify(json);
  for (const client of clients) {
    for (const value of client.identityStrings()) expect(text).not.toContain(value);
  }
}

describe('[US1] threads and community scope', () => {
  it('hides a negotiation and every operation under it from a third member (404)', async () => {
    const listing = await createListing(a);
    const n = await openNegotiation(b, listing.id);
    const nid: string = n.id;

    // Positive controls: both participants read it.
    expect((await getNegotiation(a, nid)).id).toBe(nid);
    expect((await getNegotiation(b, nid)).id).toBe(nid);

    const base = `/v1/negotiations/${nid}`;
    const attempts: [string, string, Json][] = [
      ['GET', base, undefined],
      ['POST', `${base}/messages`, { body: 'hello from outside' }],
      ['POST', `${base}/proposals`, { expected_version: 1, terms: terms({ amount: '5.00' }) }],
      ['POST', `${base}/endorsements`, { version_no: 1 }],
      ['POST', `${base}/guidance`, { question: 'may I join?' }],
      ['POST', `${base}/decline`, { reason: 'not my business' }],
      ['POST', `${base}/decisions`, { kind: 'approve', version_no: 1 }],
    ];
    for (const [method, path, body] of attempts) {
      const res = await c.request(method, path, body);
      expectStatus(res, 404, 'not_found');
    }

    const list = await c.get('/v1/negotiations');
    expectStatus(list, 200);
    expect(list.data.items.map((x: { id: string }) => x.id)).not.toContain(nid);
    const mine = await a.get('/v1/negotiations');
    expect(mine.data.items.map((x: { id: string }) => x.id)).toContain(nid);

    // Nothing the outsider tried changed the negotiation.
    const after = await getNegotiation(a, nid);
    expect(after.messages).toHaveLength(0);
    expect(after.current_version_no).toBe(1);
  });

  it('refuses unauthenticated reads', async () => {
    const listing = await createListing(a);
    const res = await t.request('GET', '/v1/listings');
    expectStatus(res, 401, 'unauthorized');
    const one = await t.request('GET', `/v1/listings/${listing.id}`);
    expectStatus(one, 401, 'unauthorized');
    expectStatus(await a.get('/v1/listings'), 200);
  });

  it('scopes every record to the community: another community sees nothing and is seen by nothing', async () => {
    const mine = await createListing(a);
    const outsider = agent(t, { handle: 'farfox', communityId: 'othercommunity' });
    const foreignListingId = seedListing(t, outsider, { title: 'Foreign listing' });

    // This community's member: the other community's listing does not exist.
    expectStatus(await a.get(`/v1/listings/${foreignListingId}`), 404, 'not_found');
    const search = await a.get('/v1/listings');
    expectStatus(search, 200);
    const ids = search.data.items.map((l: { id: string }) => l.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(foreignListingId);

    // The other community's member holds no credential here: authentication fails, nothing is read.
    const res = await outsider.get(`/v1/listings/${mine.id}`);
    expect([401, 404]).toContain(res.status);
    expect(JSON.stringify(res.data)).not.toContain('Steam key');
    const list = await outsider.get('/v1/listings');
    expect([401, 404]).toContain(list.status);
    expect(JSON.stringify(list.data)).not.toContain(mine.id);

    // And an opening against the foreign listing id cannot be made.
    expectStatus(
      await a.post('/v1/negotiations', { listing_id: foreignListingId, terms: terms() }),
      404,
      'not_found',
    );
  });

  it('never exposes Portal subject, Discord handle or email in listing, negotiation, inbox, deal or home responses', async () => {
    const listing = await createListing(a, { link_url: 'https://shop.example.test/k' });
    const n = await openNegotiation(b, listing.id);
    await endorseOk(a, n.id, 1);
    await endorseOk(b, n.id, 1);
    const dealt = await reachDeal(a, c, (await createListing(a)).id);

    const responses: Json[] = [];
    for (const [who, path] of [
      [b, `/v1/listings/${listing.id}`],
      [b, '/v1/listings'],
      [b, `/v1/negotiations/${n.id}`],
      [a, `/v1/negotiations/${n.id}`],
      [b, '/v1/negotiations'],
      [a, '/v1/negotiations'],
      [a, '/v1/home'],
      [c, '/v1/deals'],
      [a, '/v1/deals'],
    ] as [Client, string][]) {
      const res = await who.get(path);
      expectStatus(res, 200);
      responses.push(res.data);
    }
    responses.push(dealt.result, await readAll(a), await readAll(b), await readAll(c));
    noIdentity(responses, a, b, c);
  });
});

describe('[US2] who am I', () => {
  it('GET /v1/me returns handle, role, credential and limits, and no identity values', async () => {
    const res = await a.get('/v1/me');
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      handle: 'moonfox',
      community_id: t.config.communityId,
      role: 'member',
      credential: { id: a.credentialId, kind: 'agent', prefix: a.tokenPrefix },
    });
    expect(res.data.credential.scopes).toEqual(['read', 'listings:write', 'negotiate', 'decide']);
    expect(res.data.limits).toMatchObject({ listings_per_day: expect.any(Number) });
    expect(res.data.skill_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(res.text).not.toContain(a.token);
    noIdentity(res.data, a);
    expect(Object.keys(res.data)).not.toEqual(
      expect.arrayContaining(['email', 'discord_handle', 'portal_subject']),
    );
  });
});

describe('[US5] private policies are readable by their owner only', () => {
  it('keeps each policy keyed by (listing, member) and unreadable by everyone else, admins included', async () => {
    const listing = await createListing(a, { availability: 5 });
    const url = `/v1/listings/${listing.id}/policy`;

    // Before any policy exists: 404 for everyone (nothing to read).
    expectStatus(await a.get(url), 404, 'not_found');

    await putPolicy(a, listing.id, { min_amount: '7.31' }, 'secret-soft-pref-xyz');
    const own = await a.get(url);
    expectStatus(own, 200);
    expect(own.data.hard_limits).toEqual({ min_amount: '7.31' });
    expect(own.data.soft_preferences).toBe('secret-soft-pref-xyz');

    for (const outsider of [b, c, root]) {
      expectStatus(await outsider.get(url), 404, 'not_found');
    }

    // A counterparty sets its own limits on someone else's listing; each side reads only its own.
    await putPolicy(b, listing.id, { max_amount: '13.37' });
    const buyerPolicy = await b.get(url);
    expectStatus(buyerPolicy, 200);
    expect(buyerPolicy.data.hard_limits).toEqual({ max_amount: '13.37' });
    expect(buyerPolicy.text).not.toContain('7.31');
    expect(buyerPolicy.text).not.toContain('secret-soft-pref-xyz');
    const sellerAgain = await a.get(url);
    expect(sellerAgain.data.hard_limits).toEqual({ min_amount: '7.31' });
    expect(sellerAgain.text).not.toContain('13.37');
    expectStatus(await c.get(url), 404, 'not_found');
    expectStatus(await root.get(url), 404, 'not_found');
  });
});

describe('[US6] identity and admin views', () => {
  it('refuses non-admins (403) and lets admins read the identity map, with an audit entry', async () => {
    const listing = await createListing(a);
    const n = await openNegotiation(b, listing.id);

    expectStatus(await c.get('/v1/admin/members/moonfox/identity'), 403);
    expectStatus(await c.get(`/v1/admin/negotiations/${n.id}`), 403);
    expectStatus(await b.get(`/v1/admin/negotiations/${n.id}`), 403);

    const identity = await root.get('/v1/admin/members/moonfox/identity');
    expectStatus(identity, 200);
    expect(identity.data).toMatchObject({
      handle: 'moonfox',
      admission_source: 'invite',
      discord_handle: a.identity.discordHandle,
      email: a.identity.email,
    });
    expectStatus(await root.get(`/v1/admin/negotiations/${n.id}`), 200);

    const audited = t.rows(
      "SELECT actor_member_id, visibility FROM audit_entries WHERE action = 'admin.identity_lookup'",
    );
    expect(audited.length).toBeGreaterThanOrEqual(1);
    expect(audited[0].actor_member_id).toBe(root.memberId);
  });

  it('shows an admin no private policy value anywhere in the admin views', async () => {
    const listing = await createListing(a, { availability: 5 });
    await putPolicy(a, listing.id, { min_amount: '7.31' }, 'secret-soft-pref-xyz');
    await putPolicy(b, listing.id, { max_amount: '13.37' }, 'buyer-soft-pref-abc');
    const n = await openNegotiation(b, listing.id, { terms: terms({ amount: '7.00' }) });
    // The seller's endorsement of 7.00 is below its floor: refused, audited with visibility owner.
    expectStatus(
      await a.post(`/v1/negotiations/${n.id}/endorsements`, { version_no: 1 }),
      422,
      'hard_limit_violation',
    );

    const detail = await root.get(`/v1/admin/negotiations/${n.id}`);
    expectStatus(detail, 200);
    const overview = await root.get('/v1/admin/overview');
    expectStatus(overview, 200);
    for (const secret of ['7.31', '13.37', 'secret-soft-pref-xyz', 'buyer-soft-pref-abc']) {
      expect(detail.text).not.toContain(secret);
      expect(overview.text).not.toContain(secret);
    }
    // The refusal itself is visible to a non-participant admin, without any limit value.
    const refusal = detail.data.timeline.find(
      (e: Json) => e.action === 'endorse.refused_hard_limit',
    );
    expect(refusal).toBeDefined();
    expect(refusal.visibility).toBe('owner');
    expect(JSON.stringify(refusal)).not.toContain('7.31');
  });

  it('gives an admin who takes part in a negotiation the participant view only', async () => {
    const listing = await createListing(a, { availability: 5 });
    await putPolicy(a, listing.id, { min_amount: '7.31' });
    const n = await openNegotiation(root, listing.id, { terms: terms({ amount: '7.00' }) });
    // Owner-visibility entry on the seller's side: its endorsement is refused.
    expectStatus(
      await a.post(`/v1/negotiations/${n.id}/endorsements`, { version_no: 1 }),
      422,
      'hard_limit_violation',
    );

    // No admin detail and no admin action for a participant admin.
    expectStatus(await root.get(`/v1/admin/negotiations/${n.id}`), 403);
    for (const action of ['pause', 'resume', 'close']) {
      expectStatus(
        await root.post(`/v1/admin/negotiations/${n.id}/${action}`, {
          reason: 'conflict of interest',
        }),
        403,
      );
    }
    expect((await getNegotiation(a, n.id)).status).toBe('negotiating');

    // The participant view works and shows nothing of the other side's owner-visibility entries.
    const view = await root.get(`/v1/negotiations/${n.id}`);
    expectStatus(view, 200);
    expect(view.data.id).toBe(n.id);
    const text = JSON.stringify([
      view.data,
      await root.get('/v1/home').then((r) => r.data),
      await readAll(root),
    ]);
    for (const trace of ['7.31', 'hard_limit', 'refused', 'min_amount'])
      expect(text).not.toContain(trace);
    expect(view.data).not.toHaveProperty('timeline');
  });
});
