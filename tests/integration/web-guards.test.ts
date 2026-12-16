import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, webMember, type Client, type WebClient } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import {
  createListing,
  DEFAULT_CONDITIONS,
  DEFAULT_DELIVERY,
  expectStatus,
  getNegotiation,
  proposeOk,
  terms,
} from '../support/flows.js';
import { WEB, termsForm } from '../support/web.js';

/**
 * Guard and hygiene refusals on the member web page (feature 003, T311; FR-212): the existing error
 * note carries `data-error-code` and, for a guard, `data-rule`; typed values stay; nothing is stored.
 */

let t: TestApp;
let seller: Client;
let web: WebClient;

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  web = webMember(t, { handle: 'quietoak' });
});

afterEach(async () => {
  await t.close();
});

const offerForm = (over: Record<string, string> = {}): Record<string, string> => ({
  side: 'offer',
  kind: 'product',
  title: 'Steam key: Hades II',
  description: 'Unused key, region free.',
  tags: 'games, digital',
  price_amount: '12.00',
  currency: 'USD',
  availability: '1',
  link_url: '',
  ...over,
});

const counterForm = (amount: string, expectedVersion: number): Record<string, string> => ({
  ...termsForm({
    amount,
    currency: 'USD',
    quantity: 1,
    delivery: DEFAULT_DELIVERY,
    conditions: DEFAULT_CONDITIONS,
  }),
  expires_at: '',
  expected_version: String(expectedVersion),
});

const refused = (res: ApiResponse, code: string): void => {
  expect(res.status, `${res.url} -> ${res.status}`).toBe(422);
  expect(res.text).toContain(`data-error-code="${code}"`);
};

describe('[guards] the web counter form', () => {
  it('refuses a counter that repeats the current version, with data-rule, the typed values kept and no new version', async () => {
    const listing = await createListing(seller);
    const opened = await web.submit(WEB.openNegotiation(listing.id), counterForm('9.50', 1));
    expect(opened.status).toBeLessThan(400);
    const nid = t.row<{ id: string }>(
      'SELECT id FROM negotiations WHERE listing_id = ? AND counterparty_member_id = ?',
      listing.id,
      web.memberId,
    )?.id as string;
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));

    const versions = t.count('proposal_versions', 'negotiation_id = ?', nid);
    const events = t.count('inbox_events');
    const res = await web.submit(WEB.counter(nid), counterForm('10.00', 2));

    refused(res, 'guard_violation');
    expect(res.text).toContain('data-rule="unchanged_terms"');
    expect(res.text).toContain('10.00');
    expect(res.text).toContain(DEFAULT_DELIVERY);
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(versions);
    expect(t.count('inbox_events')).toBe(events);
    expect((await getNegotiation(seller, nid)).current_version_no).toBe(2);
    expect(t.count('audit_entries', "action = 'proposal.refused_guard'")).toBe(1);
  });
});

describe('[hygiene] the web forms', () => {
  it('refuses a listing form whose title holds U+202E, creating no listing', async () => {
    const res = await web.submit('/app/listings', offerForm({ title: 'Hades ‮ II' }));
    refused(res, 'validation_failed');
    expect(res.text).toContain('title contains a character that is not allowed (U+202E)');
    expect(t.count('listings')).toBe(0);
  });

  it('refuses a message form whose body holds U+202E, naming body', async () => {
    const listing = await createListing(seller);
    const opened = await web.submit(WEB.openNegotiation(listing.id), counterForm('9.50', 1));
    expect(opened.status).toBeLessThan(400);
    const nid = t.row<{ id: string }>(
      'SELECT id FROM negotiations WHERE listing_id = ?',
      listing.id,
    )?.id as string;

    const messages = t.count('messages');
    const res = await web.submit(`/app/negotiations/${nid}/messages`, {
      kind: 'message',
      body: 'hello ‮ there',
    });
    refused(res, 'validation_failed');
    expect(res.text).toContain('body contains a character that is not allowed (U+202E)');
    expect(t.count('messages')).toBe(messages);
    expectStatus(await seller.get(`/v1/negotiations/${nid}`), 200);
  });
});
