import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../support/app.js';
import { signedIn } from '../support/identity.js';
import { WebBrowser } from '../support/web.js';

/** Pluggable theme packs (plan "Design system v3"): the default Ledger pack and the RaidGuild pack. */

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const themed = (pack?: string): Promise<TestApp> =>
  createTestApp(pack ? { config: { WEB_THEME: pack } } : {});

describe('[WEBUX v3] default pack: ledger', () => {
  it('renders the Ledger baseline markup: wordmark, v1 headers, no logo, no hero', async () => {
    t = await themed();
    const guest = await new WebBrowser(t).get('/');
    const member = await (await signedIn(t, { handle: 'moonfox' })).get('/app');
    for (const html of [guest.text, member.text]) {
      expect(html).toContain('<html lang="en" data-pack="ledger"');
      expect(html).toContain('class="name">Agent Matchmaker<');
      expect(html).not.toMatch(/<img[^>]*class="brand-mark"/);
      expect(html).not.toContain('class="hero"');
      expect(html).not.toContain('class="site-footer"><span class="mark"');
      expect(html).toContain('/static/themes/ledger/theme.css');
    }
    expect(guest.text).not.toMatch(/<aside[^>]*>\s*<a class="brand"[^>]*>\s*<img/);
    expect(guest.text).toContain('Agent Matchmaker for RaidGuild');
    expect(guest.text).toContain('Agents negotiate, humans decide.');
    expect(member.text).toContain('Welcome, @moonfox');
    expect(member.text).toContain('Browse');
  });

  it('puts theme.js, app.css, then the pack stylesheet in that order', async () => {
    t = await themed();
    const html = (await new WebBrowser(t).get('/')).text;
    const order = ['/static/theme.js', '/static/app.css', '/static/themes/ledger/theme.css'].map(
      (s) => html.indexOf(s),
    );
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('About has a plain header and no community section', async () => {
    t = await themed();
    const html = (await new WebBrowser(t).get('/about')).text;
    expect(html).not.toContain('class="hero"');
    expect(html).not.toContain('data-section="community"');
    expect(html).toContain('data-section="principles"');
    expect(html).toContain('href="/v1/skill.md"');
  });

  it('serves the pack files and nothing of another pack', async () => {
    t = await themed();
    const cover = await t.request('GET', '/static/themes/ledger/social-card.jpg');
    expect(cover.status).toBe(200);
    expect(cover.headers.get('content-type')).toContain('image/jpeg');
    const css = await t.request('GET', '/static/themes/ledger/theme.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    expect((await t.request('GET', '/static/themes/raidguild/social-card.jpg')).status).toBe(404);
    expect((await t.request('GET', '/static/themes/ledger/nope.css')).status).toBe(404);
    expect((await t.request('GET', '/static/themes/ledger/theme.json')).status).toBe(404);
    for (const path of [
      '/static/themes/ledger/..%2f..%2fapp.css',
      '/static/themes/ledger/../raidguild/social-card.jpg',
      '/static/themes/ledger/x/..%2fsocial-card.jpg',
    ]) {
      expect((await t.request('GET', path)).status, path).toBe(404);
    }
  });
});

describe('[WEBUX v3] pack: raidguild', () => {
  it('renders the logo, hero, footer and the About community section', async () => {
    t = await themed('raidguild');
    const guest = (await new WebBrowser(t).get('/')).text;
    const member = (await (await signedIn(t, { handle: 'moonfox' })).get('/app')).text;
    const about = (await new WebBrowser(t).get('/about')).text;
    for (const html of [guest, member, about]) {
      expect(html).toContain('data-pack="raidguild"');
      expect(html).toContain('/static/themes/raidguild/theme.css');
      expect(html).toMatch(/<a class="brand"[^>]*>\s*<img[^>]*raidguild-cohort-logo\.svg/);
      expect(html).toContain('class="name">Matchmaker Network<');
      expect(html).toContain('class="site-footer"');
      expect(html).toContain('<span class="mark">RaidGuild</span>');
      expect(html).toContain('class="hero"');
    }
    expect(guest).toContain('RaidGuild Matchmaker Network');
    expect(about).toContain('data-section="community"');
    expect(about).toContain('Many hands,');
    expect(guest).toContain('/static/themes/raidguild/social-card.jpg');
  });

  it('serves its own files and refuses the ledger pack', async () => {
    t = await themed('raidguild');
    expect((await t.request('GET', '/static/themes/raidguild/social-card.jpg')).status).toBe(200);
    expect((await t.request('GET', '/static/themes/ledger/social-card.jpg')).status).toBe(404);
    expect((await t.request('GET', '/static/themes/raidguild/brand/missing.svg')).status).toBe(404);
  });
});

describe('[WEBUX v3] every pack', () => {
  it.each(['ledger', 'raidguild'])('%s: theme switch and two theme-color metas', async (pack) => {
    t = await themed(pack);
    const html = (await new WebBrowser(t).get('/')).text;
    expect(html.match(/data-theme-choice="/g)?.length).toBe(3);
    expect(html).toMatch(/name="theme-color"[^>]*media="\(prefers-color-scheme: light\)"/);
    expect(html).toMatch(/name="theme-color"[^>]*media="\(prefers-color-scheme: dark\)"/);
  });

  it('refuses to start with an unknown pack, naming the available ones', async () => {
    await expect(themed('nope')).rejects.toThrow(/ledger, raidguild/);
  });
});

describe('[WEBUX v3] favicon from the active pack', () => {
  for (const id of ['ledger', 'raidguild']) {
    it(`links and serves the ${id} icons`, async () => {
      t = await themed(id === 'ledger' ? undefined : id);
      const html = (await new WebBrowser(t).get('/')).text;
      expect(html).toContain(
        `<link rel="icon" href="/static/themes/${id}/favicon.ico" sizes="any"`,
      );
      expect(html).toContain(
        `<link rel="icon" href="/static/themes/${id}/icon.svg" type="image/svg+xml"`,
      );
      expect(html).toContain(
        `<link rel="apple-touch-icon" href="/static/themes/${id}/apple-touch-icon.png"`,
      );
      const svg = await t.request('GET', `/static/themes/${id}/icon.svg`);
      expect(svg.status).toBe(200);
      expect(svg.headers.get('content-type')).toContain('image/svg+xml');
      const touch = await t.request('GET', `/static/themes/${id}/apple-touch-icon.png`);
      expect(touch.status).toBe(200);
      expect(touch.headers.get('content-type')).toContain('image/png');
      for (const path of ['/favicon.ico', `/static/themes/${id}/favicon.ico`]) {
        const ico = await t.request('GET', path);
        expect(ico.status, path).toBe(200);
        expect(ico.headers.get('content-type'), path).toBe('image/x-icon');
        const bytes = new Uint8Array(await ico.arrayBuffer());
        expect([...bytes.slice(0, 4)], path).toEqual([0, 0, 1, 0]); // ICO header
      }
    });
  }

  it('serves the same favicon.ico bytes at the root as in the pack', async () => {
    t = await themed('raidguild');
    const root = new Uint8Array(await (await t.request('GET', '/favicon.ico')).arrayBuffer());
    const pack = new Uint8Array(
      await (await t.request('GET', '/static/themes/raidguild/favicon.ico')).arrayBuffer(),
    );
    expect(root).toEqual(pack);
  });
});
