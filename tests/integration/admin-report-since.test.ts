import { PilotReport } from '@mm/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, extraCredential, webMember, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import {
  approveOk,
  createListing,
  endorseOk,
  expectStatus,
  openNegotiation,
  proposeOk,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { signedIn } from '../support/identity.js';
import type { Json } from '../support/json.js';
import { WebBrowser } from '../support/web.js';

/**
 * The pilot report's `since` filter (task T132): every figure restricted to the window, the echo of
 * the applied instant, the accepted forms, and the admin page filter. Tag: [polish].
 */

const BEFORE = '2026-11-10T12:00:00.000Z';
const CUT = '2026-11-14T00:00:00.000Z';

let t: TestApp;
let root: Client;
let newfox: Client;

beforeEach(async () => {
  t = await createTestApp({ config: { ADMIN_PORTAL_SUBJECTS: 'user:77' } });
});

afterEach(async () => {
  await t.close();
});

async function report(query = '', c: Client = root): Promise<Json> {
  const res = await c.get(`/v1/admin/report${query}`);
  expectStatus(res, 200);
  expect(PilotReport.safeParse(res.data).success, res.text.slice(0, 400)).toBe(true);
  return res.data;
}

/**
 * Period 1 (before the cut): moonfox posts A, B, C; deal on A (version 1, decided 300 s after the
 * request); webold declines B (no deal); quietoak opens C and leaves it open; moonfox checks in.
 * Period 2 (from the cut, to the millisecond): newfox (label hermes) posts D and E; quietoak checks
 * in; a deal on D (version 2, decided 1200 s after the request); webnew declines E; the admin closes
 * C (a period 1 negotiation ended in period 2).
 */
async function history(): Promise<void> {
  t.clock.set(BEFORE);
  const moonfox = agent(t, { handle: 'moonfox', label: 'claude-code' });
  const quietoak = agent(t, { handle: 'quietoak', label: 'openclaw' });
  root = admin(t, { handle: 'overseer' });
  const webold = webMember(t, { handle: 'webold' });
  const a = await createListing(moonfox, { title: 'A', availability: null });
  const b = await createListing(moonfox, { title: 'B', availability: null });
  const c = await createListing(moonfox, { title: 'C', availability: null });
  expectStatus(await moonfox.get('/v1/home'), 200);
  await reachProvisional(moonfox, quietoak, a.id);
  const first = await t.sqlite.prepare('SELECT id FROM negotiations').get();
  t.clock.advance(5 * MINUTE);
  await approveOk(quietoak, (first as { id: string }).id, 1);
  await approveOk(moonfox, (first as { id: string }).id, 1);
  const declined = await openNegotiation(webold, b.id);
  expectStatus(await webold.post(`/v1/negotiations/${declined.id}/decline`, { reason: 'no' }), 200);
  const open = await openNegotiation(quietoak, c.id);

  t.clock.set(CUT);
  newfox = agent(t, { handle: 'newfox', label: 'hermes' });
  const webnew = webMember(t, { handle: 'webnew' });
  const d = await createListing(newfox, { title: 'D', availability: null });
  const e = await createListing(newfox, { title: 'E', availability: null });
  expectStatus(await quietoak.get('/v1/home'), 200);
  const n = await openNegotiation(quietoak, d.id, { terms: terms() });
  await proposeOk(newfox, n.id, 1, terms({ amount: '10.00' }));
  await endorseOk(quietoak, n.id, 2);
  await endorseOk(newfox, n.id, 2);
  t.clock.advance(20 * MINUTE);
  await approveOk(quietoak, n.id, 2);
  await approveOk(newfox, n.id, 2);
  const declinedNew = await openNegotiation(webnew, e.id);
  expectStatus(
    await webnew.post(`/v1/negotiations/${declinedNew.id}/decline`, { reason: 'no' }),
    200,
  );
  expectStatus(await root.post(`/v1/admin/negotiations/${open.id}/close`, { reason: 'rule' }), 200);
  t.clock.advance(MINUTE);
}

describe('[polish] GET /v1/admin/report?since= (T132)', () => {
  it('without since, counts both periods and reports since null', async () => {
    await history();
    const r = await report();
    expect(r.since).toBeNull();
    expect(r.listings_posted).toBe(5);
    expect(r.deals_approved).toBe(2);
    expect(r.outcomes).toEqual({ approved: 2, no_deal: 2, expired: 0, closed: 1 });
    expect(r.members_active).toBe(6);
    expect(r.median_decision_latency_seconds).toBe(750); // 300, 300, 1200, 1200
    expect(r.versions_per_agreement).toEqual({ median: 1.5, max: 2 });
    expect(r.credentials_by_label).toEqual({
      'claude-code': 1,
      openclaw: 1,
      'admin-agent': 1,
      hermes: 1,
    });
    expect(r.web_only_members).toBe(2);
  });

  it('with since at the cut, counts only the second period, from the first millisecond', async () => {
    await history();
    const r = await report(`?since=${CUT}`);
    expect(r.since).toBe(CUT);
    expect(r.listings_posted).toBe(2);
    expect(r.deals_approved).toBe(1);
    expect(r.outcomes).toEqual({ approved: 1, no_deal: 1, expired: 0, closed: 1 });
    // newfox, quietoak, webnew and the admin who closed; moonfox and webold acted only before.
    expect(r.members_active).toBe(4);
    expect(r.median_decision_latency_seconds).toBe(1200);
    expect(r.versions_per_agreement).toEqual({ median: 2, max: 2 });
    // quietoak (created before, checked in after) and newfox (created after); not moonfox, whose
    // only check-in was before, nor the admin credential.
    expect(r.credentials_by_label).toEqual({ openclaw: 1, hermes: 1 });
    expect(r.web_only_members).toBe(1); // webnew; webold acted only before
  });

  it('excludes everything from the instant after the last activity of period 1', async () => {
    await history();
    const r = await report('?since=2026-11-13T23:59:59.999Z');
    expect(r.listings_posted).toBe(2);
    const late = await report('?since=2026-11-14T00:00:00.001Z');
    expect(late.listings_posted).toBe(0);
    expect(late.deals_approved).toBe(1); // approved 20 minutes after the cut
  });

  it('treats a plain date, a date-time and an offset form alike', async () => {
    await history();
    const a = await report('?since=2026-11-14');
    const b = await report('?since=2026-11-14T00:00:00Z');
    const c = await report(`?since=${encodeURIComponent('2026-11-14T02:00:00+02:00')}`);
    const d = await report(`?since=${encodeURIComponent('2026-11-13T22:00:00-02:00')}`);
    expect(a.since).toBe(CUT);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(d).toEqual(a);
  });

  it.each(['nope', '2026-13-40', '2026-02-30', '1700000000000', '2026-11-14T10:00:00'])(
    'refuses since=%s with 422 validation_failed naming since',
    async (value) => {
      root = admin(t, { handle: 'overseer' });
      const res = await root.get(`/v1/admin/report?since=${encodeURIComponent(value)}`);
      expectStatus(res, 422, 'validation_failed');
      expect(res.data.message).toMatch(/since/);
    },
  );

  it('treats an empty since= as absent', async () => {
    await history();
    const r = await report('?since=');
    expect(r.since).toBeNull();
    expect(r).toEqual(await report());
  });

  it('gives zeros and null medians for a future since', async () => {
    await history();
    const r = await report('?since=2999-01-01');
    expect(r.since).toBe('2999-01-01T00:00:00.000Z');
    expect(r).toMatchObject({
      members_active: 0,
      listings_posted: 0,
      deals_approved: 0,
      median_decision_latency_seconds: null,
      versions_per_agreement: { median: null, max: null },
      credentials_by_label: {},
      web_only_members: 0,
    });
    expect(r.outcomes).toEqual({ approved: 0, no_deal: 0, expired: 0, closed: 0 });
  });

  it('counts a credential created before the cut that checks in after it, and not one that never does', async () => {
    t.clock.set(BEFORE);
    const idle = agent(t, { handle: 'idleone', label: 'idle' });
    const busy = agent(t, { handle: 'busyone', label: 'busy' });
    root = admin(t, { handle: 'overseer' });
    expect(idle.handle).toBe('idleone');
    t.clock.set(CUT);
    expect((await report(`?since=${CUT}`)).credentials_by_label).toEqual({});
    expectStatus(await busy.get('/v1/home'), 200);
    expect((await report(`?since=${CUT}`)).credentials_by_label).toEqual({ busy: 1 });
    // A second credential of a member created after the cut counts without any check-in.
    extraCredential(t, idle, { label: 'fresh' });
    expect((await report(`?since=${CUT}`)).credentials_by_label).toEqual({ busy: 1, fresh: 1 });
  });

  it('stays a pure read, answers 403 to a non-admin and 401 to no token', async () => {
    await history();
    const before = t.count('audit_entries');
    await report(`?since=${CUT}`);
    expect(t.count('audit_entries')).toBe(before);
    const plain = agent(t, { handle: 'plainone' });
    expectStatus(await plain.get(`/v1/admin/report?since=${CUT}`), 403, 'insufficient_scope');
    expectStatus(await t.request('GET', `/v1/admin/report?since=${CUT}`), 401);
  });
});

describe('[polish] admin report page and JSON with since (T132)', () => {
  const tile = (html: string, label: string): string | undefined =>
    new RegExp(`class="value">([^<]*)</div>\\s*<div class="label">${label}<`).exec(html)?.[1];

  it('shows the filtered figures, the window line, the input value and a JSON link with since', async () => {
    await history();
    const boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    const page = await boss.get('/admin/report?since=2026-11-14');
    expectStatus(page, 200);
    const api = await report('?since=2026-11-14');
    expect(tile(page.text, 'Listings posted')).toBe('2');
    expect(tile(page.text, 'Deals approved')).toBe('1');
    expect(tile(page.text, 'Active members')).toBe(String(api.members_active));
    expect(tile(page.text, 'Median decision latency \\(s\\)')).toBe('1200');
    expect(page.text).toContain('Counting from 2026-11-14 00:00 UTC');
    expect(page.text).toMatch(/<input[^>]*type="date"[^>]*>/);
    expect(page.text).toMatch(
      /name="since"[^>]*value="2026-11-14"|value="2026-11-14"[^>]*name="since"/,
    );
    expect(page.text).toContain('Count from (UTC date)');
    expect(page.text).toContain('Apply');
    expect(page.text).toContain('All time');
    expect(page.text).toMatch(/href="[^"]*\/admin\/report\.json\?since=2026-11-14"/);

    const json = await boss.get('/admin/report.json?since=2026-11-14');
    expectStatus(json, 200);
    expect(json.data.since).toBe(CUT);
    expect(json.data.listings_posted).toBe(2);
  });

  it('shows no window line without a filter, and treats an empty value as none', async () => {
    await history();
    const boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    for (const path of ['/admin/report', '/admin/report?since=']) {
      const page = await boss.get(path);
      expectStatus(page, 200);
      expect(page.text).not.toContain('Counting from');
      expect(tile(page.text, 'Listings posted')).toBe('5');
      expect(page.text).toMatch(/href="[^"]*\/admin\/report\.json"/);
    }
  });

  it('shows the inline refusal for a bad value, and refuses the JSON with 422', async () => {
    await history();
    const boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    const page = await boss.get('/admin/report?since=nope');
    expect(page.status).toBe(422);
    expect(page.text).toContain('data-error-code="validation_failed"');
    expect(page.text).toContain('since');
    expect(tile(page.text, 'Listings posted')).toBeUndefined();
    expectStatus(await boss.get('/admin/report.json?since=nope'), 422, 'validation_failed');
  });

  it('answers 404 to a member and to a guest, with or without since', async () => {
    const plain = await signedIn(t, { handle: 'plainjoe', sub: 'user:13' });
    for (const path of ['/admin/report?since=2026-11-14', '/admin/report.json?since=2026-11-14']) {
      expectStatus(await plain.get(path), 404);
      expectStatus(await new WebBrowser(t).get(path), 404);
    }
  });
});
