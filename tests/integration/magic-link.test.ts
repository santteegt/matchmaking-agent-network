import { afterEach, describe, expect, it } from 'vitest';
import { admin, agent } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import { issueInvite, join } from '../support/identity.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';

/**
 * FR-002b, research R6, web-flows F2 step 4 and F3 (T067): invite redemption sends a verify_email
 * link; links are 256-bit, stored as SHA-256, valid 15 minutes and once; GET shows "Continue" and
 * never consumes; sign-in requests do not reveal whether an e-mail is known.
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const EMAIL = 'Moon.Fox@Example.test';

/** A path relative to BASE_PATH for an absolute link from a mail. */
function linkPath(app: TestApp, link: string): string {
  const url = new URL(link);
  return `${url.pathname.slice(app.basePath.length)}${url.search}`;
}

async function member(app: TestApp, over: { handle?: string; email?: string } = {}) {
  const root = admin(app, { handle: 'overseer' });
  const invite = await issueInvite(root);
  const handle = over.handle ?? 'moonfox';
  const email = over.email ?? EMAIL;
  const joined = await join(app, { code: invite.code, handle, email });
  expect(joined.res.path).toBe('/app');
  return { ...joined, root, handle, email };
}

const stateOf = (app: TestApp, token: string) =>
  app.row<{ used_at: number | null; purpose: string; expires_at: number }>(
    'SELECT used_at, purpose, expires_at FROM magic_link_tokens WHERE token_hash = ?',
    app.hasher.sha256Hex(token),
  );

describe('[US2] verify_email link after invite redemption', () => {
  it('sends one verify_email mail; GET shows "Continue as @handle" without consuming; POST confirms', async () => {
    t = await createTestApp();
    const { email } = await member(t);

    expect(t.mailer.sent).toHaveLength(1);
    const mail = t.mailer.sent[0];
    expect(mail?.to).toBe(email);
    expect(mail?.subject).toMatch(/confirm/i);
    const token = t.mailer.lastTokenFor(email) as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
    expect(t.mailer.lastLinkFor(email)).toBe(`${t.origin}/auth/link?token=${token}`);
    expect(stateOf(t, token)).toMatchObject({ used_at: null, purpose: 'verify_email' });

    // A mail scanner fetching the link (GET, twice) changes nothing.
    const scanner = new WebBrowser(t);
    const path = linkPath(t, t.mailer.lastLinkFor(email) as string);
    for (let i = 0; i < 2; i += 1) {
      const page = await scanner.get(path);
      expect(page.status).toBe(200);
      expect(page.text).toContain('Continue as @moonfox');
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      expect(page.headers.get('cache-control')).toBe('no-store');
    }
    expect(stateOf(t, token)?.used_at).toBeNull();
    expect(
      t.row('SELECT email_verified_at FROM members WHERE handle = ?', 'moonfox')?.email_verified_at,
    ).toBeNull();

    // The POST consumes it and sets email_verified_at; no session starts from a verify link.
    const done = await scanner.submit(WEB_IDENTITY.authLink, { token });
    expect(done.status).toBe(200);
    expect(done.text).toContain('data-email-verified');
    expect(done.headers.getSetCookie().find((c) => c.startsWith('mm_session='))).toBeUndefined();
    expect(scanner.sessionToken).toBeUndefined();
    expect(stateOf(t, token)?.used_at).toBe(t.clock.now());
    expect(
      t.row('SELECT email_verified_at FROM members WHERE handle = ?', 'moonfox')?.email_verified_at,
    ).toBe(t.clock.now());

    // Reuse: "Request a new link", nothing changes.
    t.clock.advance(MINUTE);
    const reuse = await scanner.submit(WEB_IDENTITY.authLink, { token });
    expect(reuse.status).toBe(410);
    expect(reuse.text).toContain('Request a new link');
    expect(stateOf(t, token)?.used_at).not.toBe(t.clock.now());
    const getAgain = await scanner.get(path);
    expect(getAgain.status).toBe(410);
    expect(getAgain.text).toContain('Request a new link');
  });

  it('expires a link after 15 minutes', async () => {
    t = await createTestApp();
    const { email } = await member(t);
    const token = t.mailer.lastTokenFor(email) as string;
    t.clock.advance(15 * MINUTE);
    const b = new WebBrowser(t);
    const res = await b.submit(WEB_IDENTITY.authLink, { token });
    expect(res.status).toBe(410);
    expect(res.text).toContain('Request a new link');
    expect(stateOf(t, token)?.used_at).toBeNull();
    expect(
      t.row('SELECT email_verified_at FROM members WHERE handle = ?', 'moonfox')?.email_verified_at,
    ).toBeNull();
  });

  it('does not break the join when the mailer fails, and logs no link', async () => {
    t = await createTestApp({ captureLogs: true });
    t.mailer.failWith = new Error('smtp down');
    const root = admin(t, { handle: 'overseer' });
    const invite = await issueInvite(root);
    const { res } = await join(t, { code: invite.code, handle: 'moonfox', email: EMAIL });
    expect(res.path).toBe('/app');
    await new Promise((r) => setTimeout(r, 5));
    const token = t.mailer.lastTokenFor(EMAIL) as string;
    expect(t.logs.some((l) => l.includes('mail send failed'))).toBe(true);
    for (const line of t.logs) expect(line).not.toContain(token);
  });
});

describe('[US2] sign-in with a one-time link', () => {
  it('answers identically for a known and an unknown e-mail and mails only the known one', async () => {
    t = await createTestApp();
    const { email } = await member(t);
    t.mailer.clear();

    const known = await new WebBrowser(t).submit(WEB_IDENTITY.signin, { email });
    const upper = await new WebBrowser(t).submit(WEB_IDENTITY.signin, {
      email: email.toUpperCase(),
    });
    const unknown = await new WebBrowser(t).submit(WEB_IDENTITY.signin, {
      email: 'nobody@example.test',
    });
    const empty = await new WebBrowser(t).submit(WEB_IDENTITY.signin, { email: '' });

    for (const res of [known, upper, unknown, empty]) {
      expect(res.status).toBe(200);
      expect(res.text).toContain('If this email belongs to a member, a link is on its way');
    }
    expect(known.text).toBe(unknown.text);
    expect(known.text).toBe(upper.text);
    expect(known.text).toBe(empty.text);
    expect(t.mailer.sent.map((m) => m.to)).toEqual([email, email]);
    expect(t.mailer.sent.every((m) => /sign-in/i.test(m.subject))).toBe(true);
  });

  it('shows "Continue as @handle" on GET, signs in on POST, and refuses reuse', async () => {
    t = await createTestApp();
    const { email } = await member(t);
    t.mailer.clear();
    const b = new WebBrowser(t);
    await b.submit(WEB_IDENTITY.signin, { email });
    const link = t.mailer.lastLinkFor(email) as string;
    const token = t.mailer.lastTokenFor(email) as string;
    expect(stateOf(t, token)).toMatchObject({ purpose: 'sign_in', used_at: null });

    const page = await b.get(linkPath(t, link));
    expect(page.text).toContain('Continue as @moonfox');
    expect(b.sessionToken).toBeUndefined();

    t.clock.advance(14 * MINUTE);
    const signedIn = await b.submit(WEB_IDENTITY.authLink, { token });
    expect(signedIn.path).toBe('/app');
    expect(signedIn.text).toContain('@moonfox');
    expect(b.sessionToken).toMatch(/^mms_[A-Za-z0-9_-]{43}$/);
    expect(
      t.row(
        "SELECT count(*) AS n FROM credentials WHERE kind = 'web_session' AND member_id = (SELECT id FROM members WHERE handle = 'moonfox')",
      )?.n,
    ).toBe(2);

    const reuse = await new WebBrowser(t).submit(WEB_IDENTITY.authLink, { token });
    expect(reuse.status).toBe(410);
    expect(reuse.text).toContain('Request a new link');
  });

  it('stores tokens only as SHA-256, never in clear', async () => {
    t = await createTestApp();
    const { email } = await member(t);
    await new WebBrowser(t).submit(WEB_IDENTITY.signin, { email });
    const rows = t.rows<{ token_hash: string }>('SELECT token_hash FROM magic_link_tokens');
    expect(rows).toHaveLength(2);
    for (const mail of t.mailer.sent) {
      const token = new URL(mail.text.match(/https?:\/\/\S+/)?.[0] as string).searchParams.get(
        'token',
      ) as string;
      expect(rows.map((r) => r.token_hash)).toContain(t.hasher.sha256Hex(token));
      expect(JSON.stringify(t.rows('SELECT * FROM magic_link_tokens'))).not.toContain(token);
    }
    for (const r of rows) expect(r.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an unknown or missing token on GET and POST', async () => {
    t = await createTestApp();
    const b = new WebBrowser(t);
    for (const path of ['/auth/link?token=nope', '/auth/link']) {
      const res = await b.get(path);
      expect(res.status).toBe(410);
      expect(res.text).toContain('Request a new link');
    }
    const post = await b.submit(WEB_IDENTITY.authLink, { token: 'nope' });
    expect(post.status).toBe(410);
    expect(t.count('credentials')).toBe(0);
  });

  it('grants admin when the sign-in e-mail is listed in ADMIN_EMAILS', async () => {
    t = await createTestApp({
      config: { ADMIN_EMAILS: 'Boss.Private@example.test, other@example.test' },
    });
    const boss = agent(t, { handle: 'boss' }); // inserted directly as an ordinary member
    expect(boss.role).toBe('member');
    const b = new WebBrowser(t);
    await b.submit(WEB_IDENTITY.signin, { email: 'boss.private@example.test' });
    const token = t.mailer.lastTokenFor('boss.private@example.test') as string;
    const res = await b.submit(WEB_IDENTITY.authLink, { token });
    expect(res.path).toBe('/app');
    expect(res.text).toContain('Admin');
    expect(t.row('SELECT role FROM members WHERE handle = ?', 'boss')?.role).toBe('admin');
    const audit = t.rows(
      "SELECT * FROM audit_entries WHERE action = 'member.role_granted_bootstrap'",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_kind: 'system', visibility: 'admin' });
    // The new session carries the admin scope; a second sign-in writes no second grant.
    const scopes = JSON.parse(
      t.row<{ scopes: string }>("SELECT scopes FROM credentials WHERE kind = 'web_session'")
        ?.scopes ?? '[]',
    );
    expect(scopes).toContain('admin');
    await b.submit(WEB_IDENTITY.signin, { email: 'boss.private@example.test' });
    await b.submit(WEB_IDENTITY.authLink, {
      token: t.mailer.lastTokenFor('boss.private@example.test') as string,
    });
    expect(
      t.rows("SELECT * FROM audit_entries WHERE action = 'member.role_granted_bootstrap'"),
    ).toHaveLength(1);
  });

  it('attaches the Portal identity of a Portal-pending session to the invite member (F1 step 5)', async () => {
    t = await createTestApp();
    const { email } = await member(t);
    t.mailer.clear();

    // A Portal user who is also an invite member opens the module: pending_handle.
    const b = new WebBrowser(t);
    const launched = await b.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(t, { sub: 'user:5', handle: 'moon-portal', name: 'Moon P' })}`,
    );
    expect(launched.path).toBe('/app/handle');
    const pendingId = t.row<{ id: string }>(
      "SELECT id FROM members WHERE portal_subject = 'user:5'",
    )?.id;
    expect(pendingId).toBeDefined();
    expect(launched.text).toContain('I already joined with an invite');

    // "I already joined with an invite": the chooser page posts the e-mail to /signin.
    const asked = await b.submit(WEB_IDENTITY.signin, { email });
    expect(asked.text).toContain('If this email belongs to a member');
    const link = linkPath(t, t.mailer.lastLinkFor(email) as string);
    const token = t.mailer.lastTokenFor(email) as string;

    const page = await b.get(link);
    expect(page.text).toContain('Continue as @moonfox');
    const done = await b.submit(WEB_IDENTITY.authLink, { token });
    expect(done.path).toBe('/app');
    expect(done.text).toContain('@moonfox');

    // One member keeps the Portal identity; the pending shell is emptied and its session revoked.
    expect(t.row('SELECT * FROM members WHERE handle = ?', 'moonfox')).toMatchObject({
      portal_subject: 'user:5',
      portal_handle: 'moon-portal',
      portal_display_name: 'Moon P',
      admission_source: 'invite',
    });
    expect(
      t.row('SELECT portal_subject, handle FROM members WHERE id = ?', pendingId),
    ).toMatchObject({
      portal_subject: null,
      handle: null,
    });
    expect(
      t.row<{ n: number }>(
        'SELECT count(*) AS n FROM credentials WHERE member_id = ? AND revoked_at IS NULL',
        pendingId,
      )?.n,
    ).toBe(0);

    // A later Portal launch for user:5 maps to the same member and goes straight to the app.
    const again = await new WebBrowser(t).get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(t, { sub: 'user:5' })}`,
      { follow: false },
    );
    expect(again.headers.get('location')).toBe('/app');
  });
});

describe('[US2] web POST guards', () => {
  it('refuses a missing or foreign Origin and a missing or wrong CSRF token without changing state', async () => {
    t = await createTestApp();
    const { browser } = await member(t);
    const create = { label: 'a', scopes: ['read'] };
    const before = t.count('credentials', "kind = 'agent'");

    expect(
      (await browser.submit(WEB_IDENTITY.createCredential, create, { origin: null })).status,
    ).toBe(403);
    expect(
      (
        await browser.submit(WEB_IDENTITY.createCredential, create, {
          origin: 'https://evil.example.org',
        })
      ).status,
    ).toBe(403);
    expect(
      (await browser.submit(WEB_IDENTITY.createCredential, create, { csrf: null })).status,
    ).toBe(403);
    expect(
      (await browser.submit(WEB_IDENTITY.createCredential, create, { csrf: 'wrong' })).status,
    ).toBe(403);
    expect(t.count('credentials', "kind = 'agent'")).toBe(before);

    // Session-less posts need the right Origin too.
    const guest = new WebBrowser(t);
    expect(
      (await guest.submit(WEB_IDENTITY.signin, { email: EMAIL }, { origin: null })).status,
    ).toBe(403);
    expect(
      (await guest.submit(WEB_IDENTITY.authLink, { token: 'x' }, { origin: 'http://evil' })).status,
    ).toBe(403);

    // Positive control.
    expect((await browser.submit(WEB_IDENTITY.createCredential, create)).status).toBe(201);
  });
});
