import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, MINUTE } from '../support/clock.js';
import { launchToken, signLaunchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';
import { issueInvite, join } from '../support/identity.js';
import { admin } from '../support/actors.js';

/**
 * US2 scenario 5, FR-002a, research R5, web-flows F1 (T066): the Portal signed launch admits a
 * member, refuses every malformed or replayed token, never logs or stores the token, and prefills
 * (editably, with a warning) the handle chooser from the Portal `handle` claim.
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const cb = (token: string): string =>
  `${WEB_IDENTITY.portalCallback}?token=${encodeURIComponent(token)}`;

/** Every member row, to prove a refused launch created nothing. */
const memberCount = (app: TestApp): number => app.count('members');

describe('[US2] Portal signed launch', () => {
  it('admits a valid token: 303 to the handle chooser with a path-scoped HttpOnly Secure Lax cookie', async () => {
    t = await createTestApp({ config: { SECURE_COOKIES: 'true' } });
    const b = new WebBrowser(t);
    const token = await launchToken(t, {
      name: 'Pat Portal',
      handle: 'PatPortal',
      profileID: 'p-9',
    });
    const res = await b.get(cb(token), { follow: false });

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/app/handle');
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('mm_session='));
    expect(setCookie, 'no mm_session cookie').toBeDefined();
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).toMatch(/Max-Age=43200/);

    const member = t.row<Record<string, string | null>>('SELECT * FROM members');
    expect(member).toMatchObject({
      status: 'pending_handle',
      admission_source: 'portal',
      role: 'member',
      portal_subject: 'user:13',
      portal_issuer: t.config.portal!.issuer,
      portal_display_name: 'Pat Portal',
      portal_handle: 'PatPortal',
      portal_profile_id: 'p-9',
      handle: null,
    });
    // The session credential: a hashed `mms_` token, 12 h, the four member scopes.
    const credential = t.row<{ kind: string; scopes: string; expires_at: number }>(
      'SELECT kind, scopes, expires_at FROM credentials',
    );
    expect(credential?.kind).toBe('web_session');
    expect(JSON.parse(credential?.scopes ?? '[]')).toEqual([
      'read',
      'listings:write',
      'negotiate',
      'decide',
    ]);
    expect((credential?.expires_at ?? 0) - t.clock.now()).toBe(12 * 60 * MINUTE);
    expect(t.row('SELECT * FROM audit_entries WHERE action = ?', 'member.signed_in')).toBeDefined();
  });

  it('drops Secure only when SECURE_COOKIES=false and carries the BASE_PATH in Path and redirects', async () => {
    t = await createTestApp({
      config: { SECURE_COOKIES: 'false', BASE_PATH: '/agent-matchmaker' },
    });
    const b = new WebBrowser(t);
    const res = await b.get(cb(await launchToken(t)), { follow: false });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/agent-matchmaker/app/handle');
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('mm_session=')) ?? '';
    expect(setCookie).not.toMatch(/Secure/i);
    expect(setCookie).toMatch(/Path=\/agent-matchmaker(;|$)/);
    expect(setCookie).toMatch(/HttpOnly/i);

    // The page works behind the prefix, and a failed launch redirects to the prefixed guest page.
    const page = await b.get(WEB_IDENTITY.handle);
    expect(page.status).toBe(200);
    expect(page.text).toContain('/agent-matchmaker/app/handle');
    const bad = await new WebBrowser(t).get(cb('not-a-token'), { follow: false });
    expect(bad.status).toBe(303);
    expect(bad.headers.get('location')).toBe('/agent-matchmaker/?launch=failed');
  });

  it('refuses a reused jti, and creates no second session', async () => {
    t = await createTestApp();
    const token = await launchToken(t);
    const first = await new WebBrowser(t).get(cb(token), { follow: false });
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe('/app/handle');

    const again = await new WebBrowser(t).get(cb(token), { follow: false });
    expect(again.status).toBe(303);
    expect(again.headers.get('location')).toBe('/?launch=failed');
    expect(again.headers.getSetCookie()).toEqual([]);
    expect(memberCount(t)).toBe(1);
    expect(t.count('credentials')).toBe(1);
    expect(t.count('launch_jtis')).toBe(1);
  });

  it('refuses each malformed token with 303 to ?launch=failed and creates no member', async () => {
    t = await createTestApp();
    const app = t;
    const now = Math.floor(app.clock.now() / 1000);
    const cases: Array<[string, () => Promise<string>]> = [
      ['expired beyond the 120 s tolerance', () => launchToken(app, { now: now - 300 })],
      [
        'wrong secret',
        () => launchToken(app, { secret: 'another-secret-another-secret-0123456789' }),
      ],
      ['wrong aud', () => launchToken(app, { claims: { aud: 'some-other-module' } })],
      ['wrong iss', () => launchToken(app, { issuer: 'https://evil.example.org' })],
      [
        'typ other than portal_module_launch',
        () => launchToken(app, { claims: { typ: 'access' } }),
      ],
      ['mismatched moduleSlug', () => launchToken(app, { claims: { moduleSlug: 'other-slug' } })],
      ['sub not user:<digits>', () => launchToken(app, { sub: 'admin' })],
      ['sub user: with letters', () => launchToken(app, { sub: 'user:13a' })],
      ['exp - iat > 600', () => launchToken(app, { ttlSeconds: 601 })],
      ['missing jti', () => launchToken(app, { claims: { jti: undefined } })],
      ['missing sub', () => launchToken(app, { claims: { sub: undefined } })],
      ['algorithm none', () => launchToken(app, { algorithm: 'none' })],
      ['algorithm HS512', () => launchToken(app, { algorithm: 'HS512' })],
      ['not a JWT', () => Promise.resolve('garbage')],
    ];
    for (const [label, make] of cases) {
      const res = await new WebBrowser(app).get(cb(await make()), { follow: false });
      expect(res.status, label).toBe(303);
      expect(res.headers.get('location'), label).toBe('/?launch=failed');
      expect(res.headers.getSetCookie(), label).toEqual([]);
    }
    expect(memberCount(app)).toBe(0);
    expect(app.count('launch_jtis')).toBe(0);

    // A missing token too.
    const none = await new WebBrowser(app).get(WEB_IDENTITY.portalCallback, { follow: false });
    expect(none.headers.get('location')).toBe('/?launch=failed');

    // Positive control: the 120 s tolerance itself is honoured (expired 100 s ago is fine).
    const ok = await new WebBrowser(app).get(cb(await launchToken(app, { now: now - 220 })), {
      follow: false,
    });
    expect(ok.headers.get('location')).toBe('/app/handle');
  });

  it('shows the guest page with a launch-again link after a failed launch', async () => {
    t = await createTestApp();
    const res = await new WebBrowser(t).get(cb('garbage'));
    expect(res.status).toBe(200);
    expect(res.path).toBe('/?launch=failed');
    expect(res.text).toContain('https://portal.raidguild.org/modules');
    expect(res.text).toContain('data-launch-failed');
    expect(res.text.toLowerCase()).toContain('open from portal');
  });

  it('maps a returning Portal user to the same member and lands on the app', async () => {
    t = await createTestApp();
    const b = new WebBrowser(t);
    await b.get(cb(await launchToken(t)));
    const chose = await b.submit(WEB_IDENTITY.handle, { handle: 'moonfox' });
    expect(chose.path).toBe('/app');
    expect(chose.text).toContain('@moonfox');

    const returning = new WebBrowser(t);
    const res = await returning.get(cb(await launchToken(t)), { follow: false });
    expect(res.headers.get('location')).toBe('/app');
    expect(memberCount(t)).toBe(1);
    expect(t.count('credentials', "kind = 'web_session'")).toBe(2);
    const page = await returning.get(WEB_IDENTITY.app);
    expect(page.text).toContain('@moonfox');
  });

  it('prefills the handle chooser from the handle claim, editable, with the linkability warning', async () => {
    t = await createTestApp();
    const b = new WebBrowser(t);
    const res = await b.get(cb(await launchToken(t, { handle: 'pat-portal' })));
    expect(res.path).toBe('/app/handle');
    expect(res.text).toMatch(/name="handle"[^>]*value="pat-portal"/);
    expect(res.text).not.toMatch(/name="handle"[^>]*readonly/i);
    expect(res.text).not.toMatch(/name="handle"[^>]*disabled/i);
    expect(res.text).toContain('data-linkability-warning');
    expect(res.text).toMatch(/link this account to your Portal profile/i);
    expect(res.text).toMatch(/recommend choosing a different handle/i);

    // Editable: a different handle is accepted and the member becomes active.
    const chose = await b.submit(WEB_IDENTITY.handle, { handle: 'quiet-oak' });
    expect(chose.path).toBe('/app');
    expect(t.row('SELECT status, handle, portal_handle FROM members')).toMatchObject({
      status: 'active',
      handle: 'quiet-oak',
      portal_handle: 'pat-portal',
    });
  });

  it('shows an empty, warning-free field when the token carries no handle claim', async () => {
    t = await createTestApp();
    const b = new WebBrowser(t);
    const res = await b.get(cb(await launchToken(t)));
    expect(res.text).toMatch(/name="handle"[^>]*value=""/);
    expect(res.text).not.toContain('data-linkability-warning');
  });

  it('refuses a malformed, reserved or taken handle inline and keeps the member pending', async () => {
    t = await createTestApp();
    const other = new WebBrowser(t);
    await other.get(cb(await launchToken(t, { sub: 'user:1' })));
    await other.submit(WEB_IDENTITY.handle, { handle: 'moonfox' });

    const b = new WebBrowser(t);
    await b.get(cb(await launchToken(t, { sub: 'user:2' })));
    for (const bad of ['ab', 'UPPER', 'two words', 'admin', 'system', 'matchmaker']) {
      const res = await b.submit(WEB_IDENTITY.handle, { handle: bad });
      expect(res.status, bad).toBe(422);
      expect(res.text, bad).toContain('data-error-code="validation_failed"');
    }
    const taken = await b.submit(WEB_IDENTITY.handle, { handle: 'moonfox' });
    expect(taken.status).toBe(409);
    expect(taken.text).toContain('data-error-code="handle_taken"');
    expect(t.row("SELECT status FROM members WHERE portal_subject = 'user:2'")?.status).toBe(
      'pending_handle',
    );

    // Once set, a handle is immutable in v0.1.
    expect((await b.submit(WEB_IDENTITY.handle, { handle: 'brightfin' })).path).toBe('/app');
    const again = await b.submit(WEB_IDENTITY.handle, { handle: 'otherone' });
    expect(again.status).toBe(409);
    expect(again.text).toContain('data-error-code="invalid_state"');
    expect(t.row("SELECT handle FROM members WHERE portal_subject = 'user:2'")?.handle).toBe(
      'brightfin',
    );
  });

  it('never logs the raw token and never stores it in any table', async () => {
    t = await createTestApp({ captureLogs: true });
    const token = await launchToken(t);
    await new WebBrowser(t).get(cb(token));
    await new WebBrowser(t).get(cb(token)); // the refused replay is logged too
    await new WebBrowser(t).get(cb(`${token}x`));

    expect(t.logs.length).toBeGreaterThan(0);
    for (const line of t.logs) expect(line).not.toContain(token);
    expect(t.logs.some((l) => l.includes('portal launch refused'))).toBe(true);

    const signature = token.split('.')[2] as string;
    const tables = t.rows<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    for (const { name } of tables) {
      const dump = JSON.stringify(t.rows(`SELECT * FROM "${name}"`));
      expect(dump, name).not.toContain(token);
      expect(dump, name).not.toContain(signature);
    }
  });

  describe('a launch in a browser that already holds a session (review S2)', () => {
    async function inviteMember() {
      const app = await createTestApp();
      t = app;
      const root = admin(app, { handle: 'overseer' });
      const invite = await issueInvite(root, { discord_handle: 'moon#1', max_credentials: 2 });
      const { browser, res } = await join(app, {
        code: invite.code,
        handle: 'moonfox',
        email: 'moon@example.test',
      });
      expect(res.path).toBe('/app');
      return { app, browser, sessionBefore: browser.sessionToken as string };
    }
    const moonfox = (app: TestApp) => app.row('SELECT * FROM members WHERE handle = ?', 'moonfox');

    it('the GET attaches nothing and consumes nothing: it asks the member to confirm', async () => {
      const { app, browser, sessionBefore } = await inviteMember();
      const before = memberCount(app);
      const token = await launchToken(app, { sub: 'user:42', handle: 'moon-portal' });

      const page = await browser.get(cb(token), { follow: false });
      expect(page.status).toBe(200);
      expect(page.text).toContain('data-portal-confirm="attach"');
      expect(page.text).toContain('Link this Portal account?');
      expect(page.headers.getSetCookie()).toEqual([]);
      expect(browser.sessionToken).toBe(sessionBefore);
      expect(memberCount(app)).toBe(before);
      expect(moonfox(app)).toMatchObject({ portal_subject: null, admission_source: 'invite' });
      expect(app.count('launch_jtis')).toBe(0);
      expect(app.count('audit_entries', "action = 'member.portal_attached'")).toBe(0);

      // Opening it again, or a prefetch, still changes nothing.
      expect((await browser.get(cb(token), { follow: false })).status).toBe(200);
      expect(app.count('launch_jtis')).toBe(0);
    });

    it('the confirmed POST attaches the Portal identity to the invite member and audits it', async () => {
      const { app, browser } = await inviteMember();
      const before = memberCount(app);
      const token = await launchToken(app, { sub: 'user:42', handle: 'moon-portal' });
      await browser.get(cb(token), { follow: false });

      const confirmed = await browser.submit(
        WEB_IDENTITY.portalConfirm,
        { token, mode: 'attach' },
        { follow: false },
      );
      expect(confirmed.headers.get('hx-redirect')).toBe('/app'); // already has a handle
      expect(memberCount(app)).toBe(before);
      expect(moonfox(app)).toMatchObject({
        admission_source: 'invite',
        portal_subject: 'user:42',
        portal_handle: 'moon-portal',
        discord_handle: 'moon#1',
        status: 'active',
      });
      expect(app.count('launch_jtis')).toBe(1);
      expect(
        app.row("SELECT * FROM audit_entries WHERE action = 'member.portal_attached'"),
      ).toMatchObject({ visibility: 'admin' });

      // The token is single use: confirming again is refused and nothing changes.
      const again = await browser.submit(
        WEB_IDENTITY.portalConfirm,
        { token, mode: 'attach' },
        { follow: false },
      );
      expect(again.headers.get('location')).toBe('/?launch=failed');

      // From now on a fresh Portal launch of user:42 signs in as moonfox.
      const other = new WebBrowser(app);
      const relaunch = await other.get(cb(await launchToken(app, { sub: 'user:42' })), {
        follow: false,
      });
      expect(relaunch.headers.get('location')).toBe('/app');
      expect(memberCount(app)).toBe(before);
    });

    it('a cross-site POST (no Origin or CSRF) is refused with 403 and attaches nothing', async () => {
      const { app, browser } = await inviteMember();
      const token = await launchToken(app, { sub: 'user:42' });
      for (const o of [{ origin: null }, { csrf: null }, { origin: 'https://evil.example' }]) {
        const res = await browser.submit(WEB_IDENTITY.portalConfirm, { token, mode: 'attach' }, o);
        expect(res.status, JSON.stringify(o)).toBe(403);
      }
      expect(moonfox(app)).toMatchObject({ portal_subject: null });
      expect(app.count('launch_jtis')).toBe(0);
      // Without a session the confirm route only redirects to the guest page.
      const guest = await new WebBrowser(app).submit(
        WEB_IDENTITY.portalConfirm,
        { token, mode: 'attach' },
        { follow: false },
      );
      expect(guest.headers.get('location')).toBe('/');
      expect(app.count('launch_jtis')).toBe(0);
    });

    it('the member can decline: keeping the session leaves both accounts as they were', async () => {
      const { app, browser, sessionBefore } = await inviteMember();
      await browser.get(cb(await launchToken(app, { sub: 'user:42' })), { follow: false });
      const home = await browser.get(WEB_IDENTITY.app);
      expect(home.status).toBe(200);
      expect(browser.sessionToken).toBe(sessionBefore);
      expect(moonfox(app)).toMatchObject({ portal_subject: null });
    });

    it("a launch of another member's Portal account asks to switch, and the switch ends the current session", async () => {
      const { app, browser, sessionBefore } = await inviteMember();
      // user:7 is an existing Portal member.
      const portalMember = new WebBrowser(app);
      await portalMember.get(cb(await launchToken(app, { sub: 'user:7' })));
      await portalMember.submit(WEB_IDENTITY.handle, { handle: 'quietoak' });

      const token = await launchToken(app, { sub: 'user:7' });
      const page = await browser.get(cb(token), { follow: false });
      expect(page.status).toBe(200);
      expect(page.text).toContain('data-portal-confirm="switch"');
      expect(browser.sessionToken).toBe(sessionBefore);

      const switched = await browser.submit(
        WEB_IDENTITY.portalConfirm,
        { token, mode: 'switch' },
        { follow: false },
      );
      expect(switched.headers.get('hx-redirect')).toBe('/app');
      expect(browser.sessionToken).not.toBe(sessionBefore);
      expect((await browser.get(WEB_IDENTITY.app)).text).toContain('@quietoak');
      // moonfox gained no Portal link; quietoak is still the only user:7.
      expect(moonfox(app)).toMatchObject({ portal_subject: null });
      expect(app.count('members', "portal_subject = 'user:7'")).toBe(1);
    });

    it("relaunching the member's own Portal account needs no confirmation", async () => {
      t = await createTestApp();
      const b = new WebBrowser(t);
      await b.get(cb(await launchToken(t, { sub: 'user:5' })));
      await b.submit(WEB_IDENTITY.handle, { handle: 'brightfin' });
      const first = b.sessionToken;
      const res = await b.get(cb(await launchToken(t, { sub: 'user:5' })), { follow: false });
      expect(res.headers.get('location')).toBe('/app');
      expect(b.sessionToken).not.toBe(first);
      expect(memberCount(t)).toBe(1);
    });
  });

  it('serves the guest landing to a request without cookies and shows no listings', async () => {
    t = await createTestApp();
    const res = await new WebBrowser(t).get('/');
    expect(res.status).toBe(200);
    expect(res.text.toLowerCase()).toContain('open from portal');
    expect(res.text).not.toContain('Browse');
    // Signed-in pages without a cookie redirect to the guest page.
    const app = await new WebBrowser(t).get(WEB_IDENTITY.app);
    expect(app.path).toBe('/');
    expect(app.text.toLowerCase()).toContain('open from portal');
    // The JSON API stays closed without a credential.
    expect((await t.request('GET', '/v1/me')).status).toBe(401);
  });

  it('keeps launch tokens valid for the clock: a token signed a day ago is refused', async () => {
    t = await createTestApp();
    const old = await launchToken(t);
    t.clock.advance(DAY);
    const res = await new WebBrowser(t).get(cb(old), { follow: false });
    expect(res.headers.get('location')).toBe('/?launch=failed');
    // and a token signed with the module's own helper defaults still verifies today
    const token = await signLaunchToken({
      secret: t.config.portal!.launchSecret,
      issuer: t.config.portal!.issuer,
      moduleSlug: t.config.portal!.moduleSlug,
      now: Math.floor(t.clock.now() / 1000),
    });
    const fresh = await new WebBrowser(t).get(cb(token), { follow: false });
    expect(fresh.headers.get('location')).toBe('/app/handle');
  });
});
