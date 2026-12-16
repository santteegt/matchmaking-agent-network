import { afterEach, describe, expect, it } from 'vitest';
import { createFirstAdmin, isDomainError } from '../../packages/core/src/index.js';
import { identityContext } from '../../apps/service/src/identityContext.js';
import { identityUow } from '../../apps/service/src/identityCore.js';
import { signLaunchToken } from '../../apps/service/src/dev/launchToken.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { WebBrowser } from '../support/web.js';

/**
 * The portal is a setting (owner request 2026-12-16): without `PORTAL_ISSUER` no page offers, names
 * or trusts a portal, and the first admin comes from `admin:create`; with it, every page uses the
 * configured name and address.
 */
let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const NO_PORTAL = { PORTAL_ISSUER: '', PORTAL_URL: '', COMMUNITY_ID: 'acme', COMMUNITY_NAME: 'Acme' };
const GUEST_PAGES = ['/', '/?launch=failed', '/signin', '/about', '/join'];

describe('a community without a portal', () => {
  it.each(['ledger', 'raidguild'])('names no portal on any guest page (%s pack)', async (pack) => {
    t = await createTestApp({ config: { ...NO_PORTAL, WEB_THEME: pack } });
    for (const path of GUEST_PAGES) {
      const res = await new WebBrowser(t).get(path);
      expect(res.status, path).toBe(200);
      // The raidguild pack links its own community pages from its manifest; that is pack content.
      const body = pack === 'raidguild' ? res.text.replace(/<a [^>]*>Portal<\/a>/g, '') : res.text;
      expect(body, path).not.toMatch(/portal/i);
      if (pack === 'ledger') expect(body, path).not.toMatch(/raidguild/i);
    }
  });

  it('keeps the other two ways in', async () => {
    t = await createTestApp({ config: NO_PORTAL });
    const signin = await new WebBrowser(t).get('/signin');
    expect(signin.text).toContain('hx-post="/signin"');
    expect(signin.text).toContain('href="/join"');
    const landing = await new WebBrowser(t).get('/');
    expect(landing.text).toContain('href="/join"');
    expect(landing.text).toContain('href="/signin"');
  });

  it('lets no other origin frame its guest pages', async () => {
    t = await createTestApp({ config: NO_PORTAL });
    const csp = (await new WebBrowser(t).get('/')).headers.get('content-security-policy') ?? '';
    expect(csp.split('; ')).toContain("frame-ancestors 'self'");
  });

  it('has no launch endpoint, even for a token signed with the configured secret', async () => {
    const secret = 's'.repeat(40);
    t = await createTestApp({ config: { ...NO_PORTAL, MATCHMAKER_MODULE_LAUNCH_SECRET: secret } });
    const token = await signLaunchToken({
      secret,
      issuer: 'https://portal.raidguild.org',
      moduleSlug: 'matchmaker-network',
      now: Math.floor(t.clock.now() / 1000),
    });
    const res = await new WebBrowser(t).get(`/portal/callback?token=${token}`, { follow: false });
    expect(res.status).toBe(404);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(t.count('members')).toBe(0);
    const post = await t.request('POST', '/portal/confirm', {});
    expect(post.status).toBe(404);
  });
});

describe('a community with its own portal', () => {
  const ACME = {
    COMMUNITY_NAME: 'Acme',
    PORTAL_ISSUER: 'https://hub.acme.example',
    PORTAL_NAME: 'Acme Hub',
    PORTAL_URL: 'https://hub.acme.example/apps/market',
  };

  it('uses its name and address everywhere, and never RaidGuild', async () => {
    t = await createTestApp({ config: ACME });
    for (const path of ['/', '/signin']) {
      const res = await new WebBrowser(t).get(path);
      expect(res.text, path).toContain('href="https://hub.acme.example/apps/market"');
      expect(res.text, path).toContain('Open Acme Hub');
      expect(res.text, path).not.toMatch(/raidguild/i);
    }
    expect((await new WebBrowser(t).get('/about')).text).toContain('from Acme Hub');
    const failed = await new WebBrowser(t).get('/?launch=failed');
    expect(failed.text).toContain('The Acme Hub launch did not work');
  });

  it('names it on the handle chooser after a launch', async () => {
    t = await createTestApp({ config: ACME });
    const token = await signLaunchToken({
      secret: t.config.portal!.launchSecret,
      issuer: ACME.PORTAL_ISSUER,
      moduleSlug: t.config.portal!.moduleSlug,
      now: Math.floor(t.clock.now() / 1000),
      handle: 'fern',
    });
    const res = await new WebBrowser(t).get(`/portal/callback?token=${token}`);
    expect(res.path).toBe('/app/handle');
    expect(res.text).toContain('your Acme Hub handle');
  });

  it('escapes a portal name', async () => {
    t = await createTestApp({ config: { ...ACME, PORTAL_NAME: '<b>Hub</b>' } });
    expect((await new WebBrowser(t).get('/signin')).text).not.toContain('<b>Hub</b>');
  });
});

describe('the first admin (admin:create)', () => {
  const create = (handle: string, email: string) =>
    t.repository.transactions.immediate((uow) =>
      createFirstAdmin(identityUow(uow), { handle, email }, identityContext(t)),
    );

  it('creates one admin who signs in with a one-time link and can invite', async () => {
    t = await createTestApp({ config: NO_PORTAL });
    const made = create('fern', 'Fern@example.test');
    expect(isDomainError(made)).toBe(false);
    expect(t.count('audit_entries', "action = 'member.role_granted_bootstrap'")).toBe(1);
    const audit = t.row<{ detail: string }>(
      "SELECT detail FROM audit_entries WHERE action = 'member.role_granted_bootstrap'",
    );
    expect(audit?.detail).not.toContain('example.test');

    const b = new WebBrowser(t);
    await b.submit('/signin', { email: 'fern@example.test' }, { csrf: null });
    const token = t.mailer.lastTokenFor('fern@example.test') ?? '';
    await b.submit('/auth/link', { token }, { csrf: null });
    expect((await b.get('/admin/invites')).status).toBe(200);
  });

  it('refuses a second admin, a bad handle and a bad e-mail, writing nothing', async () => {
    t = await createTestApp({ config: NO_PORTAL });
    for (const [h, e] of [
      ['X', 'a@example.test'],
      ['admin', 'a@example.test'],
      ['fern', 'nope'],
    ]) {
      expect(isDomainError(create(h as string, e as string)), `${h} ${e}`).toBe(true);
    }
    expect(t.count('members')).toBe(0);
    create('fern', 'fern@example.test');
    const second = create('moss', 'moss@example.test');
    expect(isDomainError(second) && second.code).toBe('invalid_state');
    expect(t.count('members')).toBe(1);
  });
});
