import { afterEach, describe, expect, it } from 'vitest';
import { admin, agent, extraCredential, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import { issueInvite, signedIn } from '../support/identity.js';
import { launchToken, signLaunchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';
import { verifyLaunchToken } from '../../apps/service/src/web/portalToken.js';
import { GUEST_LIMITS } from '../../apps/service/src/web/guestLimits.js';

/**
 * The open security lows of the MVP review (S8, S10, S11, S14, S15, S16) and of the implementation
 * review (F2, F3), closed on 2026-11-10. F4 is a documentation change (research R9).
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const ADMIN_SUB = { ADMIN_PORTAL_SUBJECTS: 'user:77' };

describe('[US2] S8: /join does not say that an e-mail belongs to a member', () => {
  it('refuses with a neutral message, creates nothing and leaves the code unused', async () => {
    t = await createTestApp();
    const root = admin(t, { handle: 'overseer' });
    const first = await issueInvite(root);
    const taken = new WebBrowser(t);
    await taken.submit(WEB_IDENTITY.join, {
      code: first.code,
      handle: 'moonfox',
      email: 'Moon@example.test',
    });
    expect(t.count('members', "handle = 'moonfox'")).toBe(1);

    const second = await issueInvite(root);
    const members = t.count('members');
    const res = await new WebBrowser(t).submit(WEB_IDENTITY.join, {
      code: second.code,
      handle: 'otherhandle',
      email: 'moon@EXAMPLE.test',
    });
    expect(res.status).toBe(409);
    expect(res.text).not.toMatch(/e-?mail|belongs|already a member/i);
    expect(res.text).toContain('data-invite-refused="unusable"');
    expect(t.count('members')).toBe(members);
    expect(
      t.count('invites', 'redeemed_at IS NULL AND code_hash = ?', t.hasher.sha256Hex(second.code)),
    ).toBe(1);

    // A fresh address with the same code and handle still works: the refusal consumed nothing.
    const ok = await new WebBrowser(t).submit(WEB_IDENTITY.join, {
      code: second.code,
      handle: 'otherhandle',
      email: 'fresh@example.test',
    });
    expect(ok.path).toBe('/app');
  });
});

describe('[US2] S10: launch tokens may not be minted for the future', () => {
  const nowMs = Date.UTC(2026, 10, 10, 12, 0, 0);
  const sign = (t0: TestApp, o: { now: number; ttlSeconds?: number }): Promise<string> =>
    signLaunchToken({
      secret: t0.config.portal!.launchSecret,
      issuer: t0.config.portal!.issuer,
      moduleSlug: t0.config.portal!.moduleSlug,
      ...o,
    });

  it('refuses an iat beyond the clock tolerance and an exp beyond the longest lifetime, accepts the legitimate edge', async () => {
    t = await createTestApp();
    const now = new Date(nowMs);
    const portal = t.config.portal!;
    const sec = nowMs / 1000;
    const verify = (token: string) => verifyLaunchToken(token, portal, now);

    // A token minted for one hour from now, with a legal 120 s lifetime.
    expect(await verify(await sign(t, { now: sec + 3600 }))).toMatchObject({ ok: false });
    // Just inside the tolerance on both ends.
    expect(await verify(await sign(t, { now: sec + 60 }))).toMatchObject({ ok: true });
    expect(await verify(await sign(t, { now: sec - 30, ttlSeconds: 600 }))).toMatchObject({
      ok: true,
    });
    // Lifetime over 10 minutes.
    expect(await verify(await sign(t, { now: sec, ttlSeconds: 601 }))).toEqual({
      ok: false,
      reason: 'lifetime',
    });
    // iat past the tolerance, even with a short lifetime.
    expect(await verify(await sign(t, { now: sec + 121 }))).toMatchObject({ ok: false });
  });

  it('answers a future-dated launch with the failed landing and creates no member', async () => {
    t = await createTestApp();
    const token = await launchToken(t, { now: Math.floor(t.clock.now() / 1000) + 3600 });
    const res = await new WebBrowser(t).get(`${WEB_IDENTITY.portalCallback}?token=${token}`, {
      follow: false,
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toContain('launch=failed');
    expect(t.count('members')).toBe(0);
  });
});

describe('[foundation] S11: only a bearer token authenticates the API', () => {
  it('refuses the mm_session cookie on /v1 and keeps the web pages working with it', async () => {
    t = await createTestApp();
    const browser = await signedIn(t, { handle: 'moonfox' });
    const token = browser.sessionToken as string;
    const viaCookie = await t.request('GET', '/v1/me', { cookie: `mm_session=${token}` });
    expect(viaCookie.status).toBe(401);
    expect((await t.request('GET', '/v1/inbox', { cookie: `mm_session=${token}` })).status).toBe(
      401,
    );
    expect((await t.request('GET', '/v1/me', { token })).status).toBe(200);
    expect((await browser.get('/app')).status).toBe(200);
  });
});

describe('[US5] F3: audited GETs refuse a cross-site navigation', () => {
  const exportAudits = (c: TestApp): number => c.count('audit_entries', "action = 'member.export'");
  const lookupAudits = (c: TestApp): number =>
    c.count('audit_entries', "action = 'admin.identity_lookup'");

  it('refuses the export download unless Sec-Fetch-Site is absent, same-origin or none, and audits nothing when refused', async () => {
    t = await createTestApp();
    const browser = await signedIn(t, { handle: 'tealwren' });
    for (const site of ['cross-site', 'same-site']) {
      const res = await browser.get('/app/data/export', { headers: { 'Sec-Fetch-Site': site } });
      expect(res.status, site).toBe(403);
      expect(res.text).not.toContain('a2a-ccn.member-export');
    }
    expect(exportAudits(t)).toBe(0);
    for (const site of ['same-origin', 'none', undefined]) {
      const res = await browser.get('/app/data/export', {
        headers: site ? { 'Sec-Fetch-Site': site } : {},
      });
      expect(res.status, String(site)).toBe(200);
    }
    expect(exportAudits(t)).toBe(3);
  });

  it('refuses the admin identity lookup from another site, audits only served lookups, and leaves the empty search page open', async () => {
    t = await createTestApp({ config: ADMIN_SUB });
    agent(t, { handle: 'moonfox' });
    const boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    const url = '/admin/members?handle=moonfox';
    const cross = await boss.get(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    expect(cross.status).toBe(403);
    expect(lookupAudits(t)).toBe(0);
    expect(
      (await boss.get('/admin/members', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    ).toBe(200);
    expect(lookupAudits(t)).toBe(0);

    expect((await boss.get(url, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(
      200,
    );
    expect((await boss.get(url, { headers: { 'Sec-Fetch-Site': 'none' } })).status).toBe(200);
    expect(lookupAudits(t)).toBe(2);
  });
});

describe('[US2] S14: guest pages are framable by the Portal origin only', () => {
  it('emits frame-ancestors for the Portal origin on guest pages and none elsewhere', async () => {
    t = await createTestApp({
      config: { PORTAL_ISSUER: 'https://portal.example.org/some/path' },
    });
    for (const path of ['/', '/join', '/signin']) {
      const res = await new WebBrowser(t).get(path);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp, path).toContain("frame-ancestors 'self' https://portal.example.org");
      expect(csp, path).not.toContain('some/path');
      expect(res.headers.get('x-frame-options'), path).toBeNull();
    }
    // The link page (a one-time token in its URL) is never framable.
    const link = await new WebBrowser(t).get(`${WEB_IDENTITY.authLink}?token=${'x'.repeat(43)}`);
    expect(link.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(link.headers.get('x-frame-options')).toBe('DENY');
  });
});

describe('[foundation] S15: refusals of one dead credential are audited once per window', () => {
  it('writes one credential.refused_revoked row per token prefix per 15 minutes, the first one always', async () => {
    t = await createTestApp();
    const owner: Client = agent(t, { handle: 'moonfox' });
    const other = extraCredential(t, owner, { label: 'second' });
    t.sqlite
      .prepare('UPDATE credentials SET revoked_at = ? WHERE id IN (?, ?)')
      .run(t.clock.now(), owner.credentialId, other.credentialId);
    const app = t;
    const rows = (): number => app.count('audit_entries', "action = 'credential.refused_revoked'");

    for (let i = 0; i < 6; i += 1) {
      expect((await t.request('GET', '/v1/me', { token: owner.token })).status).toBe(401);
    }
    expect(rows()).toBe(1);
    // Another credential has its own budget.
    expect((await t.request('GET', '/v1/me', { token: other.token })).status).toBe(401);
    expect(rows()).toBe(2);
    t.clock.advance(15 * MINUTE);
    expect((await t.request('GET', '/v1/me', { token: owner.token })).status).toBe(401);
    expect(rows()).toBe(3);
  });
});

describe('[foundation] S16: Strict-Transport-Security', () => {
  it('is sent on every response when cookies are Secure (production) and never otherwise', async () => {
    t = await createTestApp({ config: { SECURE_COOKIES: 'true' } });
    for (const path of ['/healthz', '/', '/v1/me', '/no-such-page']) {
      const res = await t.request('GET', path);
      expect(res.headers.get('strict-transport-security'), path).toBe(
        'max-age=31536000; includeSubDomains',
      );
    }
    await t.close();
    t = await createTestApp();
    expect(
      (await t.request('GET', '/healthz')).headers.get('strict-transport-security'),
    ).toBeNull();
  });
});

describe('[US2] F2: the guest limiter keys on the proxy-appended address', () => {
  const from = (spoofed: string, peer: string) => ({
    headers: { 'X-Forwarded-For': `${spoofed}, ${peer}` },
  });

  it('with TRUST_PROXY, a client-supplied first entry cannot rotate the key', async () => {
    t = await createTestApp({ config: { TRUST_PROXY: true } });
    for (let i = 0; i < GUEST_LIMITS.signin_ip; i += 1) {
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.signin,
        { email: `nobody${i}@example.test` },
        from(`198.18.0.${i}`, '203.0.113.7'),
      );
      expect(res.status).toBe(200);
    }
    const over = await new WebBrowser(t).submit(
      WEB_IDENTITY.signin,
      { email: 'nobody@example.test' },
      from('198.18.9.9', '203.0.113.7'),
    );
    expect(over.status).toBe(429);
    const other = await new WebBrowser(t).submit(
      WEB_IDENTITY.signin,
      { email: 'nobody@example.test' },
      from('198.18.9.9', '203.0.113.8'),
    );
    expect(other.status).toBe(200);
  });

  it('without TRUST_PROXY (the default) the forwarding headers are ignored: guests share one budget', async () => {
    t = await createTestApp();
    expect(t.config.trustProxy).toBe(false);
    for (let i = 0; i < GUEST_LIMITS.signin_ip; i += 1) {
      const res = await new WebBrowser(t).submit(
        WEB_IDENTITY.signin,
        { email: `nobody${i}@example.test` },
        from('198.18.0.1', `203.0.113.${i}`),
      );
      expect(res.status).toBe(200);
    }
    const over = await new WebBrowser(t).submit(
      WEB_IDENTITY.signin,
      { email: 'nobody@example.test' },
      from('198.18.0.2', '203.0.113.200'),
    );
    expect(over.status).toBe(429);
  });
});
