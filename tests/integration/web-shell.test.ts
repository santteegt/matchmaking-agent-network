import { afterEach, describe, expect, it } from 'vitest';
import { SKILL_VERSION } from '@mm/contracts';
import { csrfFor } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { HOUR } from '../support/clock.js';
import { agentTokenIn, createAgentToken, signedIn } from '../support/identity.js';
import { launchToken } from '../support/portal.js';
import { WEB_IDENTITY, WebBrowser } from '../support/web.js';

/**
 * The web shell of user story 2 (T079): static files, headers, CSRF meta, navigation, escaping of
 * Portal-supplied text, per-form idempotency keys, BASE_PATH and expired sessions.
 */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe('[US2] web shell', () => {
  it('serves the vendored htmx and the copy script from its own origin, and nothing else under /static', async () => {
    t = await createTestApp();
    const htmx = await t.request('GET', '/static/htmx.min.js');
    expect(htmx.status).toBe(200);
    expect(htmx.headers.get('content-type')).toContain('javascript');
    expect(htmx.text.startsWith('var htmx=')).toBe(true);
    expect((await t.request('GET', '/static/app.js')).status).toBe(200);
    const css = await t.request('GET', '/static/app.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect(css.text).toContain('--accent');
    const cover = await t.request('GET', '/static/social-card-v1.jpg');
    expect(cover.status).toBe(200);
    expect(cover.headers.get('content-type')).toBe('image/jpeg');
    for (const path of ['/static/nope.js', '/static/..%2f..%2fpackage.json', '/static/']) {
      expect((await t.request('GET', path)).status, path).toBe(404);
    }
  });

  it('gives guest pages a strict CSP that still allows framing by the Portal only and no-store caching', async () => {
    t = await createTestApp();
    const res = await new WebBrowser(t).get('/');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    // Framable by the Portal origin only (review S14).
    expect(csp).toContain("frame-ancestors 'self' https://portal.raidguild.org");
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.text.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(res.text).toContain('/static/htmx.min.js');
    expect(res.text).not.toMatch(/\son[a-z]+=/i); // no inline event handlers under the CSP
  });

  it('carries the link-preview tags of the portal-artifacts convention on the guest landing only', async () => {
    t = await createTestApp();
    const res = await new WebBrowser(t).get('/');
    const origin = t.config.publicOrigin;
    expect(res.text).toContain(`<link rel="canonical" href="${origin}/"`);
    expect(res.text).toContain(`<meta property="og:url" content="${origin}/"`);
    expect(res.text).toContain(
      `<meta property="og:image" content="${origin}/static/themes/ledger/social-card.jpg"`,
    );
    expect(res.text).toContain('<meta property="og:type" content="website"');
    expect(res.text).toContain('<meta name="twitter:card" content="summary_large_image"');
    expect(res.text).toContain('<meta name="description" content="');
    expect(res.text).toContain('<meta property="og:image:width" content="1200"');
    const b = await signedIn(t, { handle: 'moonfox' });
    const app = await b.get(WEB_IDENTITY.app);
    expect(app.text).not.toContain('property="og:');
    expect(app.text).not.toContain('rel="canonical"');
  });

  it('renders the signed-in shell: CSRF meta and hx-headers, navigation, frame denial, X-Skill-Version', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const res = await b.get(WEB_IDENTITY.app);
    expect(res.status).toBe(200);
    const csrf = csrfFor(b.sessionToken as string);
    expect(res.text).toContain(`<meta name="csrf-token" content="${csrf}"`);
    expect(res.text).toContain(`X-CSRF-Token`);
    expect(res.text).toContain(csrf);
    expect(res.text).not.toContain(b.sessionToken as string); // the session token itself never renders
    for (const label of ['Browse', 'My listings', 'Negotiations', 'Agents', 'My data']) {
      expect(res.text).toContain(`>${label}<`);
    }
    expect(res.text).not.toContain('>Admin<');
    expect(res.text).toContain('@moonfox');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-skill-version')).toBe(SKILL_VERSION);
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('shows the Admin link to admins only', async () => {
    t = await createTestApp({ config: { ADMIN_PORTAL_SUBJECTS: 'user:77' } });
    const boss = await signedIn(t, { handle: 'boss', sub: 'user:77' });
    expect((await boss.get(WEB_IDENTITY.app)).text).toContain('>Admin<');
    const plain = await signedIn(t, { handle: 'plainfox', sub: 'user:78' });
    expect((await plain.get(WEB_IDENTITY.app)).text).not.toContain('>Admin<');
  });

  it('escapes Portal-supplied text such as a hostile handle claim', async () => {
    t = await createTestApp();
    const hostile = '"><img src=x onerror=alert(1)>';
    const b = new WebBrowser(t);
    const res = await b.get(
      `${WEB_IDENTITY.portalCallback}?token=${await launchToken(t, { handle: hostile, name: '<b>Pat</b>' })}`,
    );
    expect(res.path).toBe('/app/handle');
    expect(res.text).not.toContain('<img src=x');
    expect(res.text).toContain('&lt;img src=x onerror=alert(1)&gt;');
    // The hostile value is not a valid handle, so submitting it as is is refused.
    const refused = await b.submit(WEB_IDENTITY.handle, { handle: hostile });
    expect(refused.status).toBe(422);
    expect(refused.text).not.toContain('<img src=x');
  });

  it('renders a fresh Idempotency-Key into every form and a new one on every render', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const keys = (html: string): string[] =>
      [...html.matchAll(/Idempotency-Key&quot;:&quot;([^&]+)&quot;/g)].map((m) => m[1] as string);
    // The shell's sign-out form is the one exception: its key is fixed per session, so a double
    // click replays the first answer (feature 002, FR-104).
    const fresh = (html: string): string[] =>
      keys(html).filter((k) => !k.startsWith('web-signout-'));
    const firstHtml = (await b.get(WEB_IDENTITY.agents)).text;
    const secondHtml = (await b.get(WEB_IDENTITY.agents)).text;
    const first = fresh(firstHtml);
    const second = fresh(secondHtml);
    expect(first.length).toBeGreaterThanOrEqual(1); // the create-credential form at least
    expect(new Set(first).size).toBe(first.length);
    expect(first.filter((k) => second.includes(k))).toEqual([]);
    const signout = (html: string) => keys(html).filter((k) => k.startsWith('web-signout-'));
    expect(signout(firstHtml)).toHaveLength(1);
    expect(signout(secondHtml)).toEqual(signout(firstHtml));
  });

  it('puts BASE_PATH in every link, form target and script of a page', async () => {
    t = await createTestApp({ config: { BASE_PATH: '/agent-matchmaker' } });
    const b = await signedIn(t, { handle: 'moonfox' });
    const page = await b.get(WEB_IDENTITY.agents);
    const urls = [...page.text.matchAll(/(?:href|src|hx-post)="(\/[^"]*)"/g)].map(
      (m) => m[1] as string,
    );
    expect(urls.length).toBeGreaterThan(5);
    for (const url of urls) expect(url.startsWith('/agent-matchmaker/'), url).toBe(true);
    expect((await t.request('GET', '/static/htmx.min.js')).status).toBe(200);
    // Nothing is served outside the prefix.
    expect((await t.app.request('/app')).status).toBe(404);
    expect((await t.app.request('/v1/me')).status).toBe(404);
  });

  it('treats an expired session as a guest, clears the cookie and audits the refusal', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    expect((await b.get(WEB_IDENTITY.app)).path).toBe('/app');
    t.clock.advance(12 * HOUR);
    const res = await b.get(WEB_IDENTITY.app);
    expect(res.path).toBe('/');
    expect(res.text.toLowerCase()).toContain('open from portal');
    expect(b.sessionToken).toBeUndefined();
    expect(
      t.rows("SELECT * FROM audit_entries WHERE action = 'credential.refused_expired'"),
    ).toHaveLength(1);
  });

  it('does not let an agent token act as a web session', async () => {
    t = await createTestApp();
    const b = await signedIn(t, { handle: 'moonfox' });
    const token = agentTokenIn((await createAgentToken(b)).res.text) as string;
    const asCookie = new WebBrowser(t);
    asCookie.cookies.set('mm_session', token);
    const res = await asCookie.get(WEB_IDENTITY.app);
    expect(res.path).toBe('/');
    expect(res.text.toLowerCase()).toContain('open from portal');
  });
});
