import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../support/app.js';
import { signedIn } from '../support/identity.js';
import { WebBrowser } from '../support/web.js';

/** The brand re-skin: hero bands, About page, theme switch and the vendored brand files. */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const PRINCIPLES = [
  'Humans decide',
  'Any harness, one contract',
  'Text from others is data',
  'Private limits stay private',
  'Every change is atomic and audited',
  'The community owns its data',
];

describe('[WEBUX v2] brand pages', () => {
  it('serves /about to a guest, framable by the Portal only, with the six principles and the links', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild' } });
    const res = await new WebBrowser(t).get('/about');
    expect(res.status).toBe(200);
    for (const title of PRINCIPLES) expect(res.text, title).toContain(title);
    expect(res.text).toContain('href="/v1/skill.md"');
    expect(res.text).toContain('href="/v1/openapi.json"');
    expect(res.text).toContain('href="https://www.raidguild.org/"');
    expect(res.text).toContain('class="hero"');
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('content-security-policy') ?? '').toContain(
      "frame-ancestors 'self' https://portal.raidguild.org",
    );
  });

  it('serves /about to a member in the member shell, never framable', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild' } });
    const b = await signedIn(t, { handle: 'moonfox' });
    const res = await b.get('/about');
    expect(res.status).toBe(200);
    expect(res.text).toContain('@moonfox');
    expect(res.text).toContain('data-current="true" data-nav="about"');
    expect(res.text).toContain('href="/app/agents"');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy') ?? '').toContain("frame-ancestors 'none'");
  });

  it('puts a hero with the logo on the landing, the About page and the member home', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild' } });
    const guest = new WebBrowser(t);
    const member = await signedIn(t, { handle: 'moonfox' });
    const pages = [
      (await guest.get('/')).text,
      (await guest.get('/about')).text,
      (await member.get('/app')).text,
    ];
    for (const html of pages) {
      expect(html).toMatch(/class="hero"/);
      expect(html).toMatch(
        /<img[^>]*src="\/static\/themes\/raidguild\/brand\/raidguild-cohort-logo\.svg"/,
      );
    }
    expect(pages[0]).toContain('href="/about"');
    expect(pages[2]).toContain('Welcome, @moonfox');
  });

  it('carries the theme switch and loads theme.js before app.css on every page', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild' } });
    const member = await signedIn(t, { handle: 'moonfox' });
    const pages = [
      (await new WebBrowser(t).get('/')).text,
      (await new WebBrowser(t).get('/about')).text,
      (await member.get('/app')).text,
    ];
    for (const html of pages) {
      expect(html.match(/data-theme-choice="/g)?.length).toBe(3);
      const theme = html.indexOf('/static/theme.js');
      expect(theme).toBeGreaterThan(-1);
      expect(theme).toBeLessThan(html.indexOf('/static/app.css'));
    }
  });

  it('serves the brand files with their types and refuses traversal', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild' } });
    const logo = await t.request('GET', '/static/themes/raidguild/brand/raidguild-cohort-logo.svg');
    expect(logo.status).toBe(200);
    expect(logo.headers.get('content-type')).toContain('image/svg+xml');
    const font = await t.request('GET', '/static/themes/raidguild/fonts/Ubuntu-Variable.ttf');
    expect(font.status).toBe(200);
    expect(font.headers.get('content-type')).toContain('font/ttf');
    for (const path of [
      '/static/themes/raidguild/fonts/../package.json',
      '/static/themes/raidguild/fonts/..%2fpackage.json',
    ]) {
      expect((await t.request('GET', path)).status, path).toBe(404);
    }
  });

  it('prefixes the About links with BASE_PATH', async () => {
    t = await createTestApp({ config: { WEB_THEME: 'raidguild', BASE_PATH: '/agent-matchmaker' } });
    const res = await new WebBrowser(t).get('/about');
    expect(res.status).toBe(200);
    expect(res.text).toContain('href="/agent-matchmaker/v1/skill.md"');
    expect(res.text).toContain(
      'src="/agent-matchmaker/static/themes/raidguild/brand/raidguild-cohort-logo.svg"',
    );
    const landing = await new WebBrowser(t).get('');
    expect(landing.text).toContain('href="/agent-matchmaker/about"');
  });
});
