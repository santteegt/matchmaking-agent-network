import { AdminNegotiation, AdminOverview, CredentialInfo, IdentityRecord } from '@mm/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  admin,
  agent,
  extraCredential,
  newIdempotencyKey,
  webMember,
  type Client,
} from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { DAY, HOUR, MINUTE } from '../support/clock.js';
import {
  approve,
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
  putPolicy,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { signedIn } from '../support/identity.js';
import { ofKind, readAll } from '../support/inbox.js';
import { countInsideUntrusted, findOutsideUntrusted, type Json } from '../support/json.js';
import { WebBrowser, WEB, termsForm } from '../support/web.js';

/**
 * Admin views and interventions (T108).
 *
 * Covers FR-004, FR-036 to FR-038; US6 scenarios 1 to 3: the overview, the non-participant detail
 * with decisions and the actor-attributed timeline (never a policy value), pause, resume and close,
 * credential disable, event requeue, the identity lookup, refusals for non-admins and the admin web
 * pages at `{BASE_PATH}/admin`. Complements the [US6] blocks of acceptance files 02, 05, 06 and 07,
 * which fix the response shapes. Tag: [US6].
 */

let t: TestApp;
let seller: Client; // listing owner
let buyer: Client; // counterparty
let root: Client; // admin who is not a participant

beforeEach(async () => {
  t = await createTestApp({
    config: {
      STALLED_AFTER_HOURS: 1,
      RATE_MESSAGES_PER_NEGOTIATION_PER_HOUR: 3,
      ADMIN_PORTAL_SUBJECTS: 'user:77',
    },
  });
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
  root = admin(t, { handle: 'overseer' });
});

afterEach(async () => {
  await t.close();
});

const REASON = 'checking a report from another member';
const NO_ID = '01J0000000000000000000NONE';

const newListing = (over: Json = {}): Promise<Json> =>
  createListing(seller, { availability: null, ...over });
const adminPost = (nid: string, action: string, reason: string = REASON): Promise<ApiResponse> =>
  root.post(`/v1/admin/negotiations/${nid}/${action}`, { reason });
/** Audit rows of one action (optionally of one negotiation), with the actor credential's prefix. */
const auditOf = (action: string, nid?: string): Json[] =>
  t.rows(
    `SELECT a.*, c.token_prefix AS prefix FROM audit_entries a
     LEFT JOIN credentials c ON c.id = a.actor_credential_id
     WHERE a.action = ?${nid ? ' AND a.negotiation_id = ?' : ''} ORDER BY a.at, a.id`,
    ...(nid ? [action, nid] : [action]),
  );
/** Admin-actor audit rows whose action matches a LIKE pattern. */
const adminAuditLike = (pattern: string): Json[] =>
  t.rows("SELECT * FROM audit_entries WHERE actor_kind = 'admin' AND action LIKE ?", pattern);
const adminAuditCount = (): number => t.count('audit_entries', "action LIKE 'admin.%'");
const home = async (c: Client): Promise<Json> => (await c.get('/v1/home')).data;
const ids = (list: Json[]): string[] => list.map((n) => n.id).sort();

async function overviewOf(): Promise<Json> {
  const res = await root.get('/v1/admin/overview');
  expectStatus(res, 200);
  expect(AdminOverview.safeParse(res.data).success, res.text.slice(0, 400)).toBe(true);
  return res.data;
}

async function pausedNegotiation(): Promise<string> {
  const n = await openNegotiation(buyer, (await newListing()).id);
  expectStatus(await adminPost(n.id, 'pause'), 200);
  return n.id;
}

describe('[US6] GET /v1/admin/overview (FR-036)', () => {
  it('lists active, stalled (at read time), pending decisions, expired versions, delivery and credentials', async () => {
    const l1 = await newListing({ title: 'First' });
    const l2 = await newListing({ title: 'Second' });
    const l3 = await newListing({ title: 'Third' });
    const expiring = terms({ expires_at: new Date(t.clock.now() + 90 * MINUTE).toISOString() });
    const n1 = await openNegotiation(buyer, l1.id, { terms: expiring });
    const { negotiationId: n2 } = await reachProvisional(seller, buyer, l2.id);
    const n3 = await openNegotiation(buyer, l3.id);
    expectStatus(await buyer.post(`/v1/negotiations/${n3.id}/decline`, { reason: 'no' }), 200);

    let o = await overviewOf();
    expect(ids(o.active)).toEqual([n1.id, n2].sort()); // the declined one is terminal
    expect(o.active[0]).toMatchObject({
      your_role: 'listing_owner',
      counterparty_handle: 'quietoak',
    });
    expect(o.pending_decisions.map((n: Json) => n.id)).toEqual([n2]);
    expect(o.stalled).toEqual([]);
    expect(o.expired_versions).toEqual([]);

    // Delivery: nothing read yet, then read, then acknowledged.
    const row = (handle: string): Json => o.delivery.find((d: Json) => d.handle === handle);
    expect(row('moonfox').undelivered).toBeGreaterThan(0);
    const events = await readAll(seller);
    o = await overviewOf();
    expect(row('moonfox')).toMatchObject({ undelivered: 0, unacknowledged: events.length });
    expect(row('moonfox').oldest_unacknowledged_at).toBe(
      new Date(Math.min(...events.map((e) => Date.parse(e.created_at)))).toISOString(),
    );
    expectStatus(await seller.post('/v1/inbox/ack', { up_to: events.at(-1).seq }), 200);
    o = await overviewOf();
    expect(row('moonfox')).toMatchObject({ unacknowledged: 0, oldest_unacknowledged_at: null });

    // Credentials: handle, kind, label, prefix, scopes, last check-in, status.
    await seller.get('/v1/home');
    o = await overviewOf();
    const cred = (c: Client): Json => o.credentials.find((x: Json) => x.prefix === c.tokenPrefix);
    expect(cred(seller)).toMatchObject({
      handle: 'moonfox',
      kind: 'agent',
      label: 'test-agent',
      scopes: ['read', 'listings:write', 'negotiate', 'decide'],
      last_checkin_at: t.clock.iso(),
      revoked_at: null,
      disabled_at: null,
    });
    expect(cred(buyer).last_checkin_at).toBeNull();
    expect(cred(root).scopes).toContain('admin');

    // Stalled and expired versions are computed when read: no maintenance job runs here.
    t.clock.advance(2 * HOUR);
    o = await overviewOf();
    expect(ids(o.stalled)).toEqual([n1.id, n2].sort());
    for (const s of o.stalled)
      expect(Date.parse(s.last_turn_at)).toBeLessThan(t.clock.now() - HOUR);
    expect(o.expired_versions).toEqual([
      { negotiation_id: n1.id, version_no: 1, expired_at: expect.any(String) },
    ]);
  });
});

describe('[US6] GET /v1/admin/negotiations/{id} (FR-037)', () => {
  it('returns the participant shape plus owner, typed decisions and the actor-attributed timeline, with no policy value', async () => {
    const SOFT = 'soft-pref-quartz-88';
    const listing = await newListing();
    await putPolicy(seller, listing.id, { min_amount: '7.31' }, SOFT);
    await putPolicy(buyer, listing.id, { max_amount: '13.37' }, 'buyer-soft-pref-opal');
    const nid: string = (
      await openNegotiation(buyer, listing.id, { terms: terms({ amount: '7.00' }) })
    ).id;
    t.clock.advance(MINUTE);
    expectStatus(await endorse(seller, nid, 1), 422, 'hard_limit_violation');
    for (let i = 1; i <= 3; i += 1) expectStatus(await message(buyer, nid, `note ${i}`), 201);
    expectStatus(await message(buyer, nid, 'note 4'), 429, 'rate_limited');
    t.clock.advance(MINUTE);
    await proposeOk(seller, nid, 1, terms({ amount: '7.40' }));
    await endorseOk(buyer, nid, 2);
    await endorseOk(seller, nid, 2);
    expectStatus(await approve(buyer, nid, 2), 201);
    const reject = { kind: 'reject', version_no: 2, reason: 'REJECT-REASON-text' };
    expectStatus(await decide(seller, nid, reject), 201);

    const res = await root.get(`/v1/admin/negotiations/${nid}`);
    expectStatus(res, 200);
    expect(AdminNegotiation.safeParse(res.data).success, res.text.slice(0, 400)).toBe(true);
    const d = res.data;
    const view = await getNegotiation(buyer, nid);
    expect(d).toMatchObject({
      id: nid,
      status: view.status,
      owner_handle: 'moonfox',
      stalled_flag: false,
    });
    expect(d.versions).toHaveLength(view.versions.length);
    expect(d.messages).toHaveLength(view.messages.length);

    // Decisions: cleared ones are kept; the reason sits inside untrusted; `via` and the reporter are set.
    const approved = d.decisions.find((x: Json) => x.kind === 'approve');
    expect(approved).toMatchObject({
      version_no: 2,
      member_handle: 'quietoak',
      via: 'agent_report',
      reported_by_credential_prefix: buyer.tokenPrefix,
    });
    expect(approved.cleared_at).not.toBeNull();
    const rejected = d.decisions.find((x: Json) => x.kind === 'reject');
    expect(rejected).toMatchObject({ member_handle: 'moonfox', via: 'agent_report' });
    expect(findOutsideUntrusted(d, 'REJECT-REASON-text')).toEqual([]);
    expect(countInsideUntrusted(d.decisions, 'REJECT-REASON-text')).toBeGreaterThan(0);

    // Timeline: every audit entry of the negotiation, in `at` order, with actors and visibility.
    const timeline: Json[] = d.timeline;
    const at = timeline.map((e) => Date.parse(e.at));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(timeline.length).toBeGreaterThanOrEqual(
      t.count('audit_entries', 'negotiation_id = ?', nid),
    );
    const refusal = timeline.find((e) => e.action === 'endorse.refused_hard_limit');
    expect(refusal).toMatchObject({
      actor_kind: 'agent',
      actor_handle: 'moonfox',
      actor_credential_prefix: seller.tokenPrefix,
      visibility: 'owner',
    });
    const limited = timeline.find((e) => e.action === 'rate_limited');
    expect(limited, `timeline: ${timeline.map((e) => e.action).join(', ')}`).toBeDefined();
    expect(limited).toMatchObject({ actor_handle: 'quietoak', visibility: 'admin' });
    for (const e of timeline) {
      for (const key of ['actor_kind', 'action', 'subject_kind', 'subject_id', 'visibility']) {
        expect(e, key).toHaveProperty(key);
      }
    }
    // No policy value or soft preference anywhere, in the detail or in the overview.
    const overview = await root.get('/v1/admin/overview');
    for (const secret of ['7.31', '13.37', SOFT, 'buyer-soft-pref-opal']) {
      expect(res.text, secret).not.toContain(secret);
      expect(overview.text, secret).not.toContain(secret);
    }
  });

  it('shows a decision made through the web as via web_direct with the session credential prefix', async () => {
    const web = webMember(t, { handle: 'webbuyer' });
    const listing = await newListing();
    const form = termsForm({
      amount: '9.50',
      currency: 'USD',
      quantity: 1,
      delivery: 'DM',
      conditions: 'USDC',
    });
    expect((await web.submit(WEB.openNegotiation(listing.id), form)).status).toBeLessThan(400);
    const nid = t.row<{ id: string }>('SELECT id FROM negotiations')?.id as string;
    await endorseOk(seller, nid, 1);
    expect((await web.submit(WEB.endorse(nid), { version_no: '1' })).status).toBeLessThan(400);
    const decision = { kind: 'approve', version_no: '1' };
    expect((await web.submit(WEB.decisions(nid), decision)).status).toBeLessThan(400);

    const d = (await root.get(`/v1/admin/negotiations/${nid}`)).data;
    expect(d.decisions).toHaveLength(1);
    expect(d.decisions[0]).toMatchObject({
      kind: 'approve',
      member_handle: 'webbuyer',
      via: 'web_direct',
      reported_by_credential_prefix: web.tokenPrefix,
    });
    expect(
      d.timeline.some((e: Json) => e.actor_kind === 'web' && e.actor_handle === 'webbuyer'),
    ).toBe(true);
  });

  it('gives an admin who takes part 403 insufficient_scope on detail and actions, and a participant view without a timeline', async () => {
    const listing = await createListing(root, { availability: null });
    const n = await openNegotiation(buyer, listing.id);
    const before = adminAuditCount();
    expectStatus(await root.get(`/v1/admin/negotiations/${n.id}`), 403, 'insufficient_scope');
    for (const action of ['pause', 'resume', 'close']) {
      expectStatus(await adminPost(n.id, action), 403, 'insufficient_scope');
    }
    expect((await getNegotiation(buyer, n.id)).status).toBe('negotiating');
    expect(adminAuditCount()).toBe(before);
    const view = await root.get(`/v1/negotiations/${n.id}`);
    expectStatus(view, 200);
    expect(view.data).not.toHaveProperty('timeline');
    // The same admin is a plain observer of a negotiation about someone else's listing.
    const other = await openNegotiation(buyer, (await newListing()).id);
    expectStatus(await root.get(`/v1/admin/negotiations/${other.id}`), 200);
  });
});

describe('[US6] pause, resume and close (FR-038, T17 to T19)', () => {
  it('pause blocks every participant operation, notifies both and audits the admin; resume restores negotiating', async () => {
    const n = await openNegotiation(buyer, (await newListing()).id);
    t.clock.advance(MINUTE);
    const paused = await adminPost(n.id, 'pause');
    expectStatus(paused, 200);
    expect(AdminNegotiation.safeParse(paused.data).success).toBe(true);
    expect(paused.data.status).toBe('paused');

    expectStatus(
      await propose(seller, n.id, 1, terms({ amount: '10.00' })),
      409,
      'negotiation_paused',
    );
    expectStatus(await endorse(seller, n.id, 1), 409, 'negotiation_paused');
    expectStatus(await message(buyer, n.id, 'hello?'), 409, 'negotiation_paused');
    expectStatus(await approve(buyer, n.id, 1), 409, 'negotiation_paused');
    expect(t.count('messages', 'negotiation_id = ?', n.id)).toBe(0);
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.paused', n.id)).toHaveLength(1);
    }
    const [entry] = auditOf('admin.pause', n.id);
    expect(entry).toMatchObject({
      actor_kind: 'admin',
      actor_member_id: root.memberId,
      prefix: root.tokenPrefix,
    });
    expect(entry.detail).not.toContain(REASON);
    expect(entry.untrusted).toContain(REASON);

    t.clock.advance(MINUTE);
    const resumed = await adminPost(n.id, 'resume');
    expectStatus(resumed, 200);
    expect(resumed.data.status).toBe('negotiating');
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.resumed', n.id)).toHaveLength(1);
    }
    expect(auditOf('admin.resume', n.id)).toHaveLength(1);
    expectStatus(await adminPost(n.id, 'resume'), 409, 'invalid_state');
    expectStatus(await propose(seller, n.id, 1, terms({ amount: '10.00' })), 201);
  });

  it('resume returns a provisional negotiation to provisional, and the deadline keeps running while paused', async () => {
    const { negotiationId: nid } = await reachProvisional(seller, buyer, (await newListing()).id);
    expectStatus(await adminPost(nid, 'pause'), 200);
    expectStatus(await approve(buyer, nid, 1), 409, 'negotiation_paused');
    expect((await adminPost(nid, 'resume')).data.status).toBe('provisional');
    expectStatus(await approve(buyer, nid, 1), 201);

    const second = await newListing({ title: 'Deadline' });
    const { negotiationId: other } = await reachProvisional(seller, buyer, second.id);
    expectStatus(await adminPost(other, 'pause'), 200);
    t.clock.advance(8 * DAY); // default deadline: 7 days
    expectStatus(await approve(buyer, other, 1), 409, 'negotiation_terminal');
    expect(await getNegotiation(buyer, other)).toMatchObject({
      status: 'expired',
      outcome_reason: 'deadline',
    });
    expectStatus(await adminPost(other, 'resume'), 409);
  });

  it('close ends the negotiation with admin_close and notifies both; terminal ones refuse pause and close', async () => {
    const n = await openNegotiation(buyer, (await newListing()).id);
    const closed = await adminPost(n.id, 'close', 'listing breaks the community rules');
    expectStatus(closed, 200);
    expect(closed.data).toMatchObject({ status: 'closed', outcome_reason: 'admin_close' });
    for (const who of [seller, buyer]) {
      expect(ofKind(await readAll(who), 'negotiation.closed', n.id)).toHaveLength(1);
    }
    expect(auditOf('admin.close', n.id)).toHaveLength(1);
    expectStatus(await adminPost(n.id, 'pause'), 409, 'negotiation_terminal');
    expectStatus(await adminPost(n.id, 'close'), 409, 'negotiation_terminal');
    expect((await getNegotiation(seller, n.id)).status).toBe('closed');
  });

  it('refuses an empty or over-long reason (422), an unknown action and an unknown negotiation', async () => {
    const nid = await pausedNegotiation();
    const before = adminAuditCount();
    expectStatus(await adminPost(nid, 'resume', ''), 422);
    expectStatus(await adminPost(nid, 'close', 'x'.repeat(501)), 422);
    expectStatus(await root.post(`/v1/admin/negotiations/${nid}/close`, {}), 422);
    expect([404, 422]).toContain((await adminPost(nid, 'archive')).status);
    expectStatus(await adminPost(NO_ID, 'pause'), 404);
    expectStatus(await root.get(`/v1/admin/negotiations/${NO_ID}`), 404);
    expect((await getNegotiation(buyer, nid)).status).toBe('paused');
    expect(adminAuditCount()).toBe(before);
    expectStatus(await adminPost(nid, 'close', 'x'.repeat(500)), 200); // 500 is allowed
  });
});

describe('[US6] POST /v1/admin/credentials/{id}/disable (FR-038)', () => {
  it('disables the credential: its next request is 403 credential_disabled, and the action is audited', async () => {
    const spare = extraCredential(t, buyer);
    expectStatus(await buyer.get('/v1/home'), 200);
    const res = await root.post(`/v1/admin/credentials/${buyer.credentialId}/disable`, {
      reason: REASON,
    });
    expectStatus(res, 200);
    expect(CredentialInfo.safeParse(res.data).success, res.text).toBe(true);
    expect(res.data).toMatchObject({ prefix: buyer.tokenPrefix, disabled_at: t.clock.iso() });

    expectStatus(await buyer.get('/v1/home'), 403, 'credential_disabled');
    expect(
      t.row(
        'SELECT disabled_by_member_id, disabled_reason FROM credentials WHERE id = ?',
        buyer.credentialId,
      ),
    ).toEqual({ disabled_by_member_id: root.memberId, disabled_reason: REASON });
    expect(adminAuditLike('%disable%')).toMatchObject([{ actor_member_id: root.memberId }]);
    const o = await overviewOf();
    expect(o.credentials.find((c: Json) => c.prefix === buyer.tokenPrefix)).toMatchObject({
      handle: 'quietoak',
      disabled_at: t.clock.iso(),
    });
    expectStatus(await spare.get('/v1/home'), 200); // only the named credential is disabled

    const missing = await root.post(`/v1/admin/credentials/${NO_ID}/disable`, { reason: REASON });
    expectStatus(missing, 404);
    const empty = await root.post(`/v1/admin/credentials/${seller.credentialId}/disable`, {
      reason: '',
    });
    expectStatus(empty, 422);
    expectStatus(await seller.get('/v1/home'), 200);
  });
});

describe('[US6] POST /v1/admin/members/{handle}/requeue (FR-038)', () => {
  it('re-appends unacknowledged events as copies; acknowledged ones are not copied; a decision settles both', async () => {
    const { negotiationId: nid } = await reachProvisional(seller, buyer, (await newListing()).id);
    const first = await readAll(buyer);
    expect(first[0].kind).not.toBe('decision.requested');
    expectStatus(await buyer.post('/v1/inbox/ack', { seqs: [first[0].seq] }), 200);
    const pending = first.length - 1;
    const maxSeq = Math.max(...first.map((e) => e.seq));

    expectStatus(
      await root.post('/v1/admin/members/ghost-handle/requeue', { reason: REASON }),
      404,
    );
    expectStatus(await root.post('/v1/admin/members/quietoak/requeue', { reason: '' }), 422);
    const res = await root.post('/v1/admin/members/quietoak/requeue', { reason: REASON });
    expectStatus(res, 200);
    expect(res.data).toEqual({ requeued: pending });
    expect(adminAuditLike('%requeue%')).toMatchObject([{ actor_member_id: root.memberId }]);

    const copies = t.rows<{ seq: number; requeue_of: string }>(
      'SELECT seq, requeue_of FROM inbox_events WHERE member_id = ? AND requeue_of IS NOT NULL',
      buyer.memberId,
    );
    expect(copies).toHaveLength(pending);
    expect(copies.every((c) => c.seq > maxSeq)).toBe(true);
    expect(copies.map((c) => c.requeue_of).sort()).toEqual(
      first
        .slice(1)
        .map((e) => e.id)
        .sort(),
    );
    expect((await home(buyer)).unread_events).toBe(2 * pending);
    expect(
      t.count('inbox_events', 'requeue_of IS NOT NULL AND member_id <> ?', buyer.memberId),
    ).toBe(0);

    // Acknowledging the copy leaves the original unacknowledged.
    const requested = ofKind(await readAll(buyer), 'decision.requested', nid).sort(
      (a, b) => a.seq - b.seq,
    );
    expect(requested).toHaveLength(2);
    const [original, copy] = requested;
    expect(copy.requeue_of).toBe(original.id);
    expectStatus(await buyer.post('/v1/inbox/ack', { seqs: [copy.seq] }), 200);
    const state = (id: string): Json =>
      t.row('SELECT received_at, decided_at FROM inbox_events WHERE id = ?', id);
    expect(state(copy.id).received_at).not.toBeNull();
    expect(state(original.id).received_at).toBeNull();
    expect((await home(buyer)).unread_events).toBe(2 * pending - 1);

    // The member's approval sets decided_at on the original and on its copy.
    expect([state(original.id).decided_at, state(copy.id).decided_at]).toEqual([null, null]);
    expectStatus(await approve(buyer, nid, 1), 201);
    expect(state(original.id).decided_at).not.toBeNull();
    expect(state(copy.id).decided_at).not.toBeNull();
  });
});

describe('[US6] GET /v1/admin/members/{handle}/identity (FR-004)', () => {
  it('returns the IdentityRecord of an invited and of a Portal member, audits each lookup, 404 for an unknown handle', async () => {
    await signedIn(t, { handle: 'portalfolk', sub: 'user:13' });
    const before = auditOf('admin.identity_lookup').length;

    const invited = await root.get('/v1/admin/members/moonfox/identity');
    expectStatus(invited, 200);
    expect(IdentityRecord.safeParse(invited.data).success).toBe(true);
    expect(invited.data).toMatchObject({
      handle: 'moonfox',
      admission_source: 'invite',
      discord_handle: seller.identity.discordHandle,
      email: seller.identity.email,
    });
    for (const key of ['portal_subject', 'portal_user_id', 'portal_display_name']) {
      expect(invited.data[key] ?? null).toBeNull();
    }
    expect(auditOf('admin.identity_lookup')).toHaveLength(before + 1);

    const portal = await root.get('/v1/admin/members/portalfolk/identity');
    expectStatus(portal, 200);
    expect(portal.data).toMatchObject({ handle: 'portalfolk', admission_source: 'portal' });
    expect(portal.data.portal_subject).toBe('user:13');
    expect(portal.data.discord_handle ?? null).toBeNull();
    const lookups = auditOf('admin.identity_lookup');
    expect(lookups).toHaveLength(before + 2);
    expect(lookups.at(-1)).toMatchObject({
      actor_kind: 'admin',
      actor_member_id: root.memberId,
      prefix: root.tokenPrefix,
    });
    expectStatus(await root.get('/v1/admin/members/nobody-here/identity'), 404);
  });
});

describe('[US6] non-admins are refused every admin operation', () => {
  it('answers 403 to a member agent and to a member web session used as bearer (401 without a token), changing nothing', async () => {
    const nid = await pausedNegotiation();
    const web = webMember(t, { handle: 'plainweb' });
    const calls: Array<[string, string, Json?]> = [
      ['GET', '/v1/admin/overview'],
      ['GET', `/v1/admin/negotiations/${nid}`],
      ['POST', `/v1/admin/negotiations/${nid}/resume`, { reason: REASON }],
      ['POST', `/v1/admin/negotiations/${nid}/close`, { reason: REASON }],
      ['POST', `/v1/admin/negotiations/${nid}/pause`, { reason: REASON }],
      ['POST', `/v1/admin/credentials/${seller.credentialId}/disable`, { reason: REASON }],
      ['POST', '/v1/admin/members/moonfox/requeue', { reason: REASON }],
      ['GET', '/v1/admin/members/moonfox/identity'],
      ['GET', '/v1/admin/invites'],
      ['POST', '/v1/admin/invites', { discord_handle: 'moonfox#1' }],
    ];
    const before = adminAuditCount();
    const invites = t.count('invites');
    for (const [method, path, body] of calls) {
      const key = body ? { body, idempotencyKey: newIdempotencyKey() } : {};
      expectStatus(await (method === 'GET' ? buyer.get(path) : buyer.post(path, body)), 403);
      expect(
        (await t.request(method, path, { token: web.token, ...key })).status,
        `web ${path}`,
      ).toBe(403);
      expect((await t.request(method, path, key)).status, `anonymous ${path}`).toBe(401);
    }
    expect((await getNegotiation(buyer, nid)).status).toBe('paused');
    expect(t.count('credentials', 'disabled_at IS NOT NULL')).toBe(0);
    expect(t.count('invites')).toBe(invites);
    expect(adminAuditCount()).toBe(before);
  });
});

describe('[US6] admin web pages at /admin (F9)', () => {
  let boss: WebBrowser;
  let plain: WebBrowser;
  let nid: string;
  const confirmed = (over: Record<string, string> = {}): Record<string, string> => ({
    reason: REASON,
    confirm: 'yes',
    ...over,
  });
  const submitted = async (
    browser: WebBrowser,
    path: string,
    f: Record<string, string>,
  ): Promise<void> => {
    const res = await browser.submit(path, f);
    expect(res.status, `${path} answered ${res.status}`).toBeLessThan(400);
  };

  beforeEach(async () => {
    boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    plain = await signedIn(t, { handle: 'plainjoe', sub: 'user:13' });
    nid = (await openNegotiation(buyer, (await newListing()).id)).id;
  });

  it('serves every GET page to an admin and answers 404 to a member and to a guest', async () => {
    const pages = [
      '/admin',
      `/admin/negotiations/${nid}`,
      '/admin/members?handle=moonfox',
      '/admin/invites',
    ];
    for (const page of pages) {
      expectStatus(await boss.get(page), 200);
      expectStatus(await plain.get(page), 404);
      expectStatus(await new WebBrowser(t).get(page), 404);
    }
    const overview = (await boss.get('/admin')).text;
    expect(overview).toContain('quietoak');
    expect(overview).toContain('moonfox');
    const detail = (await boss.get(`/admin/negotiations/${nid}`)).text;
    expect(detail).toContain('quietoak');
    expect(detail).toContain(buyer.tokenPrefix);
    // A member cannot act through the pages either.
    const refused = await plain.submit(`/admin/negotiations/${nid}/pause`, confirmed());
    expect([403, 404]).toContain(refused.status);
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
  });

  it('sends an admin who takes part in the negotiation to the participant page', async () => {
    const listing = await newListing({ title: 'Boss buys' });
    const form = termsForm({
      amount: '9.50',
      currency: 'USD',
      quantity: 1,
      delivery: 'DM',
      conditions: 'USDC',
    });
    await submitted(boss, WEB.openNegotiation(listing.id), form);
    const own = t.row<{ id: string }>(
      'SELECT n.id FROM negotiations n JOIN members m ON m.id = n.counterparty_member_id WHERE m.handle = ?',
      'webboss',
    )?.id as string;
    const res = await boss.get(`/admin/negotiations/${own}`, { follow: false });
    expect([302, 303]).toContain(res.status);
    expect(res.headers.get('location')).toContain(`/app/negotiations/${own}`);
  });

  it('pauses, resumes and closes only with confirmation, auditing the admin as actor', async () => {
    await boss.submit(`/admin/negotiations/${nid}/pause`, { reason: REASON }); // no confirm=yes
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');

    await submitted(boss, `/admin/negotiations/${nid}/pause`, confirmed());
    expect((await getNegotiation(buyer, nid)).status).toBe('paused');
    const bossId = t.row<{ id: string }>("SELECT id FROM members WHERE handle = 'webboss'")?.id;
    expect(auditOf('admin.pause', nid)).toMatchObject([
      { actor_kind: 'admin', actor_member_id: bossId },
    ]);
    expect(ofKind(await readAll(seller), 'negotiation.paused', nid)).toHaveLength(1);

    await submitted(boss, `/admin/negotiations/${nid}/resume`, confirmed());
    expect((await getNegotiation(buyer, nid)).status).toBe('negotiating');
    await submitted(boss, `/admin/negotiations/${nid}/close`, confirmed({ reason: 'rules' }));
    expect(await getNegotiation(buyer, nid)).toMatchObject({
      status: 'closed',
      outcome_reason: 'admin_close',
    });
    expect(auditOf('admin.close', nid)).toHaveLength(1);
  });

  it('disables a credential, shows the requeue count before confirming and promotes a member, auditing each', async () => {
    await submitted(boss, `/admin/credentials/${buyer.credentialId}/disable`, confirmed());
    expectStatus(await buyer.get('/v1/home'), 403, 'credential_disabled');
    expect(adminAuditLike('%disable%')).toHaveLength(1);

    const unacked = t.count(
      'inbox_events',
      'member_id = ? AND received_at IS NULL',
      seller.memberId,
    );
    expect(unacked).toBeGreaterThan(0);
    const preview = await boss.submit('/admin/members/moonfox/requeue', { reason: REASON });
    expect(preview.text).toContain(String(unacked));
    expect(t.count('inbox_events', 'requeue_of IS NOT NULL')).toBe(0);
    await submitted(boss, '/admin/members/moonfox/requeue', confirmed());
    expect(
      t.count('inbox_events', 'member_id = ? AND requeue_of IS NOT NULL', seller.memberId),
    ).toBe(unacked);
    expect(adminAuditLike('%requeue%')).toHaveLength(1);

    await boss.submit('/admin/members/quietoak/promote', {}); // no confirm=yes
    expect(t.row('SELECT role FROM members WHERE handle = ?', 'quietoak')).toEqual({
      role: 'member',
    });
    await submitted(boss, '/admin/members/quietoak/promote', { confirm: 'yes' });
    expect(t.row('SELECT role FROM members WHERE handle = ?', 'quietoak')).toEqual({
      role: 'admin',
    });
    expect(adminAuditLike('%promot%').length + adminAuditLike('%role%').length).toBeGreaterThan(0);
  });

  it('audits the identity lookup page, shows a new invite code once and audits its revocation', async () => {
    const before = auditOf('admin.identity_lookup').length;
    const lookup = await boss.get('/admin/members?handle=moonfox');
    expect(lookup.text).toContain(seller.identity.email);
    expect(auditOf('admin.identity_lookup')).toHaveLength(before + 1);

    const created = await boss.submit('/admin/invites', {
      discord_handle: 'newcomer#4242',
      expires_in_days: '3',
      max_credentials: '2',
    });
    expect(created.status).toBeLessThan(400);
    const invite = t.row<{
      id: string;
      code_prefix: string;
      code_hash: string;
      max_credentials: number;
    }>("SELECT * FROM invites WHERE discord_handle = 'newcomer#4242'") as Json;
    expect(invite.max_credentials).toBe(2);
    const code = new RegExp(`${invite.code_prefix}[A-Za-z0-9_-]+`).exec(
      created.text,
    )?.[0] as string;
    expect(code, 'the full code is on the creation page').toBeDefined();
    expect(t.hasher.sha256Hex(code)).toBe(invite.code_hash);
    expect((await boss.get('/admin/invites')).text).not.toContain(code);

    await submitted(boss, `/admin/invites/${invite.id}/revoke`, { confirm: 'yes' });
    expect(t.row('SELECT revoked_at FROM invites WHERE id = ?', invite.id)).toEqual({
      revoked_at: t.clock.now(),
    });
    expect(auditOf('admin.invite_revoked')).toMatchObject([
      { actor_kind: 'admin', subject_id: invite.id },
    ]);
  });
});
