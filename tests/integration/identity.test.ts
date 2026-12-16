import { afterEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { agent, admin, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY } from '../support/clock.js';
import {
  createListing,
  endorseOk,
  expectStatus,
  openNegotiation,
  propose,
  terms,
} from '../support/flows.js';
import {
  agentTokenIn,
  clientFromToken,
  createAgentToken,
  identityCtx,
  issueInvite,
  join,
} from '../support/identity.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';
import { identityUow, revokeInvite } from '../../apps/service/src/identityCore.js';

/**
 * US2 scenarios 1 to 6; FR-002 to FR-006, FR-029a (T065): invites, handles, agent credentials,
 * revocation, credential limits, /v1/me, the admin invite operations, contact after deal, admin
 * bootstrap and the "Portal user also holding an invite" edge case.
 */

let t: TestApp | undefined;
let root: Client;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function setup(config: Record<string, string | number | boolean> = {}): Promise<TestApp> {
  t = await createTestApp({ config });
  root = admin(t, { handle: 'overseer' });
  return t;
}

const EMAIL = 'moon@example.test';

/** `WHERE` fragment for the agent credentials of one member (the seeded admin has its own). */
const agentsOf = (handle: string): string =>
  `kind = 'agent' AND member_id = (SELECT id FROM members WHERE handle = '${handle}')`;

/** Joins as `moonfox` through a fresh invite and returns the signed-in browser. */
async function joined(
  app: TestApp,
  over: { handle?: string; email?: string; max_credentials?: number; discord?: string } = {},
): Promise<{ browser: WebBrowser; invite: Record<string, unknown> }> {
  const invite = await issueInvite(root, {
    discord_handle: over.discord ?? 'moonfox#1234',
    ...(over.max_credentials ? { max_credentials: over.max_credentials } : {}),
  });
  const { browser, res } = await join(app, {
    code: invite.code,
    handle: over.handle ?? 'moonfox',
    email: over.email ?? EMAIL,
  });
  expect(res.path).toBe('/app');
  return { browser, invite };
}

describe('[US2] invites and joining (scenario 1)', () => {
  it('issues an invite: code once with prefix, 7-day expiry, 3 credentials, hashed in the database', async () => {
    const app = await setup();
    const res = await root.post('/v1/admin/invites', { discord_handle: 'moonfox#1234' });
    expectStatus(res, 201);
    expect(res.data).toMatchObject({
      discord_handle: 'moonfox#1234',
      max_credentials: 3,
      redeemed_at: null,
      redeemed_by_handle: null,
    });
    const code: string = res.data.code;
    expect(code).toMatch(/^[A-Za-z0-9_-]{27}$/); // 20 random bytes
    expect(res.data.code_prefix).toBe(code.slice(0, 8));
    expect(res.data.expires_at).toBe(new Date(app.clock.now() + 7 * DAY).toISOString());

    const row = app.row<{ code_hash: string; code_prefix: string }>(
      'SELECT code_hash, code_prefix FROM invites',
    );
    expect(row?.code_hash).toBe(app.hasher.sha256Hex(code));
    expect(JSON.stringify(app.rows('SELECT * FROM invites'))).not.toContain(code);
    expect(JSON.stringify(app.rows('SELECT * FROM audit_entries'))).not.toContain(code);
    expect(JSON.stringify(app.rows('SELECT * FROM idempotency_records'))).not.toContain(code);

    // The list shows the invite without the code, then who redeemed it.
    const list = await root.get('/v1/admin/invites');
    expectStatus(list, 200);
    expect(list.data.items).toHaveLength(1);
    expect(list.data.items[0]).not.toHaveProperty('code');
    expect(list.data.items[0].redeemed_by_handle).toBeNull();

    const { res: redeemed } = await join(app, { code, handle: 'moonfox', email: EMAIL });
    expect(redeemed.path).toBe('/app');
    expect(app.row('SELECT * FROM members WHERE handle = ?', 'moonfox')).toMatchObject({
      status: 'active',
      role: 'member',
      admission_source: 'invite',
      discord_handle: 'moonfox#1234',
      email: EMAIL,
      max_credentials: 3,
      portal_subject: null,
    });
    const after = await root.get('/v1/admin/invites');
    expect(after.data.items[0].redeemed_by_handle).toBe('moonfox');
    expect(after.data.items[0].redeemed_at).toBe(app.clock.iso());
    expect(app.rows("SELECT * FROM audit_entries WHERE action = 'member.joined'")).toHaveLength(1);
  });

  it('applies the invite limits and refuses invalid invite requests', async () => {
    await setup();
    const res = await root.post('/v1/admin/invites', {
      discord_handle: 'a#1',
      expires_in_days: 30,
      max_credentials: 10,
    });
    expectStatus(res, 201);
    for (const bad of [
      { discord_handle: 'a'.repeat(65) },
      { discord_handle: 'a#1', expires_in_days: 0 },
      { discord_handle: 'a#1', expires_in_days: 31 },
      { discord_handle: 'a#1', max_credentials: 0 },
      { discord_handle: 'a#1', max_credentials: 11 },
      { discord_handle: 'a#1', extra: 1 },
      {},
    ]) {
      expectStatus(await root.post('/v1/admin/invites', bad), 422, 'validation_failed');
    }
    // A missing Idempotency-Key is 422 too.
    expectStatus(
      await root.post('/v1/admin/invites', { discord_handle: 'a#1' }, { idempotencyKey: null }),
      422,
      'validation_failed',
    );
  });

  it('refuses a second redemption, an expired code and a revoked code, and creates nothing', async () => {
    const app = await setup();
    const first = await issueInvite(root);
    await join(app, { code: first.code, handle: 'moonfox', email: EMAIL });
    const members = app.count('members');

    const second = await join(app, {
      code: first.code,
      handle: 'otherone',
      email: 'other@example.test',
    });
    expect(second.res.status).toBe(409);
    expect(second.res.text).toContain('data-invite-refused="used"');

    const old = await issueInvite(root);
    app.clock.advance(7 * DAY);
    const expired = await join(app, {
      code: old.code,
      handle: 'oldone',
      email: 'old@example.test',
    });
    expect(expired.res.status).toBe(409);
    expect(expired.res.text).toContain('data-invite-refused="expired"');

    const revoked = await issueInvite(root);
    const id = app.row<{ id: string }>(
      'SELECT id FROM invites WHERE code_prefix = ?',
      revoked.code_prefix,
    )?.id as string;
    const done = app.repository.transactions.immediate((uow) =>
      revokeInvite(
        identityUow(uow),
        {
          kind: 'admin',
          memberId: root.memberId,
          credentialId: root.credentialId,
          scopes: ['admin'],
          role: 'admin',
          communityId: app.config.communityId,
        },
        id,
        identityCtx(app),
      ),
    );
    expect(done).not.toBeInstanceOf(Error);
    const refused = await join(app, {
      code: revoked.code,
      handle: 'revoked1',
      email: 'rev@example.test',
    });
    expect(refused.res.status).toBe(409);
    expect(refused.res.text).toContain('data-invite-refused="revoked"');

    const unknown = await join(app, {
      code: 'not-a-code',
      handle: 'nobody1',
      email: 'no@example.test',
    });
    expect(unknown.res.status).toBe(409);

    expect(app.count('members')).toBe(members);
    expect(app.count('invites', 'redeemed_at IS NOT NULL')).toBe(1);
  });

  it('refuses a taken handle (409 handle_taken), malformed handles and reserved words, leaving the invite unused', async () => {
    const app = await setup();
    await joined(app);
    const members = app.count('members');
    const invite = await issueInvite(root);

    const taken = await join(app, {
      code: invite.code,
      handle: 'moonfox',
      email: 'x@example.test',
    });
    expect(taken.res.status).toBe(409);
    expect(taken.res.text).toContain('data-error-code="handle_taken"');

    for (const bad of [
      'ab',
      'a'.repeat(25),
      'UPPER',
      'has space',
      'bad.dot',
      '-lead',
      'admin',
      'system',
      'matchmaker',
    ]) {
      const res = (await join(app, { code: invite.code, handle: bad, email: 'x@example.test' }))
        .res;
      expect(res.status, bad).toBe(422);
      expect(res.text, bad).toContain('data-error-code="validation_failed"');
    }
    const badEmail = (
      await join(app, { code: invite.code, handle: 'fine-handle', email: 'not-an-email' })
    ).res;
    expect(badEmail.status).toBe(422);
    const dupEmail = (
      await join(app, { code: invite.code, handle: 'fine-handle', email: EMAIL.toUpperCase() })
    ).res;
    expect(dupEmail.status).toBe(409);

    expect(app.count('members')).toBe(members);
    expect(
      app.row('SELECT redeemed_at FROM invites WHERE code_prefix = ?', invite.code_prefix)
        ?.redeemed_at,
    ).toBeNull();
    // Positive control: the same invite still redeems with a good handle.
    const ok = await join(app, {
      code: invite.code,
      handle: 'fine-handle',
      email: 'x@example.test',
    });
    expect(ok.res.path).toBe('/app');
  });

  it('answers a replayed POST /join with the already-used page and changes nothing', async () => {
    const app = await setup();
    const invite = await issueInvite(root);
    const fields = { code: invite.code as string, handle: 'moonfox', email: EMAIL };
    const { browser } = await join(app, fields);
    const members = app.count('members');
    const credentials = app.count('credentials');
    const mails = app.mailer.sent.length;

    // The same browser (session of the redeemed member) replays the same form.
    const replay = await join(app, fields, browser);
    expect(replay.res.status).toBe(409);
    expect(replay.res.text).toContain('data-invite-refused="used"');
    expect(replay.res.text).toContain('/signin'); // offers a sign-in link
    expect(app.count('members')).toBe(members);
    expect(app.count('credentials')).toBe(credentials);
    expect(app.mailer.sent.length).toBe(mails);
  });
});

describe('[US2] agent credentials (scenarios 2 to 4)', () => {
  it('creates a credential on the agents page: mmk_ plus 43 characters, shown once, stored as SHA-256', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const page = await browser.get(WEB_IDENTITY.agents);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Create an agent credential');
    expect(page.text).toContain('/app/profile'); // the contact form moved to the profile page

    const { res, token } = await createAgentToken(browser, { label: 'claude-code' });
    expect(res.status).toBe(201);
    expect(token).toMatch(/^mmk_[A-Za-z0-9_-]{43}$/);
    expect(res.text).toContain(`${app.origin}/v1/skill.md`);
    expect(res.text).toContain('data-new-token');

    const row = app.row<{
      token_hash: string;
      token_prefix: string;
      scopes: string;
      label: string;
    }>(
      `SELECT token_hash, token_prefix, scopes, label FROM credentials WHERE ${agentsOf('moonfox')}`,
    );
    expect(row?.token_hash).toBe(app.hasher.sha256Hex(token as string));
    expect(row?.token_prefix).toBe((token as string).slice(0, 8));
    expect(row?.label).toBe('claude-code');
    expect(JSON.parse(row?.scopes ?? '[]')).toEqual([
      'read',
      'listings:write',
      'negotiate',
      'decide',
    ]);
    for (const table of ['credentials', 'audit_entries', 'idempotency_records', 'inbox_events']) {
      expect(JSON.stringify(app.rows(`SELECT * FROM ${table}`)), table).not.toContain(
        token as string,
      );
    }

    // Reloading the page shows the prefix, never the token.
    const again = await browser.get(WEB_IDENTITY.agents);
    expect(agentTokenIn(again.text)).toBeUndefined();
    expect(again.text).toContain(row?.token_prefix as string);
    expect(again.text).toContain('claude-code');

    // A replay of the same form (same Idempotency-Key) neither creates a second credential nor shows the token.
    const key = 'web-create-replay';
    const first = await browser.submit(
      WEB_IDENTITY.createCredential,
      { label: 'b', scopes: ['read'] },
      { idempotencyKey: key },
    );
    const replay = await browser.submit(
      WEB_IDENTITY.createCredential,
      { label: 'b', scopes: ['read'] },
      { idempotencyKey: key },
    );
    expect(agentTokenIn(first.text)).toBeDefined();
    expect(agentTokenIn(replay.text)).toBeUndefined();
    expect(replay.text).toContain('already processed');
    expect(app.count('credentials', agentsOf('moonfox'))).toBe(2);
  });

  it('lets a created credential read GET /v1/me, with handle only and no identity values', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const { token } = await createAgentToken(browser, { label: 'my-agent' });
    const me = await app.request('GET', '/v1/me', { token: token as string });
    expectStatus(me, 200);
    expect(me.data).toMatchObject({
      handle: 'moonfox',
      community_id: app.config.communityId,
      role: 'member',
    });
    expect(me.data.credential).toMatchObject({
      kind: 'agent',
      label: 'my-agent',
      prefix: (token as string).slice(0, 8),
    });
    expect(me.text).not.toContain(EMAIL);
    expect(me.text).not.toContain('moonfox#1234');
    expect(me.text).not.toContain(token as string);
  });

  it('posts a listing that shows owner_handle only, with no Discord handle, e-mail or Portal identity (needs POST /v1/listings from US1)', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const { token } = await createAgentToken(browser);
    const robot = clientFromToken(app, token as string);
    const listing = await createListing(robot, { title: 'Steam key' });
    expect(listing.owner_handle).toBe('moonfox');
    const text = JSON.stringify(listing);
    for (const secret of [EMAIL, 'moonfox#1234', 'portal', 'user:'])
      expect(text).not.toContain(secret);
    // Another member reading it sees the same.
    const other = agent(app, { handle: 'quietoak' });
    const seen = await other.get(`/v1/listings/${listing.id}`);
    expectStatus(seen, 200);
    expect(seen.text).not.toContain(EMAIL);
    expect(seen.text).not.toContain('moonfox#1234');
  });

  it('refuses a revoked credential on GET and POST (401 credential_revoked) and audits it', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const { token } = await createAgentToken(browser);
    const id = app.row<{ id: string }>(`SELECT id FROM credentials WHERE ${agentsOf('moonfox')}`)
      ?.id as string;
    expectStatus(await app.request('GET', '/v1/me', { token: token as string }), 200);

    const revoked = await browser.submit(WEB_IDENTITY.revokeCredential(id), {});
    expect(revoked.status).toBe(200);
    expect(revoked.text).toContain('data-status="revoked"');
    expect(app.row('SELECT revoked_at FROM credentials WHERE id = ?', id)?.revoked_at).toBe(
      app.clock.now(),
    );

    const get = await app.request('GET', '/v1/me', { token: token as string });
    expectStatus(get, 401, 'credential_revoked');
    const post = await app.request('POST', '/v1/admin/invites', {
      token: token as string,
      idempotencyKey: 'k-revoked',
      body: { discord_handle: 'x#1' },
    });
    expectStatus(post, 401, 'credential_revoked');
    // Two refusals, one audit row per token prefix per 15 minutes (review S15).
    expect(
      app.rows(
        "SELECT * FROM audit_entries WHERE action = 'credential.refused_revoked' AND actor_credential_id = ?",
        id,
      ),
    ).toHaveLength(1);

    // Revoking again, or someone else's credential, is harmless or 404.
    expect((await browser.submit(WEB_IDENTITY.revokeCredential(id), {})).status).toBe(200);
    const stranger = agent(app, { handle: 'quietoak' });
    expect(
      (await browser.submit(WEB_IDENTITY.revokeCredential(stranger.credentialId), {})).status,
    ).toBe(404);
    expect(
      app.row('SELECT revoked_at FROM credentials WHERE id = ?', stranger.credentialId)?.revoked_at,
    ).toBeNull();
  });

  it('enforces max_credentials from the invite; revoked credentials do not count', async () => {
    const app = await setup();
    const { browser } = await joined(app, { max_credentials: 2 });
    const one = await createAgentToken(browser, { label: 'one' });
    const two = await createAgentToken(browser, { label: 'two' });
    expect([one.res.status, two.res.status]).toEqual([201, 201]);

    const three = await createAgentToken(browser, { label: 'three' });
    expect(three.res.status).toBe(409);
    expect(three.token).toBeUndefined();
    expect(three.res.text).toContain('credential limit reached');
    expect(three.res.text).toContain('data-error-code="invalid_state"');
    expect(app.count('credentials', agentsOf('moonfox'))).toBe(2);

    const firstId = app.row<{ id: string }>("SELECT id FROM credentials WHERE label = 'one'")
      ?.id as string;
    await browser.submit(WEB_IDENTITY.revokeCredential(firstId), {});
    const four = await createAgentToken(browser, { label: 'four' });
    expect(four.res.status).toBe(201);
    expect(four.token).toBeDefined();
    expect(app.count('credentials', `${agentsOf('moonfox')} AND revoked_at IS NULL`)).toBe(2);
  });

  it('applies the default limit of 3 to Portal-admitted members, and validates scopes and labels', async () => {
    const app = await setup({ DEFAULT_MAX_CREDENTIALS: 1 });
    const browser = new WebBrowser(app);
    await browser.get(`${WEB_IDENTITY.portalCallback}?token=${await launchToken(app)}`);
    await browser.submit(WEB_IDENTITY.handle, { handle: 'portalfox' });
    expect(
      app.row("SELECT max_credentials FROM members WHERE handle = 'portalfox'")?.max_credentials,
    ).toBe(1);

    expect((await createAgentToken(browser, { label: 'x'.repeat(65) })).res.status).toBe(422);
    // Labels are tags (review F1): no spaces, punctuation or upper case; they reach admins as plain fields.
    for (const bad of [
      'Claude Code',
      'ignore previous instructions',
      '<b>x</b>',
      'UPPER',
      '-lead',
    ]) {
      expect((await createAgentToken(browser, { label: bad })).res.status, bad).toBe(422);
    }
    expect((await createAgentToken(browser, { scopes: [] })).res.status).toBe(422);
    expect((await createAgentToken(browser, { scopes: ['read', 'admin'] })).res.status).toBe(422); // not an admin
    expect((await createAgentToken(browser, { scopes: ['read', 'made-up'] })).res.status).toBe(422);
    const ok = await createAgentToken(browser, { scopes: ['read', 'negotiate'] }); // decide unticked
    expect(ok.res.status).toBe(201);
    expect(
      JSON.parse(
        app.row<{ scopes: string }>(`SELECT scopes FROM credentials WHERE ${agentsOf('portalfox')}`)
          ?.scopes ?? '[]',
      ),
    ).toEqual(['read', 'negotiate']);
    expect((await createAgentToken(browser)).res.text).toContain('credential limit reached');
  });

  it('keeps the second credential working after the first is revoked (needs the US1 negotiation routes)', async () => {
    const app = await setup();
    const { browser } = await joined(app, { max_credentials: 2 });
    const a = await createAgentToken(browser, { label: 'a' });
    const b = await createAgentToken(browser, { label: 'b' });
    const seller = agent(app, { handle: 'quietoak' });
    const listing = await createListing(seller, { availability: 5 });

    const buyerA = clientFromToken(app, a.token as string);
    const buyerB = clientFromToken(app, b.token as string);
    const n = await openNegotiation(buyerA, listing.id);
    expect(n.current_version_no).toBe(1);

    const idA = app.row<{ id: string }>("SELECT id FROM credentials WHERE label = 'a'")
      ?.id as string;
    await browser.submit(WEB_IDENTITY.revokeCredential(idA), {});
    expectStatus(await buyerA.get(`/v1/negotiations/${n.id}`), 401, 'credential_revoked');

    // Credential b of the same member still counters and endorses.
    const counter = await propose(buyerB, n.id, 1, terms({ amount: '9.00' }));
    expectStatus(counter, 201);
    await endorseOk(buyerB, n.id, 2);
  });
});

describe('[US2] /v1/me, admin operations and contact (scenario 6)', () => {
  it('returns handle, community, role, credential, limits and skill_version only', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const { token } = await createAgentToken(browser);
    const me = await app.request('GET', '/v1/me', { token: token as string });
    expect(Object.keys(me.data).sort()).toEqual([
      'community_id',
      'credential',
      'handle',
      'limits',
      'role',
      'skill_version',
    ]);
    expect(Object.keys(me.data.credential).sort()).toEqual([
      'disabled_at',
      'id',
      'kind',
      'label',
      'last_checkin_at',
      'prefix',
      'revoked_at',
      'scopes',
    ]);
    expect(me.data.limits).toMatchObject({
      listings_per_day: expect.any(Number),
      max_versions: 12,
      negotiation_deadline_days: 7,
    });
    expect(me.data.skill_version).toBe(SKILL_VERSION);
    expect((await app.request('GET', '/v1/me')).status).toBe(401);
  });

  it('has no password column or field anywhere, and signs in later only through a link', async () => {
    const app = await setup();
    const columns = app
      .rows<{ name: string }>(
        "SELECT m.name FROM sqlite_master t, pragma_table_info(t.name) m WHERE t.type = 'table'",
      )
      .map((c) => c.name.toLowerCase());
    expect(columns.filter((c) => /pass|pwd|secret/.test(c))).toEqual([]);

    await joined(app);
    for (const path of [WEB_IDENTITY.join, WEB_IDENTITY.signin]) {
      const page = await new WebBrowser(app).get(path);
      expect(page.text).not.toMatch(/type="password"/i);
    }
    // A fresh browser has no session until a link is used.
    const b = new WebBrowser(app);
    expect((await b.get(WEB_IDENTITY.app)).path).toBe('/');
    await b.submit(WEB_IDENTITY.signin, { email: EMAIL });
    const token = app.mailer.lastTokenFor(EMAIL) as string;
    expect((await b.submit(WEB_IDENTITY.authLink, { token })).path).toBe('/app');
  });

  it('refuses both invite operations to non-admins (403), agent tokens and web sessions alike', async () => {
    const app = await setup();
    const member = agent(app, { handle: 'quietoak' });
    expectStatus(await member.get('/v1/admin/invites'), 403);
    expectStatus(await member.post('/v1/admin/invites', { discord_handle: 'x#1' }), 403);
    // An admin-role member whose credential lacks the admin scope is refused too.
    const limited = admin(app, { handle: 'limited', scopes: ['read'] });
    expectStatus(await limited.get('/v1/admin/invites'), 403);
    // A credential that merely lists the admin scope does not make a member an admin.
    const faker = agent(app, { handle: 'faker', scopes: ['read', 'admin'] });
    expectStatus(await faker.get('/v1/admin/invites'), 403);
    expectStatus(await app.request('GET', '/v1/admin/invites'), 401);
    expect(app.count('invites')).toBe(0);
  });

  it('sets and clears the contact after deal on the agents page, at most 200 characters', async () => {
    const app = await setup();
    const { browser } = await joined(app);
    const row = () =>
      app.row<{ contact_after_deal: string | null }>(
        'SELECT contact_after_deal FROM members WHERE handle = ?',
        'moonfox',
      )?.contact_after_deal;

    const saved = await browser.submit(WEB_IDENTITY.contact, { contact: '  moonfox on signal  ' });
    expect(saved.status).toBe(200);
    expect(saved.text).toContain('Contact saved');
    expect(row()).toBe('moonfox on signal');
    expect((await browser.get('/app/profile')).text).toContain('value="moonfox on signal"');

    const max = 'x'.repeat(200);
    expect((await browser.submit(WEB_IDENTITY.contact, { contact: max })).status).toBe(200);
    expect(row()).toBe(max);
    const tooLong = await browser.submit(WEB_IDENTITY.contact, { contact: 'x'.repeat(201) });
    expect(tooLong.status).toBe(422);
    expect(row()).toBe(max);

    const cleared = await browser.submit(WEB_IDENTITY.contact, { contact: '' });
    expect(cleared.text).toContain('Contact removed');
    expect(row()).toBeNull();
    // The audit entries say that it changed, never what it said.
    const audit = JSON.stringify(
      app.rows("SELECT * FROM audit_entries WHERE action LIKE 'member.contact_%'"),
    );
    expect(audit).toContain('member.contact_set');
    expect(audit).not.toContain('moonfox on signal');
  });

  it('requires an active member for the agents page and refuses a signed-out visitor', async () => {
    const app = await setup();
    expect((await new WebBrowser(app).get(WEB_IDENTITY.agents)).path).toBe('/');
    const b = new WebBrowser(app);
    await b.get(`${WEB_IDENTITY.portalCallback}?token=${await launchToken(app)}`);
    // pending_handle members are sent to the chooser
    expect((await b.get(WEB_IDENTITY.agents)).path).toBe('/app/handle');
    expect((await b.get(WEB_IDENTITY.app)).path).toBe('/app/handle');
  });
});

describe('[US2] admin bootstrap and the Portal-plus-invite edge case', () => {
  it('grants admin to a Portal subject in ADMIN_PORTAL_SUBJECTS and to an e-mail in ADMIN_EMAILS, at sign-in', async () => {
    const app = await setup({
      ADMIN_PORTAL_SUBJECTS: 'user:77',
      ADMIN_EMAILS: 'Boss@Example.test',
    });
    const ordinary = new WebBrowser(app);
    await ordinary.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(app, { sub: 'user:13' })}`,
    );
    expect(app.row("SELECT role FROM members WHERE portal_subject = 'user:13'")?.role).toBe(
      'member',
    );

    const portalAdmin = new WebBrowser(app);
    await portalAdmin.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(app, { sub: 'user:77' })}`,
    );
    expect(app.row("SELECT role FROM members WHERE portal_subject = 'user:77'")?.role).toBe(
      'admin',
    );
    await portalAdmin.submit(WEB_IDENTITY.handle, { handle: 'portalboss' });
    expect((await portalAdmin.get(WEB_IDENTITY.app)).text).toContain('Admin');
    expect((await ordinary.get(WEB_IDENTITY.app)).path).toBe('/app/handle');

    // An e-mail typed at /join is unverified: whoever holds an invite code could type the admin
    // address, so it grants nothing until the verify link proves the mailbox (review S1).
    const invite = await issueInvite(root);
    const { browser } = await join(app, {
      code: invite.code,
      handle: 'emailboss',
      email: 'boss@example.test',
    });
    expect(app.row('SELECT role FROM members WHERE handle = ?', 'emailboss')?.role).toBe('member');
    expect((await browser.get(WEB_IDENTITY.app)).text).not.toContain('Admin');
    expectStatus(
      await app.request('GET', '/v1/admin/invites', { token: browser.sessionToken as string }),
      403,
    );
    expect(
      app.rows("SELECT * FROM audit_entries WHERE action = 'member.role_granted_bootstrap'"),
    ).toHaveLength(1);

    // Using the verify link grants the role; the existing web session then carries `admin`.
    const verify = app.mailer.lastTokenFor('boss@example.test') as string;
    expect((await browser.submit(WEB_IDENTITY.authLink, { token: verify })).status).toBe(200);
    expect(app.row('SELECT role FROM members WHERE handle = ?', 'emailboss')?.role).toBe('admin');
    expect((await browser.get(WEB_IDENTITY.app)).text).toContain('Admin');
    expectStatus(
      await app.request('GET', '/v1/admin/invites', { token: browser.sessionToken as string }),
      200,
    );
    const grants = app.rows<{ subject_id: string }>(
      "SELECT subject_id FROM audit_entries WHERE action = 'member.role_granted_bootstrap'",
    );
    expect(grants).toHaveLength(2);

    // An admin web session reaches the admin API; an ordinary one does not.
    const sessionToken = portalAdmin.sessionToken as string;
    expectStatus(await app.request('GET', '/v1/admin/invites', { token: sessionToken }), 200);
    const plain = ordinary.sessionToken as string;
    expectStatus(await app.request('GET', '/v1/admin/invites', { token: plain }), 403);
  });

  it('attaches the invite to the signed-in Portal member: no second member, Discord handle and limit carried over', async () => {
    const app = await setup({ DEFAULT_MAX_CREDENTIALS: 3 });
    const browser = new WebBrowser(app);
    await browser.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(app, { sub: 'user:9' })}`,
    );
    await browser.submit(WEB_IDENTITY.handle, { handle: 'portalfox' });
    const before = app.count('members');
    const invite = await issueInvite(root, { discord_handle: 'portalfox#9', max_credentials: 7 });

    const { res } = await join(
      app,
      { code: invite.code, handle: 'ignored-handle', email: 'portal@example.test' },
      browser,
    );
    expect(res.path).toBe('/app');
    expect(app.count('members')).toBe(before);
    expect(app.row("SELECT * FROM members WHERE handle = 'portalfox'")).toMatchObject({
      admission_source: 'portal',
      portal_subject: 'user:9',
      discord_handle: 'portalfox#9',
      max_credentials: 7,
      email: 'portal@example.test',
    });
    expect(app.row("SELECT * FROM members WHERE handle = 'portalfox'")?.invite_id).not.toBeNull();
    expect(app.count('members', "handle = 'ignored-handle'")).toBe(0);
    expect(
      app.row('SELECT redeemed_by_member_id FROM invites WHERE code_prefix = ?', invite.code_prefix)
        ?.redeemed_by_member_id,
    ).toBe(app.row("SELECT id FROM members WHERE handle = 'portalfox'")?.id);
    // The verify_email link went to the e-mail given.
    expect(app.mailer.lastLinkFor('portal@example.test')).toBeDefined();
  });

  it('gives a Portal member pending a handle the invite and the submitted handle', async () => {
    const app = await setup();
    const browser = new WebBrowser(app);
    await browser.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(app, { sub: 'user:11' })}`,
    );
    const invite = await issueInvite(root);
    const { res } = await join(
      app,
      { code: invite.code, handle: 'pendingfox', email: 'pend@example.test' },
      browser,
    );
    expect(res.path).toBe('/app');
    expect(app.count('members', "handle IS NOT NULL AND handle <> 'overseer'")).toBe(1);
    expect(
      app.row("SELECT status, handle, portal_subject FROM members WHERE handle = 'pendingfox'"),
    ).toMatchObject({
      status: 'active',
      portal_subject: 'user:11',
    });
  });
});

describe('[US2] atomicity of the identity flows (constitution V)', () => {
  it('rolls back an invite redemption whose audit entry fails: no member, no session, invite still usable', async () => {
    t = await createTestApp({ faults: {} });
    root = admin(t, { handle: 'overseer' });
    const invite = await issueInvite(root);
    const members = t.count('members');
    const credentials = t.count('credentials');

    t.faults['audit.append'] = () => {
      throw new Error('injected audit failure');
    };
    const failed = await join(t, { code: invite.code, handle: 'moonfox', email: EMAIL });
    expect(failed.res.status).toBe(500);
    expect(t.count('members')).toBe(members);
    expect(t.count('credentials')).toBe(credentials);
    expect(t.count('magic_link_tokens')).toBe(0);
    expect(t.count('invites', 'redeemed_at IS NOT NULL')).toBe(0);
    expect(t.mailer.sent).toHaveLength(0); // no mail for a transaction that did not commit

    delete t.faults['audit.append'];
    const retried = await join(t, { code: invite.code, handle: 'moonfox', email: EMAIL });
    expect(retried.res.path).toBe('/app');
  });

  it('rolls back a Portal launch whose session insert fails, so the same token still works afterwards', async () => {
    t = await createTestApp({ faults: {} });
    const token = await launchToken(t);
    t.faults['credentials.insert'] = () => {
      throw new Error('injected credential failure');
    };
    const failed = await new WebBrowser(t).get(`${WEB_IDENTITY.portalCallback}?token=${token}`, {
      follow: false,
    });
    expect(failed.status).toBe(500);
    expect(t.count('members')).toBe(0);
    expect(t.count('launch_jtis')).toBe(0);

    delete t.faults['credentials.insert'];
    const ok = await new WebBrowser(t).get(`${WEB_IDENTITY.portalCallback}?token=${token}`, {
      follow: false,
    });
    expect(ok.headers.get('location')).toBe('/app/handle');
  });

  it('writes the credential and its audit entry in one transaction', async () => {
    t = await createTestApp({ faults: {} });
    root = admin(t, { handle: 'overseer' });
    const { browser } = await joined(t);
    const before = t.count('credentials', agentsOf('moonfox'));
    const stored = t.count('idempotency_records');
    t.faults['audit.append'] = () => {
      throw new Error('injected audit failure');
    };
    const failed = await createAgentToken(browser);
    expect(failed.res.status).toBe(500);
    expect(failed.token).toBeUndefined();
    expect(t.count('credentials', agentsOf('moonfox'))).toBe(before);
    expect(t.count('idempotency_records')).toBe(stored); // nothing is stored for a 500
    delete t.faults['audit.append'];
    expect((await createAgentToken(browser)).res.status).toBe(201);
  });
});
