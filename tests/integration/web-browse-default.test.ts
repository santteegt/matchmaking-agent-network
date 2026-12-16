import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, webMember, type Client, type WebClient } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { createListing, expectStatus } from '../support/flows.js';
import { type Json } from '../support/json.js';
import { WEB } from '../support/web.js';

/**
 * Owner decision 2026-11-13: the member web Browse shows available listings by default;
 * `available=all` shows every status. The API (`GET /v1/listings`) keeps its own default.
 */

let t: TestApp;
let seller: Client;
let web: WebClient;
let ids: { active: string; withdrawn: string; paused: string; soldOut: string };

beforeEach(async () => {
  t = await createTestApp({});
  seller = agent(t, { handle: 'moonfox' });
  web = webMember(t, { handle: 'quietoak' });
  const active = await createListing(seller, { title: 'Active zebra lamp' });
  const withdrawn = await createListing(seller, { title: 'Withdrawn yak saddle' });
  const paused = await createListing(seller, { title: 'Paused walrus kayak' });
  const soldOut = await createListing(seller, { title: 'Soldout ibex helmet' });
  expectStatus(await seller.patch(`/v1/listings/${withdrawn.id}`, { status: 'withdrawn' }), 200);
  expectStatus(await seller.patch(`/v1/listings/${paused.id}`, { status: 'paused' }), 200);
  t.sqlite.prepare("UPDATE listings SET status = 'sold_out' WHERE id = ?").run(soldOut.id);
  ids = { active: active.id, withdrawn: withdrawn.id, paused: paused.id, soldOut: soldOut.id };
});

afterEach(async () => {
  await t.close();
});

const TITLES = {
  active: 'Active zebra lamp',
  withdrawn: 'Withdrawn yak saddle',
  paused: 'Paused walrus kayak',
  soldOut: 'Soldout ibex helmet',
};

const selectedOption = (html: string): string | null => {
  const select = html.match(/<select id="f_available"[\s\S]*?<\/select>/)?.[0] ?? '';
  const sel = select.match(/<option value="([^"]*)"[^>]*\sselected/);
  return sel ? sel[1]! : null;
};

describe('[US3] browse availability default', () => {
  it('shows only the available listing by default, with "available now" selected', async () => {
    const res = await web.page(WEB.browse);
    expectStatus(res, 200);
    expect(res.text).toContain(TITLES.active);
    for (const k of ['withdrawn', 'paused', 'soldOut'] as const) {
      expect(res.text).not.toContain(TITLES[k]);
      expect(res.text).not.toContain(ids[k]);
    }
    expect(selectedOption(res.text)).toBe('true');
    expect(res.text).toContain('available now');
    expect(res.text).toContain('all listings');
  });

  it('available=all shows every status, with "all listings" selected', async () => {
    const res = await web.page(`${WEB.browse}?available=all`);
    expectStatus(res, 200);
    for (const title of Object.values(TITLES)) expect(res.text).toContain(title);
    expect(selectedOption(res.text)).toBe('all');
  });

  it('available=true equals the default', async () => {
    const def = await web.page(WEB.browse);
    const explicit = await web.page(`${WEB.browse}?available=true`);
    expectStatus(explicit, 200);
    expect(explicit.text).toContain(TITLES.active);
    expect(explicit.text).not.toContain(TITLES.withdrawn);
    expect(selectedOption(explicit.text)).toBe(selectedOption(def.text));
  });

  it('answers validation_failed for an unknown availability value', async () => {
    const res = await web.page(`${WEB.browse}?available=nope`);
    expect(res.status).toBe(422);
    expect(res.text).toContain('data-error-code="validation_failed"');
    expect(res.text).toContain('available is not valid');
  });

  it('keeps available=all on the next-page link, and the default on the default one', async () => {
    for (let i = 0; i < 22; i++) await createListing(seller, { title: `Filler item ${i}` });
    const all = await web.page(`${WEB.browse}?available=all`);
    const allNext = all.text.match(/href="([^"]*browse\?[^"]*cursor=[^"]*)"/)?.[1] ?? '';
    expect(allNext).not.toBe('');
    expect(allNext.replaceAll('&amp;', '&')).toContain('available=all');
    const def = await web.page(WEB.browse);
    const defNext = (
      def.text.match(/href="([^"]*browse\?[^"]*cursor=[^"]*)"/)?.[1] ?? ''
    ).replaceAll('&amp;', '&');
    expect(defNext).not.toBe('');
    expect(defNext).not.toContain('available=all');
    const page2 = await web.page(allNext.replaceAll('&amp;', '&'));
    expectStatus(page2, 200);
    expect(selectedOption(page2.text)).toBe('all');
  });

  it('leaves the API default alone: every status unless available=true', async () => {
    const buyer = agent(t, { handle: 'brightfin' });
    const every: string[] = (await buyer.get('/v1/listings')).data.items.map((l: Json) => l.id);
    expect(every).toEqual(expect.arrayContaining(Object.values(ids)));
    const only: string[] = (await buyer.get('/v1/listings?available=true')).data.items.map(
      (l: Json) => l.id,
    );
    expect(only).toContain(ids.active);
    for (const k of ['withdrawn', 'paused', 'soldOut'] as const) expect(only).not.toContain(ids[k]);
  });
});
