import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, webMember, type Client, type WebClient } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { HOUR } from '../support/clock.js';
import {
  createListing,
  endorseOk,
  expectStatus,
  getNegotiation,
  message,
  proposeOk,
  terms,
} from '../support/flows.js';
import { WEB, termsForm } from '../support/web.js';

/**
 * The negotiation on one screen, the negotiations list and the home dashboard (feature 002
 * tasks T211 to T215, spec FR-109): header pills, the Terms/Versions/Messages tabs, the approval
 * panel above the tabs, refused forms coming back open with the typed values, the polled fragment
 * and the dashboard counts. Tag: [WEBUX US1].
 */

let t: TestApp;
let seller: Client; // agent, owns the listings
let web: WebClient; // web-only member, the buyer

const DELIVERY = 'Key by Discord DM within 24h of payment';
const CONDITIONS = 'Payment by USDC on Gnosis';

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  web = webMember(t, { handle: 'quietoak' });
});

afterEach(async () => {
  await t.close();
});

const accepted = (res: ApiResponse): void =>
  expect(res.status, `${res.url} -> ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(400);

const refused = (res: ApiResponse, code: string): void => {
  expect(res.status, `${res.url} -> ${res.status}`).toBeGreaterThanOrEqual(400);
  expect(res.text).toContain(`data-error-code="${code}"`);
};

const bid = (amount = '9.50', over: Record<string, string> = {}): Record<string, string> => ({
  ...termsForm({
    amount,
    currency: 'USD',
    quantity: 1,
    delivery: DELIVERY,
    conditions: CONDITIONS,
  }),
  ...over,
});

const webNegotiationId = (listingId: string): string =>
  t.row<{ id: string }>(
    'SELECT id FROM negotiations WHERE listing_id = ? AND counterparty_member_id = ?',
    listingId,
    web.memberId,
  )?.id as string;

/** The web member opens at 9.50 (version 1, with a message); returns the negotiation id. */
async function webOpens(listingId: string): Promise<string> {
  accepted(
    await web.submit(WEB.openNegotiation(listingId), bid('9.50', { message: 'Take 9.50?' })),
  );
  return webNegotiationId(listingId);
}

/** Version 1 endorsed by both sides: `provisional`. */
async function webProvisional(listingId: string): Promise<string> {
  const nid = await webOpens(listingId);
  await endorseOk(seller, nid, 1);
  accepted(await web.submit(WEB.endorse(nid), { version_no: '1' }));
  expect((await getNegotiation(seller, nid)).status).toBe('provisional');
  return nid;
}

/** The HTML between two markers (the end marker is optional). */
const between = (html: string, from: string, to?: string): string => {
  const start = html.indexOf(from);
  expect(start, `${from} in the page`).toBeGreaterThanOrEqual(0);
  const end = to === undefined ? html.length : html.indexOf(to, start + from.length);
  return html.slice(start, end < 0 ? html.length : end);
};

const panelOpen = (html: string, id: string): boolean =>
  new RegExp(`<details[^>]*id="${id}"[^>]*\\sopen(?=[\\s>=])`).test(html);

describe('[WEBUX US1] the negotiation on one screen', () => {
  it('shows the status pill, the parties, the deadline, the version and the listing, then three tabs', async () => {
    const listing = await createListing(seller, { title: 'Steam key: Hades II' });
    const nid = await webOpens(listing.id);
    const res = await web.page(WEB.negotiation(nid));
    expectStatus(res, 200);
    const html = res.text;

    const main = between(html, 'id="neg-main"', 'role="tablist"');
    expect(main).toContain('data-status="negotiating"');
    expect(main).toMatch(/class="pill[^"]*"[^>]*data-status="negotiating"/);
    expect(main).toContain('@moonfox');
    expect(main).toContain('you are the counterparty');
    expect(main).toMatch(/Version 1 of \d+/);
    expect(main).toMatch(/deadline [^<]*\(in \d+ days?/);
    expect(main).toContain(`/app/listings/${listing.id}`);
    expect(main).toMatch(/class="untrusted"[\s\S]*Steam key: Hades II/);
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*data-nav="negotiations"/);

    // Tabs: one tablist with three data-tab buttons and a panel for each.
    const list = between(html, 'role="tablist"', '</div>');
    expect(list).toContain('id="neg-tabs"');
    for (const tab of ['terms', 'versions', 'messages']) {
      expect(list, tab).toContain(`role="tab"`);
      expect(list, tab).toContain(`data-tab="${tab}"`);
      expect(html, tab).toContain(`data-tab-panel="${tab}"`);
    }
    expect(list.match(/role="tab"/g)).toHaveLength(3);
    expect(between(list, 'data-tab="versions"')).toContain('<span class="count">1</span>');
    expect(between(list, 'data-tab="messages"')).toContain('<span class="count">1</span>');

    // Terms: the current version and its text; Versions: the table row; Messages: the message.
    const terms = between(html, 'data-tab-panel="terms"', 'data-tab-panel="versions"');
    expect(terms).toContain('9.50');
    expect(terms).toContain(DELIVERY);
    expect(terms).toContain('Written by @quietoak, not by the service');
    const versions = between(html, 'data-tab-panel="versions"', 'data-tab-panel="messages"');
    expect(versions).toMatch(/<tr[^>]*data-version-no="1"[^>]*data-status="current"/);
    expect(versions).toContain('<details>');
    expect(versions).toContain(CONDITIONS);

    // The design rules: no inline styles or handlers.
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('lists versions newest first and marks nothing as stale on a plain read', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));
    const html = (await web.page(WEB.negotiation(nid))).text;
    const versions = between(html, 'data-tab-panel="versions"', 'data-tab-panel="messages"');
    expect(versions.indexOf('data-version-no="2"')).toBeGreaterThanOrEqual(0);
    expect(versions.indexOf('data-version-no="2"')).toBeLessThan(
      versions.indexOf('data-version-no="1"'),
    );
    expect(html).not.toContain('data-stale-note');
    expect(html).not.toContain('data-stale-version');
  });

  it('puts the approval panel above the tabs when the negotiation is provisional', async () => {
    const listing = await createListing(seller);
    const nid = await webProvisional(listing.id);
    const html = (await web.page(WEB.negotiation(nid))).text;
    const approval = html.indexOf('id="approval-panel"');
    expect(approval).toBeGreaterThan(0);
    expect(approval).toBeLessThan(html.indexOf('role="tablist"'));
    expect(approval).toBeGreaterThan(html.indexOf('id="neg-main"'));
    const panel = between(html, 'id="approval-panel"', 'role="tablist"');
    expect(panel).toContain('Approve version 1');
    expect(panel).toContain('name="version_no" value="1"');
    expect(panel).toContain('value="approve"');
    expect(panel).toContain('value="reject"');
    // Every form keeps its idempotency key.
    expect(panel.match(/Idempotency-Key/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('puts the deal confirmation above the tabs once both owners approved', async () => {
    const listing = await createListing(seller);
    const nid = await webProvisional(listing.id);
    accepted(await web.submit(WEB.decisions(nid), { kind: 'approve', version_no: '1' }));
    expectStatus(
      await seller.post(`/v1/negotiations/${nid}/decisions`, { kind: 'approve', version_no: 1 }),
      201,
    );
    const html = (await web.page(WEB.negotiation(nid))).text;
    expect(html.indexOf('id="deal-confirmation"')).toBeGreaterThan(0);
    expect(html.indexOf('id="deal-confirmation"')).toBeLessThan(html.indexOf('role="tablist"'));
    expect(html).toContain('data-status="approved"');
    expect(html).toContain('data-actions="none"');
  });

  it('renders the action bar from what the state machine allows, with Endorse as a direct button', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));
    const html = (await web.page(WEB.negotiation(nid))).text;
    const actions = between(html, 'id="neg-actions"');
    expect(actions).toContain('data-actions="some"');
    expect(actions).toContain('data-panels');
    expect(actions).toContain('id="endorse-form"');
    expect(actions).toContain('Endorse version 2');
    expect(actions).toContain('data-panel-open="counter-panel"');
    expect(actions).toContain('data-panel-open="guidance-panel"');
    expect(actions).toContain('data-panel-open="decline-panel"');
    // The message form lives in the Messages tab, not in the action bar.
    expect(actions).not.toContain('id="message-form"');
    expect(between(html, 'data-tab-panel="messages"', 'id="neg-actions"')).toContain(
      'id="message-form"',
    );
    // Closed panels on a plain read.
    for (const id of ['counter-panel', 'guidance-panel', 'decline-panel'])
      expect(panelOpen(html, id), id).toBe(false);
  });

  it('shows messages oldest first inside the Messages tab, with the form beneath', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    expectStatus(await message(seller, nid, 'First reply from the seller'), 201);
    expectStatus(await message(seller, nid, 'Second reply from the seller', 'question'), 201);
    const html = (await web.page(WEB.negotiation(nid))).text;
    const messages = between(html, 'data-tab-panel="messages"', 'id="neg-actions"');
    expect(messages).toContain('Take 9.50?');
    expect(messages.indexOf('First reply')).toBeGreaterThan(messages.indexOf('Take 9.50?'));
    expect(messages.indexOf('Second reply')).toBeGreaterThan(messages.indexOf('First reply'));
    expect(messages).toContain('Written by @moonfox, not by the service');
    expect(messages.indexOf('id="message-form"')).toBeGreaterThan(messages.indexOf('Second reply'));
    const terms = between(html, 'data-tab-panel="terms"', 'data-tab-panel="versions"');
    expect(terms).not.toContain('First reply');
    expect(between(html, 'data-tab="messages"')).toContain('<span class="count">3</span>');
  });

  it('re-renders a stale counter open with the typed values, the stale note and the newer row highlighted', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));

    const res = await web.submit(
      WEB.counter(nid),
      bid('9.80', { expected_version: '1', delivery: 'My typed delivery text' }),
    );
    refused(res, 'stale_version');
    const html = res.text;
    expect(html).toContain('data-stale-note="true"');
    expect(html.indexOf('data-stale-note')).toBeLessThan(html.indexOf('id="neg-main"'));
    expect(panelOpen(html, 'counter-panel')).toBe(true);
    const form = between(html, 'id="counter-form"', '</form>');
    expect(form).toContain('value="9.80"');
    expect(form).toContain('My typed delivery text');
    expect(form).toContain('name="expected_version" value="2"');
    expect(panelOpen(html, 'decline-panel')).toBe(false);
    expect(html).toMatch(
      /<tr[^>]*class="highlight"[^>]*data-version-no="2"[^>]*data-stale-version="2"/,
    );
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(2);
  });

  it('shows a refused message in the Messages tab with the typed text, and keeps the panels closed', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const res = await web.submit(`/app/negotiations/${nid}/messages`, {
      kind: 'question',
      body: ' ',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.text).toMatch(/data-error-code="[a-z_]+"/);
    expect(between(res.text, 'role="tablist"', '</div>')).toMatch(
      /data-tab="messages"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-tab="messages"/,
    );
    for (const id of ['counter-panel', 'guidance-panel', 'decline-panel'])
      expect(panelOpen(res.text, id), id).toBe(false);
  });

  it('asks for a confirmation before declining and keeps the reason in the open decline panel', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const res = await web.submit(`/app/negotiations/${nid}/decline`, {
      reason: 'Found it cheaper elsewhere',
    });
    accepted(res);
    expect(res.text).toContain('data-confirm="decline"');
    expect(panelOpen(res.text, 'decline-panel')).toBe(true);
    expect(between(res.text, 'id="decline-form"', '</form>')).toContain(
      'Found it cheaper elsewhere',
    );
    expect(res.text).toContain('name="confirm" value="yes"');
    expect(
      t.row<{ status: string }>('SELECT status FROM negotiations WHERE id = ?', nid)?.status,
    ).toBe('negotiating');

    accepted(
      await web.submit(`/app/negotiations/${nid}/decline`, {
        reason: 'Found it cheaper elsewhere',
        confirm: 'yes',
      }),
    );
    expect(
      t.row<{ status: string }>('SELECT status FROM negotiations WHERE id = ?', nid)?.status,
    ).toBe('no_deal');
  });

  it('opens the guidance answer panel for the member who asked, with the question in a marked box', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    accepted(await web.submit(`/app/negotiations/${nid}/guidance`, { question: 'May I pay 11?' }));
    const html = (await web.page(WEB.negotiation(nid))).text;
    expect(html).toContain('data-status="needs_guidance"');
    expect(html).toContain('data-panel-open="guidance-answer"');
    expect(panelOpen(html, 'guidance-answer')).toBe(true);
    expect(between(html, 'id="guidance-answer"', 'id="answer-form"')).toContain('May I pay 11?');
    expect(html).toContain('id="answer-form"');
  });

  it('answers the poll and every post with a fragment that carries the tab bar and the polling markup', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const poll = await t.request('GET', WEB.negotiation(nid), {
      cookie: `mm_session=${web.token}`,
      headers: { 'HX-Request': 'true' },
    });
    expectStatus(poll, 200);
    expect(poll.text).not.toContain('<html');
    expect(poll.text).toContain('id="neg-tabs"');
    expect(poll.text).toContain('role="tablist"');
    expect(poll.text).toContain('id="neg-main"');
    expect(poll.text).toContain('id="neg-poll"');
    expect(poll.text).toContain('hx-trigger="every 30s"');
    expect(poll.text).toContain('hx-select="#neg-main"');
    // The poll swaps the header and, out of band, the tab bar and tab bodies; never the forms.
    const oob = /hx-select-oob="([^"]+)"/.exec(poll.text)?.[1] ?? '';
    for (const id of oob.split(',')) expect(poll.text, id).toContain(`id="${id.slice(1)}"`);
    expect(oob).not.toContain('message-form');

    const post = await web.submit(`/app/negotiations/${nid}/messages`, {
      kind: 'message',
      body: 'Hello again',
    });
    accepted(post);
    expect(post.text).toContain('id="neg-tabs"');
    expect(post.text).toContain('Hello again');
  });
});

describe('[WEBUX US1] negotiations list tabs', () => {
  it('puts a your-turn item in the first panel, a waiting one in the second and a finished one in the third', async () => {
    const a = await createListing(seller, { title: 'Turn listing' });
    const b = await createListing(seller, { title: 'Waiting listing' });
    const c = await createListing(seller, { title: 'Done listing' });
    const turn = await webOpens(a.id);
    await proposeOk(seller, turn, 1, terms({ amount: '10.00' })); // now the web member's turn
    const waiting = await webOpens(b.id); // the seller's turn
    const done = await webOpens(c.id);
    accepted(
      await web.submit(`/app/negotiations/${done}/decline`, {
        reason: 'No thanks',
        confirm: 'yes',
      }),
    );

    const html = (await web.page('/app/negotiations')).text;
    const list = between(html, 'role="tablist"', '</div>');
    expect(list.match(/role="tab"/g)).toHaveLength(3);
    for (const [tab, count] of [
      ['your-turn', 1],
      ['waiting', 1],
      ['done', 1],
    ] as const) {
      expect(between(list, `data-tab="${tab}"`, '</button>'), tab).toContain(
        `<span class="count">${count}</span>`,
      );
    }
    const yourTurn = between(html, 'data-tab-panel="your-turn"', 'data-tab-panel="waiting"');
    const waitingPanel = between(html, 'data-tab-panel="waiting"', 'data-tab-panel="done"');
    const donePanel = between(html, 'data-tab-panel="done"');
    expect(yourTurn).toContain(`data-negotiation-id="${turn}"`);
    expect(yourTurn).not.toContain(waiting);
    expect(yourTurn).toMatch(/data-status="negotiating"/);
    expect(waitingPanel).toContain(`data-negotiation-id="${waiting}"`);
    expect(waitingPanel).not.toContain(turn);
    expect(donePanel).toContain(`data-negotiation-id="${done}"`);
    expect(donePanel).toContain('data-status="no_deal"');
    expect(donePanel).toContain(`/app/negotiations/${done}`);
  });

  it('shows an empty state without negotiations', async () => {
    const html = (await web.page('/app/negotiations')).text;
    expect(html).toContain('class="empty"');
    expect(html).not.toContain('role="tablist"');
  });
});

describe('[WEBUX US1] home dashboard', () => {
  const stat = (html: string, id: string): { count: number; attention: boolean } => {
    const m = new RegExp(
      `<a class="(stat[^"]*)"[^>]*data-stat="${id}"[^>]*data-count="(\\d+)"`,
    ).exec(html);
    expect(m, `stat ${id}`).not.toBeNull();
    return { count: Number(m?.[2]), attention: (m?.[1] ?? '').includes('attention') };
  };

  it('counts what needs the member and lists the latest negotiations', async () => {
    const empty = (await web.page('/app')).text;
    for (const id of ['your-turn', 'approvals', 'guidance', 'expiring', 'active-listings'])
      expect(stat(empty, id), id).toEqual({ count: 0, attention: false });
    expect(empty).toContain('class="empty"');
    expect(empty).toContain('Welcome, @quietoak');

    const l1 = await createListing(seller, { title: 'One' });
    const l2 = await createListing(seller, { title: 'Two' });
    const l3 = await createListing(seller, { title: 'Three' });
    const turn = await webOpens(l1.id);
    await proposeOk(seller, turn, 1, terms({ amount: '10.00' })); // your turn
    const provisional = await webProvisional(l2.id); // approval waiting
    const guided = await webOpens(l3.id);
    accepted(await web.submit(`/app/negotiations/${guided}/guidance`, { question: 'Go higher?' }));
    // The web member's own listing: one active, one paused.
    for (const title of ['Mine active', 'Mine paused'])
      accepted(
        await web.submit('/app/listings', {
          side: 'offer',
          kind: 'product',
          title,
          description: 'd',
          tags: 'x',
          price_amount: '5.00',
          currency: 'USD',
          availability: '1',
          link_url: '',
        }),
      );
    const paused = t.row<{ id: string }>(
      "SELECT id FROM listings WHERE owner_member_id = ? AND title = 'Mine paused'",
      web.memberId,
    )?.id as string;
    expectStatus(await web.submit(`/app/listings/${paused}`, { status: 'paused' }), 200);

    const checkins = (): unknown =>
      t.rows(
        'SELECT last_checkin_at, previous_checkin_at FROM credentials WHERE id = ?',
        web.credentialId,
      );
    const checkinBefore = checkins();
    const html = (await web.page('/app')).text;
    expect(stat(html, 'your-turn')).toEqual({ count: 1, attention: true });
    expect(stat(html, 'approvals')).toEqual({ count: 1, attention: true });
    expect(stat(html, 'guidance')).toEqual({ count: 1, attention: true });
    expect(stat(html, 'expiring')).toEqual({ count: 0, attention: false });
    expect(stat(html, 'active-listings').count).toBe(1);
    for (const id of [turn, provisional, guided])
      expect(html, id).toContain(`data-negotiation-id="${id}"`);
    expect(html).toContain('>Browse<');
    expect(html).toContain('>New listing<');
    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*data-nav="home"/);
    // Reads only: the dashboard rotates no check-in time.
    expect(checkins()).toEqual(checkinBefore);
  });

  it('counts a negotiation whose deadline is within 24 hours as expiring, and nothing finished', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    t.sqlite
      .prepare('UPDATE negotiations SET deadline_at = ? WHERE id = ?')
      .run(t.clock.now() + 6 * HOUR, nid);
    const html = (await web.page('/app')).text;
    expect(stat(html, 'expiring')).toEqual({ count: 1, attention: true });
    expect(html).toContain(`data-negotiation-id="${nid}"`);
  });

  it('shows at most five negotiations', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const l = await createListing(seller, { title: `Item ${i}` });
      ids.push(await webOpens(l.id));
    }
    const html = (await web.page('/app')).text;
    expect(html.match(/data-negotiation-id="/g)).toHaveLength(5);
  });
});
