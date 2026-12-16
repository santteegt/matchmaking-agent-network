import { PilotReport } from '@mm/contracts';
import { runMaintenance } from '@mm/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { admin, agent, extraCredential, webMember, type Client } from '../support/actors.js';
import { createTestApp, type TestApp } from '../support/app.js';
import { DAY, MINUTE } from '../support/clock.js';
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
 * The pilot report (T118): SC-003, SC-006; research R14. `GET /v1/admin/report` after a scripted
 * run, the refusals for non-admins and the admin page with its JSON download. Tag: [polish].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;
let root: Client;

beforeEach(async () => {
  t = await createTestApp({ config: { ADMIN_PORTAL_SUBJECTS: 'user:77' } });
});

afterEach(async () => {
  await t.close();
});

const newListing = (owner: Client, title: string): Promise<Json> =>
  createListing(owner, { title, availability: null });

async function report(c: Client = root): Promise<Json> {
  const res = await c.get('/v1/admin/report');
  expectStatus(res, 200);
  expect(PilotReport.safeParse(res.data).success, res.text.slice(0, 400)).toBe(true);
  return res.data;
}

/**
 * Two approved deals (version 1 and version 2, decided 5 and 15 minutes after the request), one
 * decline, one admin close, one expiry; a web-only buyer, a member with web and agent credentials,
 * credentials labelled `claude-code`, `openclaw` and none.
 */
async function script(): Promise<void> {
  seller = agent(t, { handle: 'moonfox', label: 'claude-code' });
  buyer = agent(t, { handle: 'quietoak', label: 'openclaw' });
  root = admin(t, { handle: 'overseer' });
  const web = webMember(t, { handle: 'webonly' });
  const dual = webMember(t, { handle: 'dualmember' });
  extraCredential(t, dual, { label: 'openclaw' });
  extraCredential(t, seller, { label: 'claude-code' });
  const blank = extraCredential(t, buyer, { label: 'temp' });
  t.sqlite.prepare('UPDATE credentials SET label = NULL WHERE id = ?').run(blank.credentialId);

  // Deal 1: version 1, both approve 5 minutes after the request (300 s and 300 s).
  const one = await reachProvisional(seller, buyer, (await newListing(seller, 'One')).id);
  t.clock.advance(5 * MINUTE);
  await approveOk(buyer, one.negotiationId, 1);
  await approveOk(seller, one.negotiationId, 1);

  // Deal 2: a web-only buyer, version 2, both approve 15 minutes after the request (900 s, 900 s).
  const two = await openNegotiation(web, (await newListing(seller, 'Two')).id);
  await proposeOk(seller, two.id, 1, terms({ amount: '10.00' }));
  await endorseOk(web, two.id, 2);
  await endorseOk(seller, two.id, 2);
  t.clock.advance(15 * MINUTE);
  await approveOk(web, two.id, 2);
  await approveOk(seller, two.id, 2);

  // One decline, one admin close, one expiry.
  const declined = await openNegotiation(buyer, (await newListing(seller, 'Three')).id);
  expectStatus(await buyer.post(`/v1/negotiations/${declined.id}/decline`, { reason: 'no' }), 200);
  const closed = await openNegotiation(buyer, (await newListing(seller, 'Four')).id);
  expectStatus(
    await root.post(`/v1/admin/negotiations/${closed.id}/close`, { reason: 'rule break' }),
    200,
  );
  await openNegotiation(buyer, (await newListing(seller, 'Five')).id);
  t.clock.advance(8 * DAY);
  const counts = runMaintenance(
    t.repository.transactions,
    { clock: t.clock, ids: t.ids, hasher: t.hasher },
    { stalledAfterHours: t.config.negotiation.stalledAfterHours },
    t.clock.now(),
  );
  expect(counts.negotiations_expired).toBe(1);
}

describe('[polish] GET /v1/admin/report (T118, SC-003, SC-006, R14)', () => {
  it('returns the pilot metrics of the scripted run, valid against PilotReport', async () => {
    await script();
    const r = await report();

    expect(r.listings_posted).toBe(5);
    expect(r.deals_approved).toBe(2);
    expect(r.outcomes).toEqual({ approved: 2, no_deal: 1, expired: 1, closed: 1 });
    // Members who acted: moonfox, quietoak, webonly and the admin who closed (not dualmember).
    expect(r.members_active).toBe(4);
    expect(r.median_decision_latency_seconds).toBe(600); // decisions at 300, 300, 900, 900
    expect(r.versions_per_agreement).toEqual({ median: 1.5, max: 2 });
    expect(r.credentials_by_label).toEqual({
      'claude-code': 2,
      openclaw: 2,
      'admin-agent': 1,
      unlabelled: 1,
    });
    expect(r.web_only_members).toBe(1); // webonly; dualmember also holds an agent credential
  });

  it('cross-checks the counts against the tables', async () => {
    await script();
    const r = await report();
    expect(r.listings_posted).toBe(t.count('listings'));
    expect(r.deals_approved).toBe(t.count('deals'));
    expect(r.outcomes.approved).toBe(t.count('negotiations', "status = 'approved'"));
    expect(r.members_active).toBe(
      t.count(
        '(SELECT DISTINCT actor_member_id FROM audit_entries WHERE actor_member_id IS NOT NULL)',
      ),
    );
  });

  it('reports nulls and zeros on a quiet community', async () => {
    root = admin(t, { handle: 'overseer' });
    const r = await report();
    expect(r).toMatchObject({
      listings_posted: 0,
      deals_approved: 0,
      median_decision_latency_seconds: null,
      versions_per_agreement: { median: null, max: null },
      web_only_members: 0,
    });
    expect(r.outcomes).toEqual({ approved: 0, no_deal: 0, expired: 0, closed: 0 });
  });

  it('answers 403 to a member without the admin scope and 401 to no token', async () => {
    seller = agent(t, { handle: 'moonfox' });
    root = admin(t, { handle: 'overseer' });
    expectStatus(await seller.get('/v1/admin/report'), 403, 'insufficient_scope');
    expectStatus(await t.request('GET', '/v1/admin/report'), 401);
    expectStatus(await root.get('/v1/admin/report'), 200);
  });
});

describe('[polish] admin report page and JSON download (T118, R14)', () => {
  it('renders the metrics to an admin and downloads the same JSON as the API', async () => {
    root = admin(t, { handle: 'overseer' });
    const boss = await signedIn(t, { handle: 'webboss', sub: 'user:77' });
    const page = await boss.get('/admin/report');
    expectStatus(page, 200);
    for (const name of [
      'members[ _]active',
      'listings[ _]posted',
      'deals[ _]approved',
      'outcomes',
      'median[ _]decision[ _]latency',
      'versions[ _]per[ _]agreement',
      'credentials[ _]by[ _]label',
      'web[ _]only[ _]members',
    ]) {
      expect(page.text, name).toMatch(new RegExp(name, 'i'));
    }

    const download = await boss.get('/admin/report.json');
    expectStatus(download, 200);
    const date = t.clock.iso().slice(0, 10);
    expect(download.headers.get('content-disposition')).toBe(
      `attachment; filename="matchmaker-report-${date}.json"`,
    );
    expect(download.headers.get('content-type') ?? '').toContain('json');
    expect(PilotReport.safeParse(download.data).success).toBe(true);
    expect(download.data).toEqual(await report());
  });

  it('answers 404 on both pages to a member and to a guest', async () => {
    const plain = await signedIn(t, { handle: 'plainjoe', sub: 'user:13' });
    for (const path of ['/admin/report', '/admin/report.json']) {
      expectStatus(await plain.get(path), 404);
      expectStatus(await new WebBrowser(t).get(path), 404);
    }
  });
});
