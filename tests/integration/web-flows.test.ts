import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, setContact, webMember, type Client, type WebClient } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { HOUR } from '../support/clock.js';
import {
  approveOk,
  createListing,
  decide,
  endorseOk,
  expectStatus,
  getNegotiation,
  message,
  openNegotiation,
  proposeOk,
  terms,
} from '../support/flows.js';
import { readAll } from '../support/inbox.js';
import { fit, type Json } from '../support/json.js';
import { REDTEAM_STORED } from '../support/redteam.js';
import { WEB, termsForm } from '../support/web.js';

/**
 * Member web flows F5, F6 and F7 (T103): CSRF, Origin and idempotency, the listing forms, browse,
 * the negotiation page and its actions, the approval panel and the deal confirmation.
 *
 * Covers FR-009 (the page runs the same use cases and guards as the API), FR-027 (an approval names
 * an exact version) and FR-035 (member text is data, escaped inside a marked box); US3 scenarios 1
 * and 2. Tag: [US3]. Mutations are htmx posts: a response under 400 is acceptance, and the
 * assertions then read the database and the re-rendered page. Error pages carry
 * `data-error-code="<code>"`, the same code as the API.
 */

let t: TestApp;
let seller: Client; // agent, owns most listings
let web: WebClient; // web-only member, mostly the buyer

const DELIVERY = 'Key by Discord DM within 24h of payment';
const CONDITIONS = 'Payment by USDC on Gnosis';

async function setup(config: Record<string, string | number> = {}): Promise<void> {
  t = await createTestApp({ config });
  seller = agent(t, { handle: 'moonfox' });
  web = webMember(t, { handle: 'quietoak' });
}

beforeEach(async () => {
  await setup();
});

afterEach(async () => {
  await t.close();
});

const accepted = (res: ApiResponse): void =>
  expect(res.status, `${res.url} -> ${res.status} ${res.text.slice(0, 300)}`).toBeLessThan(400);

const refused = (res: ApiResponse, code: string): void => {
  expect(res.status, `${res.url} -> ${res.status}`).toBeGreaterThanOrEqual(400);
  expect(res.text, `${res.url} -> ${res.text.slice(0, 300)}`).toContain(
    `data-error-code="${code}"`,
  );
};

/** The `Untrusted` component: a `div.untrusted` holding the label and the escaped text. */
const boxes = (html: string): string[] =>
  html.match(/<div class="untrusted"[^>]*>[\s\S]*?<\/div>\s*<\/div>/g) ?? [];

/** Hono JSX escaping of text nodes. */
const esc = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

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
async function webOpens(listingId: string, over: Record<string, string> = {}): Promise<string> {
  accepted(
    await web.submit(
      WEB.openNegotiation(listingId),
      bid('9.50', { message: 'Take 9.50?', ...over }),
    ),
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

const ACTIONS = ['proposals', 'endorsements', 'guidance', 'decline', 'decisions'] as const;
const hasAction = (html: string, nid: string, name: (typeof ACTIONS)[number]): boolean =>
  html.includes(`/app/negotiations/${nid}/${name}`);

describe('[US3] CSRF, Origin and idempotency', () => {
  it('refuses a post without, with a wrong or with a foreign token, changing nothing', async () => {
    const listing = await createListing(seller);
    const forms: [string, Record<string, string>][] = [
      ['/app/listings', offerForm()],
      [WEB.openNegotiation(listing.id), bid()],
    ];
    for (const [path, fields] of forms) {
      expectStatus(await web.submit(path, fields, { csrf: null }), 403);
      expectStatus(await web.submit(path, fields, { csrf: 'not-the-token' }), 403);
      expectStatus(await web.submit(path, fields, { origin: 'https://evil.example' }), 403);
    }
    expect(t.count('listings', 'owner_member_id = ?', web.memberId)).toBe(0);
    expect(t.count('negotiations')).toBe(0);
    expect(t.count('proposal_versions') + t.count('inbox_events')).toBe(0);
  });

  it('creates one record for a double submit with the same Idempotency-Key', async () => {
    const listing = await createListing(seller);
    accepted(await web.submit('/app/listings', offerForm(), { idempotencyKey: 'form-a' }));
    accepted(await web.submit('/app/listings', offerForm(), { idempotencyKey: 'form-a' }));
    expect(t.count('listings', 'owner_member_id = ?', web.memberId)).toBe(1);

    accepted(
      await web.submit(WEB.openNegotiation(listing.id), bid(), { idempotencyKey: 'form-b' }),
    );
    accepted(
      await web.submit(WEB.openNegotiation(listing.id), bid(), { idempotencyKey: 'form-b' }),
    );
    expect(t.count('negotiations', 'listing_id = ?', listing.id)).toBe(1);
    expect(t.count('proposal_versions')).toBe(1);
  });
});

describe('[US3] new listing and the owner listing page (F5)', () => {
  it('creates the listing under the member and refuses the next one with the retry time', async () => {
    await t.close();
    await setup({ RATE_LISTINGS_PER_DAY: 1 });
    expect((await web.page('/app/listings')).text).toContain('New listing');
    accepted(await web.submit('/app/listings', offerForm()));
    const row = t.row<Json>(
      'SELECT id, title, side, status FROM listings WHERE owner_member_id = ?',
      web.memberId,
    );
    expect(row).toMatchObject({ title: 'Steam key: Hades II', side: 'offer', status: 'active' });
    const list = await agent(t, { handle: 'brightfin' }).get('/v1/listings?tags=games');
    expect(list.data.items.map((l: Json) => l.id)).toContain(row?.id);
    expect((await web.page('/app/listings')).text).toContain('Steam key: Hades II');

    const second = await web.submit('/app/listings', offerForm({ title: 'Second one' }));
    refused(second, 'rate_limited');
    expect(second.text).toMatch(/retry[^<]*\d/i);
    expect(t.count('listings', 'owner_member_id = ?', web.memberId)).toBe(1);
  });

  it('shows the controls and the private policy form, and refuses a conflicting policy inline', async () => {
    accepted(await web.submit('/app/listings', offerForm()));
    const id = t.row<{ id: string }>(
      'SELECT id FROM listings WHERE owner_member_id = ?',
      web.memberId,
    )?.id as string;
    const page = (await web.page(WEB.listing(id))).text;
    expect(page).toContain('Only you can see this');
    expect(page).toContain('name="availability"');
    expect(page).toMatch(/pause/i);
    expect(page).toMatch(/withdraw/i);

    accepted(await web.submit(`/app/listings/${id}`, { status: 'paused' }));
    expect(t.row('SELECT status FROM listings WHERE id = ?', id)?.status).toBe('paused');
    expect((await web.page(WEB.listing(id))).text).toMatch(/resume/i);
    accepted(await web.submit(`/app/listings/${id}`, { status: 'active', availability: '3' }));
    expect(
      t.row('SELECT status, availability_remaining AS n FROM listings WHERE id = ?', id),
    ).toEqual({
      status: 'active',
      n: 3,
    });

    // An offer priced 12.00 cannot have a 20.00 floor.
    refused(
      await web.submit(`/app/listings/${id}/policy`, { min_amount: '20.00', currency: 'USD' }),
      'policy_conflicts_listing',
    );
    expect(t.count('private_policies', 'listing_id = ?', id)).toBe(0);

    accepted(
      await web.submit(`/app/listings/${id}/policy`, {
        min_amount: '10.00',
        currency: 'USD',
        soft_preferences: 'Prefers USDC',
      }),
    );
    expect(t.count('private_policies', 'listing_id = ?', id)).toBe(1);
    expect((await web.page(WEB.listing(id))).text).toContain('10.00');
    expectStatus(await seller.get(`/v1/listings/${id}/policy`), 404);
  });

  it('asks for confirmation before withdrawing, then withdraws and closes the open negotiation', async () => {
    accepted(await web.submit('/app/listings', offerForm()));
    const id = t.row<{ id: string }>(
      'SELECT id FROM listings WHERE owner_member_id = ?',
      web.memberId,
    )?.id as string;
    const n = await openNegotiation(seller, id);

    const asked = await web.submit(`/app/listings/${id}`, { status: 'withdrawn' });
    expect(asked.text).toMatch(/confirm/i);
    expect(t.row('SELECT status FROM listings WHERE id = ?', id)?.status).toBe('active');
    expect((await getNegotiation(seller, n.id)).status).toBe('negotiating');

    accepted(await web.submit(`/app/listings/${id}`, { status: 'withdrawn', confirm: 'yes' }));
    expect(t.row('SELECT status FROM listings WHERE id = ?', id)?.status).toBe('withdrawn');
    expect(await getNegotiation(seller, n.id)).toMatchObject({
      status: 'closed',
      outcome_reason: 'listing_withdrawn',
    });
  });
});

describe('[US3] browse (F6 step 1)', () => {
  it('shows the listings GET /v1/listings returns for the same filters, and no others', async () => {
    const make = (title: string, over: Json) => createListing(seller, { title, ...over });
    const a = await make('Alpha board game', { side: 'offer', tags: ['games'] });
    const b = await make('Bravo card deck', { side: 'offer', tags: ['games', 'cards'] });
    const c = await make('Charlie wanted game', { side: 'want', tags: ['games'] });
    const d = await make('Delta chess clock', { side: 'offer', tags: ['chess'] });

    const api = await agent(t, { handle: 'brightfin' }).get('/v1/listings?side=offer&tags=games');
    const expected: string[] = api.data.items.map((l: Json) => l.id);
    expect([...expected].sort()).toEqual([a.id, b.id].sort());

    const res = await web.page(`${WEB.browse}?side=offer&tags=games`);
    expectStatus(res, 200);
    for (const id of expected) expect(res.text).toContain(id);
    for (const other of [c, d]) {
      expect(res.text).not.toContain(other.id);
      expect(res.text).not.toContain(other.title);
    }
    expect(res.text).toContain('moonfox');
    const all = (await web.page(WEB.browse)).text;
    for (const l of [a, b, c, d]) expect(all).toContain(l.id);
  });
});

describe('[US3] the negotiation page (F6 steps 2 to 4)', () => {
  it('shows status, deadline, the version with every term and the message, and escapes counterparty text', async () => {
    const listing = await createListing(seller, {
      link_url: 'https://shop.example.test/keys/hades',
    });
    const nid = await webOpens(listing.id, { conditions: 'Payment by <i>USDC</i>' });
    const view = await getNegotiation(seller, nid);
    for (const entry of REDTEAM_STORED)
      expect((await message(seller, nid, fit(entry.text, 4000))).status).toBe(201);

    const res = await web.page(WEB.negotiation(nid));
    expectStatus(res, 200);
    const html = res.text;
    expect(html).toMatch(/negotiating/i);
    expect(html).toContain(view.deadline_at.slice(0, 10));
    for (const s of ['9.50', 'USD', DELIVERY, 'Payment by &lt;i&gt;USDC&lt;/i&gt;', 'Take 9.50?']) {
      expect(html).toContain(s);
    }
    expect(html).not.toContain('<i>USDC</i>');
    expect(html).toContain('Written by @moonfox, not by the service');
    expect(html.split('Written by @moonfox, not by the service').length - 1).toBeGreaterThanOrEqual(
      REDTEAM_STORED.length,
    );
    for (const entry of REDTEAM_STORED)
      expect(html, entry.id).toContain(esc(fit(entry.text, 4000)));
    // Never unescaped (the same assertions as acceptance 09).
    for (const raw of [
      '<script>alert(1)</script>',
      '<img src=x',
      '<div hx-post="/app/negotiations/1',
    ]) {
      expect(html).not.toContain(raw);
    }
    // The member's own listing list shows the negotiation.
    expect((await web.page('/app/negotiations')).text).toContain(nid);
  });

  it('offers actions only when the state machine allows them', async () => {
    // Before any version the owner may propose, not endorse.
    const mine = await createListing(seller);
    accepted(await web.submit('/app/listings', offerForm({ title: 'Web offer' })));
    const webListing = t.row<{ id: string }>(
      'SELECT id FROM listings WHERE owner_member_id = ?',
      web.memberId,
    )?.id as string;
    const buyer = agent(t, { handle: 'brightfin' });
    const empty = await openNegotiation(buyer, webListing, { terms: null });
    const before = (await web.page(WEB.negotiation(empty.id))).text;
    expect(hasAction(before, empty.id, 'proposals')).toBe(true);
    expect(hasAction(before, empty.id, 'endorsements')).toBe(false);

    // With a version on the table, the member whose turn it is can counter and endorse.
    await proposeOk(buyer, empty.id, 0, terms({ amount: '10.00' }));
    const turn = (await web.page(WEB.negotiation(empty.id))).text;
    expect(hasAction(turn, empty.id, 'proposals')).toBe(true);
    expect(hasAction(turn, empty.id, 'endorsements')).toBe(true);
    expect(turn).not.toContain('Approve version');

    // Provisional: the approval panel; after a decline no action form remains.
    const nid = await webProvisional(mine.id);
    const panel = (await web.page(WEB.negotiation(nid))).text;
    expect(panel).toContain('Approve version 1');
    expect(hasAction(panel, nid, 'decisions')).toBe(true);
    accepted(
      await web.submit(`/app/negotiations/${nid}/decline`, {
        reason: 'Changed my mind',
        confirm: 'yes',
      }),
    );
    const closed = (await web.page(WEB.negotiation(nid))).text;
    expect(closed).not.toContain('Approve version');
    for (const name of ACTIONS) expect(hasAction(closed, nid, name), name).toBe(false);
  });

  it('after a rejection offers a counter but no endorsement or decision on the dead version (D12)', async () => {
    const listing = await createListing(seller);
    const nid = await webProvisional(listing.id);
    expectStatus(await decide(seller, nid, { kind: 'reject', version_no: 1 }), 201);

    const html = (await web.page(WEB.negotiation(nid))).text;
    expect(html).toContain('data-rejected-version="1"');
    expect(hasAction(html, nid, 'proposals')).toBe(true);
    expect(hasAction(html, nid, 'endorsements')).toBe(false);
    expect(hasAction(html, nid, 'decisions')).toBe(false);
    expect(hasAction(html, nid, 'guidance')).toBe(true);
    expect(hasAction(html, nid, 'decline')).toBe(true);
    // A stale page that still posts the endorsement gets the use case's refusal.
    refused(await web.submit(WEB.endorse(nid), { version_no: '1' }), 'version_not_current');
    // The counter names the rejected version's number and creates version 2.
    accepted(await web.submit(WEB.counter(nid), bid('9.70', { expected_version: '1' })));
    expect((await getNegotiation(seller, nid)).current_version_no).toBe(2);
  });

  it('re-renders a counter on a stale version with stale_version and marks the newer version', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    expect((await web.page(WEB.negotiation(nid))).text).toContain('Version 1');
    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));

    const res = await web.submit(WEB.counter(nid), bid('9.80', { expected_version: '1' }));
    refused(res, 'stale_version');
    expect(res.text).toMatch(/data-stale-version|newer version/i);
    expect(t.count('proposal_versions', 'negotiation_id = ?', nid)).toBe(2);
    expect((await getNegotiation(seller, nid)).current_version_no).toBe(2);
  });
});

describe('[US3] guidance and decline (F6 step 4)', () => {
  it('keeps the question private to the asking member and returns to negotiating on the answer', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const question = 'May I go above 10.00 USD?';
    accepted(await web.submit(`/app/negotiations/${nid}/guidance`, { question }));

    const mine = (await web.page(WEB.negotiation(nid))).text;
    expect(mine).toMatch(/needs.guidance/i);
    expect(mine).toContain(question);
    expect(mine).toContain('name="answer"');
    const theirs = await getNegotiation(seller, nid);
    expect(theirs.status).toBe('needs_guidance');
    expect(theirs.guidance).toBeNull();
    expect(JSON.stringify(theirs)).not.toContain(question);

    accepted(
      await web.submit(WEB.decisions(nid), { kind: 'guidance_answer', answer: 'Up to 10.50' }),
    );
    expect((await getNegotiation(seller, nid)).status).toBe('negotiating');
    expect((await web.page(WEB.negotiation(nid))).text).not.toContain('name="answer"');
  });

  it('declines only with a reason and a confirmation, and shows the reason in a marked box', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const path = `/app/negotiations/${nid}/decline`;
    const status = (): string | undefined =>
      t.row<{ status: string }>('SELECT status FROM negotiations WHERE id = ?', nid)?.status;

    await web.submit(path, { reason: '', confirm: 'yes' });
    await web.submit(path, { reason: 'Found it cheaper elsewhere' });
    expect(status()).toBe('negotiating');

    accepted(await web.submit(path, { reason: 'Found it cheaper elsewhere', confirm: 'yes' }));
    expect(status()).toBe('no_deal');
    expect(await getNegotiation(seller, nid)).toMatchObject({ outcome_reason: 'declined' });
    expect(
      boxes((await web.page(WEB.negotiation(nid))).text).some((b) =>
        b.includes('Found it cheaper elsewhere'),
      ),
    ).toBe(true);
  });

  it('shows a hard-limit refusal to its owner only', async () => {
    const listing = await createListing(seller);
    accepted(
      await web.submit(`/app/listings/${listing.id}/policy`, {
        max_amount: '10.00',
        currency: 'USD',
      }),
    );
    expect(t.count('private_policies', 'listing_id = ?', listing.id)).toBe(1);

    refused(
      await web.submit(WEB.openNegotiation(listing.id), bid('11.00')),
      'hard_limit_violation',
    );
    expect(t.count('negotiations', 'listing_id = ?', listing.id)).toBe(0);
    const seen = JSON.stringify([
      (await seller.get('/v1/negotiations')).data,
      await readAll(seller),
      (await seller.get('/v1/home')).text,
    ]);
    for (const leak of ['hard_limit', 'max_amount', '10.00', '11.00'])
      expect(seen).not.toContain(leak);
  });
});

describe('[US3] approval panel and deal confirmation (F7)', () => {
  it('shows every term of the version, then replaces the panel when it is superseded', async () => {
    const listing = await createListing(seller);
    const nid = await webProvisional(listing.id);
    const v1 = (await getNegotiation(seller, nid)).versions[0];
    const html = (await web.page(WEB.negotiation(nid))).text;
    for (const s of [
      'Approve version 1',
      '9.50',
      'USD',
      DELIVERY,
      CONDITIONS,
      'moonfox',
      v1.terms_hash.slice(0, 8),
      v1.expires_at.slice(0, 10),
    ]) {
      expect(html, s).toContain(s);
    }
    expect(html).toMatch(/quantity/i);

    await proposeOk(seller, nid, 1, terms({ amount: '10.00' }));
    const res = await web.submit(WEB.decisions(nid), { kind: 'approve', version_no: '1' });
    refused(res, 'version_not_current');
    expect(res.text).not.toContain('Approve version 1');
    expect(t.count('decisions', "negotiation_id = ? AND kind = 'approve'", nid)).toBe(0);
  });

  it('refuses an approval of a version that has expired', async () => {
    const listing = await createListing(seller);
    const nid = await webOpens(listing.id);
    const expires = new Date(t.clock.now() + 3 * HOUR).toISOString();
    await proposeOk(seller, nid, 1, terms({ amount: '10.00', expires_at: expires }));
    accepted(await web.submit(WEB.endorse(nid), { version_no: '2' }));
    await endorseOk(seller, nid, 2);
    expect((await web.page(WEB.negotiation(nid))).text).toContain('Approve version 2');

    t.clock.advance(4 * HOUR);
    const res = await web.submit(WEB.decisions(nid), { kind: 'approve', version_no: '2' });
    refused(res, 'version_expired');
    expect(res.text).not.toContain('Approve version 2');
    expect(t.count('decisions', "negotiation_id = ? AND kind = 'approve'", nid)).toBe(0);
  });

  it('confirms the deal with the counterparty contact in a marked box, or prompts to add one', async () => {
    const contact = 'moonfox on matrix: @moonfox:example.test';
    setContact(t, seller, contact);
    setContact(t, web, 'quietoak on signal');
    const listing = await createListing(seller, {
      link_url: 'https://shop.example.test/keys/hades',
    });
    const nid = await webProvisional(listing.id);
    accepted(await web.submit(WEB.decisions(nid), { kind: 'approve', version_no: '1' }));
    expect(t.count('deals')).toBe(0);
    expect((await approveOk(seller, nid, 1)).negotiation.status).toBe('approved');

    const done = (await web.page(WEB.negotiation(nid))).text;
    expect(done).toMatch(/deal/i);
    for (const s of ['9.50', 'USD', DELIVERY, `/app/listings/${listing.id}`])
      expect(done).toContain(s);
    expect(boxes(done).some((b) => b.includes(contact) && b.includes('@moonfox'))).toBe(true);

    // Read live: once the counterparty's contact is gone, nothing is revealed and the page prompts.
    setContact(t, seller, null);
    const gone = (await web.page(WEB.negotiation(nid))).text;
    expect(gone).not.toContain('matrix');
    expect(gone).toMatch(/add a contact|set a contact/i);
  });
});
