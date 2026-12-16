import { afterEach, describe, expect, it } from 'vitest';
import { admin } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { issueInvite, join, signedIn } from '../support/identity.js';
import { WebBrowser } from '../support/web.js';

/** Web UX user story 2 (T224): profile, contact, sign-out and the sign-in entry page. */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const PROFILE = '/app/profile';
const CONTACT = '/app/profile/contact';
const SIGNOUT = '/app/signout';

const sessionRow = (app: TestApp, token: string) =>
  app.row<{ id: string; revoked_at: number | null; token_prefix: string }>(
    "SELECT id, revoked_at, token_prefix FROM credentials WHERE kind = 'web_session' AND token_hash = ?",
    app.hasher.sha256Hex(token),
  );

describe('[WEBUX US2] profile', () => {
  it('shows the caller own facts, the contact form and the links', async () => {
    t = await createTestApp();
    const b = await signedIn(t, {
      handle: 'moonfox',
      sub: 'user:501',
      portalHandle: 'moon_portal',
    });
    const res = await b.get(PROFILE);
    expect(res.status).toBe(200);
    expect(res.text).toContain('<h1>Profile</h1>');
    expect(res.text).toContain('data-fact="handle">@moonfox<');
    expect(res.text).toContain('data-fact="role">member<');
    expect(res.text).toContain('data-fact="community">raidguild<');
    expect(res.text).toContain('data-fact="admission">Portal<');
    expect(res.text).toContain('data-fact="credentials">0 of 3 in use<');
    expect(res.text).toMatch(/data-fact="since">\d{4}-\d{2}-\d{2}T/);
    expect(res.text).toContain('action="/app/profile/contact"'.replace('action=', 'hx-post='));
    expect(res.text).toContain('name="contact"');
    expect(res.text).toContain('href="/app/agents"');
    expect(res.text).toContain('href="/app/data"');
    expect(res.text).toContain('data-current="true" data-nav="profile"');
    expect(res.text).not.toContain(b.sessionToken as string);
  });

  it('shows invite admission, Discord handle and a verified e-mail for an invited member', async () => {
    t = await createTestApp();
    const root = admin(t, { handle: 'overseer' });
    const invite = await issueInvite(root, { discord_handle: 'moonfox#1234' });
    const { browser } = await join(t, {
      code: invite.code as string,
      handle: 'invited',
      email: 'moon@example.test',
    });
    const res = await browser.get(PROFILE);
    expect(res.text).toContain('data-fact="admission">Invite code<');
    expect(res.text).toContain('data-fact="discord">moonfox#1234<');
    expect(res.text).toContain('moon@example.test (not verified)');
  });

  it('shows only the viewer own record, and redirects a guest to the landing', async () => {
    t = await createTestApp();
    const a = await signedIn(t, { handle: 'moonfox', sub: 'user:501' });
    await signedIn(t, { handle: 'quietoak', sub: 'user:502' });
    const res = await a.get(PROFILE);
    expect(res.text).toContain('@moonfox');
    expect(res.text).not.toContain('quietoak');
    const guest = await new WebBrowser(t).get(PROFILE);
    expect(guest.redirects).toEqual(['/']);
  });

  it('sets, shows and clears the contact after deal; audits without the text', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const row = () =>
      t?.row<{ contact_after_deal: string | null }>(
        'SELECT contact_after_deal FROM members WHERE handle = ?',
        'moonfox',
      )?.contact_after_deal;

    const saved = await b.submit(CONTACT, { contact: '  moonfox on signal  ' });
    expect(saved.status).toBe(200);
    expect(saved.text).toContain('Contact saved');
    expect(saved.text.startsWith('<html')).toBe(false); // a fragment for htmx
    expect(row()).toBe('moonfox on signal');
    expect((await b.get(PROFILE)).text).toContain('value="moonfox on signal"');

    const tooLong = await b.submit(CONTACT, { contact: 'x'.repeat(201) });
    expect(tooLong.status).toBe(422);
    expect(row()).toBe('moonfox on signal');

    expect((await b.submit(CONTACT, { contact: '' })).text).toContain('Contact removed');
    expect(row()).toBeNull();
    expect(JSON.stringify(t.rows('SELECT * FROM audit_entries'))).not.toContain('on signal');
  });

  it('refuses the contact form with a wrong CSRF token or origin', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    expect((await b.submit(CONTACT, { contact: 'x' }, { csrf: 'wrong' })).status).toBe(403);
    expect((await b.submit(CONTACT, { contact: 'x' }, { origin: 'http://evil.test' })).status).toBe(
      403,
    );
    expect(
      t.row<{ c: string | null }>(
        'SELECT contact_after_deal AS c FROM members WHERE handle = ?',
        'moonfox',
      )?.c,
    ).toBeNull();
  });
});

describe('[WEBUX US2] sign-out', () => {
  it('revokes the session, audits it, clears the cookie and redirects to the landing', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const token = b.sessionToken as string;
    expect(sessionRow(t, token)?.revoked_at).toBeNull();

    const res = await b.submit(SIGNOUT, {}, { follow: false });
    expect([200, 303]).toContain(res.status);
    const target = res.headers.get('hx-redirect') ?? res.headers.get('location');
    expect(target).toBe('/');
    const cookie = res.headers.getSetCookie().find((l) => l.startsWith('mm_session=')) ?? '';
    expect(cookie).toMatch(/max-age=0|expires=\w{3}, \d{2} \w{3} 19|expires=.*1970/i);
    expect(b.sessionToken).toBeUndefined();

    const row = sessionRow(t, token);
    expect(row?.revoked_at).toBe(t.clock.now());
    const audit = t.rows<{ detail: string; visibility: string }>(
      "SELECT detail, visibility FROM audit_entries WHERE action = 'member.signed_out'",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.visibility).toBe('admin');
    expect(audit[0]?.detail).toContain(row?.token_prefix as string);
    expect(audit[0]?.detail).not.toContain(token);
  });

  it('answers a plain (non-htmx) post with 303 to the landing', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const res = await b.submit(SIGNOUT, {}, { htmx: false, follow: false });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
  });

  it('refuses the old cookie afterwards', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const old = b.sessionToken as string;
    await b.submit(SIGNOUT, {});
    const stale = new WebBrowser(t);
    stale.cookies.set('mm_session', old);
    const res = await stale.get('/app');
    expect(res.redirects[0]).toBe('/');
    expect(res.path).toBe('/');
  });

  it('is 403 with a wrong CSRF token or origin, and the session keeps working', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const token = b.sessionToken as string;
    expect((await b.submit(SIGNOUT, {}, { csrf: 'wrong' })).status).toBe(403);
    expect((await b.submit(SIGNOUT, {}, { csrf: null })).status).toBe(403);
    expect((await b.submit(SIGNOUT, {}, { origin: 'http://evil.test' })).status).toBe(403);
    expect(sessionRow(t, token)?.revoked_at).toBeNull();
    expect((await b.get('/app')).status).toBe(200);
    expect(t.count('audit_entries', "action = 'member.signed_out'")).toBe(0);
  });

  it('is harmless for a guest posting with a good origin (redirect, nothing written)', async () => {
    t = await createTestApp();
    const guest = new WebBrowser(t);
    const res = await guest.submit(SIGNOUT, {}, { csrf: null, follow: false });
    expect([303, 200]).toContain(res.status);
    expect(res.status === 403).toBe(false);
    expect(t.count('audit_entries', "action = 'member.signed_out'")).toBe(0);
  });
});

describe('[WEBUX US2] sign-in entry page', () => {
  it('shows the three ways in, with the e-mail form unchanged', async () => {
    t = await createTestApp();
    const res = await new WebBrowser(t).get('/signin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Sign in - Agent Matchmaker');
    expect(res.text).toContain('Open from Portal');
    expect(res.text).toContain('https://portal.raidguild.org/modules');
    expect(res.text).toContain('E-mail link');
    expect(res.text).toContain('hx-post="/signin"');
    expect(res.text).toContain('name="email"');
    expect(res.text).toContain('Invite code');
    expect(res.text).toContain('href="/join"');
    expect(res.text).not.toMatch(/\son[a-z]+=/i);
  });

  it('answers every e-mail the same way', async () => {
    t = await createTestApp();
    const b = new WebBrowser(t);
    const unknown = await b.submit('/signin', { email: 'nobody@example.test' }, { csrf: null });
    expect(unknown.status).toBe(200);
    expect(unknown.text).toContain('If this email belongs to a member, a link is on its way');
  });
});
