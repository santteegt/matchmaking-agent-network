import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agent, type Client } from '../support/actors.js';
import { createTestApp, type ApiResponse, type TestApp } from '../support/app.js';
import { MINUTE } from '../support/clock.js';
import {
  approveOk,
  createListing,
  expectStatus,
  getListing,
  getNegotiation,
  listingBody,
  message,
  openNegotiation,
  propose,
  proposeOk,
  reachProvisional,
  terms,
} from '../support/flows.js';
import { ofKind, readAll } from '../support/inbox.js';
import { countInsideUntrusted, findOutsideUntrusted, type Json } from '../support/json.js';

/**
 * Listings (T043): create, validate, search, edit, pause, restock, withdraw.
 *
 * Covers FR-010, FR-011, FR-014, FR-015 and state machine row T20 (data-model "listings").
 * Tag: [US1].
 */

let t: TestApp;
let seller: Client;
let buyer: Client;

beforeEach(async () => {
  t = await createTestApp();
  seller = agent(t, { handle: 'moonfox' });
  buyer = agent(t, { handle: 'quietoak' });
});

afterEach(async () => {
  await t.close();
});

const sortedIds = (res: ApiResponse): string[] =>
  res.data.items.map((l: Json) => l.id as string).sort();
const sorted = (ids: string[]): string[] => [...ids].sort();

async function patch(c: Client, id: string, body: Json): Promise<ApiResponse> {
  return c.patch(`/v1/listings/${id}`, body);
}

describe('[US1] creating listings', () => {
  const combos = [
    { side: 'offer', kind: 'product' },
    { side: 'offer', kind: 'service' },
    { side: 'want', kind: 'product' },
    { side: 'want', kind: 'service' },
  ] as const;

  it.each(combos)('creates a $side $kind listing as active, owned by the caller', async (combo) => {
    const res = await seller.post(
      '/v1/listings',
      listingBody({
        ...combo,
        title: 'Hades II steam key',
        description: 'Unused key, region free.',
        price_note: 'per key, negotiable',
        availability: combo.kind === 'service' ? null : 3,
        link_url: 'https://shop.example.test/hades',
      }),
    );
    expectStatus(res, 201);
    expect(res.data).toMatchObject({
      owner_handle: 'moonfox',
      side: combo.side,
      kind: combo.kind,
      status: 'active',
      on_behalf_of: null,
      tags: ['games', 'digital'],
      price: { amount: '12.00', currency: 'USD' },
      availability: combo.kind === 'service' ? null : 3,
      link_url: 'https://shop.example.test/hades',
    });
    expect(res.data.id).toBeTypeOf('string');
    expect(res.data.created_at).toBeTypeOf('string');
    expect(t.count('listings', 'id = ?', res.data.id)).toBe(1);
  });

  it('returns title, description and price note only inside untrusted, next to author_handle', async () => {
    const res = await seller.post(
      '/v1/listings',
      listingBody({
        title: 'Distinct-title-7731',
        description: 'Distinct-description-7731',
        price_note: 'Distinct-note-7731',
      }),
    );
    expectStatus(res, 201);
    expect(res.data.untrusted).toEqual({
      author_handle: 'moonfox',
      title: 'Distinct-title-7731',
      description: 'Distinct-description-7731',
      price_note: 'Distinct-note-7731',
    });
    for (const needle of [
      'Distinct-title-7731',
      'Distinct-description-7731',
      'Distinct-note-7731',
    ]) {
      expect(countInsideUntrusted(res.data, needle)).toBe(1);
      expect(findOutsideUntrusted(res.data, needle)).toEqual([]);
    }
    // Reads and searches keep the same shape.
    const read = await getListing(buyer, res.data.id);
    const search = await buyer.get('/v1/listings');
    expectStatus(search, 200);
    for (const body of [read, search.data]) {
      expect(findOutsideUntrusted(body, 'Distinct-title-7731')).toEqual([]);
      expect(findOutsideUntrusted(body, 'Distinct-description-7731')).toEqual([]);
      expect(findOutsideUntrusted(body, 'Distinct-note-7731')).toEqual([]);
    }
  });

  it('accepts a listing without a price (make an offer) and keeps amounts as sent', async () => {
    const unpriced = await createListing(seller, { price: undefined, side: 'want' });
    expect(unpriced.price ?? null).toBeNull();
    const priced = await createListing(seller, { price: { amount: '7.5', currency: 'EUR' } });
    expect(priced.price).toEqual({ amount: '7.5', currency: 'EUR' });
  });

  it('any member of the community can read a listing; an unknown id is 404', async () => {
    const listing = await createListing(seller);
    const read = await buyer.get(`/v1/listings/${listing.id}`);
    expectStatus(read, 200);
    expect(read.data).toMatchObject({ id: listing.id, owner_handle: 'moonfox', status: 'active' });
    expectStatus(await buyer.get('/v1/listings/01ZZZZZZZZZZZZZZZZZZZZZZZZ'), 404, 'not_found');
  });
});

describe('[US1] listing validation and access', () => {
  const longTitle = 'x'.repeat(121);
  const invalid: [string, Json][] = [
    ['a tag outside the pattern', { tags: ['games', 'Bad Tag'] }],
    ['more than 10 tags', { tags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) }],
    ['a title over 120 characters', { title: longTitle }],
    ['a non-https link_url', { link_url: 'http://x.test' }],
    ['a price without currency', { price: { amount: '5' } }],
    ['a negative availability', { availability: -1 }],
  ];

  it('accepts the boundary values (positive control)', async () => {
    const res = await seller.post(
      '/v1/listings',
      listingBody({
        tags: Array.from({ length: 10 }, (_, i) => `tag-${i}`),
        title: 'x'.repeat(120),
        link_url: 'https://x.test',
        availability: 0,
      }),
    );
    expectStatus(res, 201);
  });

  it.each(invalid)('rejects %s on create with 422 validation_failed', async (_name, over) => {
    const before = t.count('listings');
    const res = await seller.post('/v1/listings', listingBody(over));
    expectStatus(res, 422, 'validation_failed');
    expect(t.count('listings')).toBe(before);
  });

  const invalidPatch: [string, Json][] = [
    ['a tag outside the pattern', { tags: ['Bad Tag'] }],
    ['more than 10 tags', { tags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) }],
    ['a title over 120 characters', { title: longTitle }],
    ['a non-https link_url', { link_url: 'http://x.test' }],
    ['a price without currency', { price: { amount: '5' } }],
    ['a negative availability', { availability: -1 }],
    ['an attempt to change side', { side: 'want' }],
    ['an attempt to change kind', { kind: 'service' }],
  ];

  it.each(invalidPatch)('rejects %s on PATCH with 422 validation_failed', async (_name, body) => {
    const listing = await createListing(seller);
    expectStatus(await patch(seller, listing.id, { title: 'Renamed' }), 200);
    const res = await patch(seller, listing.id, body);
    expectStatus(res, 422, 'validation_failed');
    const after = await getListing(seller, listing.id);
    expect(after).toMatchObject({ side: 'offer', kind: 'product', tags: ['games', 'digital'] });
    expect(after.untrusted.title).toBe('Renamed');
  });

  it('a credential without listings:write cannot create or edit (403 insufficient_scope)', async () => {
    const reader = agent(t, { handle: 'readonly', scopes: ['read'] });
    const listing = await createListing(seller);
    // Positive control: reads work.
    expectStatus(await reader.get('/v1/listings'), 200);
    expectStatus(await reader.get(`/v1/listings/${listing.id}`), 200);
    expectStatus(await reader.post('/v1/listings', listingBody()), 403, 'insufficient_scope');
    expectStatus(await patch(reader, listing.id, { title: 'x' }), 403, 'insufficient_scope');
    expect(t.count('listings')).toBe(1);
  });

  it('requests without a credential are 401 unauthorized', async () => {
    expectStatus(
      await t.request('POST', '/v1/listings', { body: listingBody(), idempotencyKey: 'x' }),
      401,
      'unauthorized',
    );
    expectStatus(await t.request('GET', '/v1/listings'), 401, 'unauthorized');
    expect(t.count('listings')).toBe(0);
  });
});

describe('[US1] searching listings', () => {
  interface Catalog {
    A: string; // offer product, games+digital, 12.00 USD, availability 1 (seller)
    B: string; // offer service, games+review, 9.00 USD, unlimited (seller)
    C: string; // want product, games, 10.00 USD, unlimited (buyer)
    D: string; // offer product, music, 100.00 EUR, availability 5 (seller)
    E: string; // want service, no tags, no price, unlimited (buyer)
  }
  let cat: Catalog;

  beforeEach(async () => {
    const a = await createListing(seller, {
      side: 'offer',
      kind: 'product',
      title: 'A',
      tags: ['games', 'digital'],
      price: { amount: '12.00', currency: 'USD' },
      availability: 1,
    });
    const b = await createListing(seller, {
      side: 'offer',
      kind: 'service',
      title: 'B',
      tags: ['games', 'review'],
      price: { amount: '9.00', currency: 'USD' },
      availability: null,
    });
    const c = await createListing(buyer, {
      side: 'want',
      kind: 'product',
      title: 'C',
      tags: ['games'],
      price: { amount: '10.00', currency: 'USD' },
      availability: null,
    });
    const d = await createListing(seller, {
      side: 'offer',
      kind: 'product',
      title: 'D',
      tags: ['music'],
      price: { amount: '100.00', currency: 'EUR' },
      availability: 5,
    });
    const e = await createListing(buyer, {
      side: 'want',
      kind: 'service',
      title: 'E',
      tags: [],
      price: undefined,
      availability: null,
    });
    cat = { A: a.id, B: b.id, C: c.id, D: d.id, E: e.id };
  });

  const search = async (query = '', who: Client = buyer): Promise<string[]> => {
    const res = await who.get(`/v1/listings${query}`);
    expectStatus(res, 200);
    return sortedIds(res);
  };

  it('returns every listing of the community without filters', async () => {
    const res = await buyer.get('/v1/listings');
    expectStatus(res, 200);
    expect(res.data.next_cursor ?? null).toBeNull();
    expect(sortedIds(res)).toEqual(sorted(Object.values(cat)));
  });

  it('filters by side and by kind', async () => {
    expect(await search('?side=offer')).toEqual(sorted([cat.A, cat.B, cat.D]));
    expect(await search('?side=want')).toEqual(sorted([cat.C, cat.E]));
    expect(await search('?kind=service')).toEqual(sorted([cat.B, cat.E]));
    expect(await search('?side=offer&kind=product')).toEqual(sorted([cat.A, cat.D]));
  });

  it('filters by tags: a listing must carry all of them', async () => {
    expect(await search('?tags=games')).toEqual(sorted([cat.A, cat.B, cat.C]));
    expect(await search('?tags=games,digital')).toEqual([cat.A]);
    expect(await search('?tags=digital,games')).toEqual([cat.A]);
    expect(await search('?tags=games,music')).toEqual([]);
  });

  it('filters by min and max numerically and excludes listings without a price', async () => {
    // '9.00' sorts after '10.00' as text; the filter must compare numbers.
    expect(await search('?min=10')).toEqual(sorted([cat.A, cat.C, cat.D]));
    expect(await search('?max=10')).toEqual(sorted([cat.B, cat.C]));
    expect(await search('?min=10&max=12')).toEqual(sorted([cat.A, cat.C]));
    expect(await search('?min=9&max=9')).toEqual([cat.B]);
    expect(await search('?min=0')).not.toContain(cat.E);
    expect(await search('?max=1000')).not.toContain(cat.E);
  });

  it('filters by currency and combines it with the price range', async () => {
    expect(await search('?currency=EUR')).toEqual([cat.D]);
    expect(await search('?currency=USD')).toEqual(sorted([cat.A, cat.B, cat.C]));
    expect(await search('?currency=USD&min=10')).toEqual(sorted([cat.A, cat.C]));
  });

  it('filters mine=true to the caller own listings', async () => {
    expect(await search('?mine=true', seller)).toEqual(sorted([cat.A, cat.B, cat.D]));
    expect(await search('?mine=true', buyer)).toEqual(sorted([cat.C, cat.E]));
    expect(await search('?mine=true&side=offer', seller)).toEqual(sorted([cat.A, cat.B, cat.D]));
    expect(await search('?mine=true&side=want', seller)).toEqual([]);
  });

  it('available=true keeps active listings whose availability is unlimited or above zero', async () => {
    const zero = await createListing(seller, { title: 'Zero stock', availability: 0 });
    const paused = await createListing(seller, { title: 'Paused one', availability: 4 });
    expectStatus(await patch(seller, paused.id, { status: 'paused' }), 200);

    // Positive control: without the filter both appear.
    expect(await search()).toEqual(expect.arrayContaining([zero.id, paused.id]));
    const available = await search('?available=true');
    expect(available).toEqual(sorted(Object.values(cat)));
    expect(available).not.toContain(zero.id);
    expect(available).not.toContain(paused.id);
  });

  it('pages with a cursor: every listing appears exactly once across pages', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await buyer.get(`/v1/listings${q}`);
      expectStatus(res, 200);
      expect(res.data.items.length).toBeLessThanOrEqual(2);
      seen.push(...res.data.items.map((l: Json) => l.id as string));
      cursor = res.data.next_cursor ?? null;
      pages += 1;
      expect(pages).toBeLessThan(10);
    } while (cursor !== null);
    expect(pages).toBeGreaterThanOrEqual(3);
    expect(new Set(seen).size).toBe(seen.length);
    expect(sorted(seen)).toEqual(sorted(Object.values(cat)));
  });

  it('caps limit at 50: 50 is accepted, 51 is 422 validation_failed', async () => {
    expectStatus(await buyer.get('/v1/listings?limit=50'), 200);
    expectStatus(await buyer.get('/v1/listings?limit=51'), 422, 'validation_failed');
  });
});

describe('[US1] editing a listing', () => {
  it('the owner edits title, description, price, tags, availability and link', async () => {
    const listing = await createListing(seller);
    const res = await patch(seller, listing.id, {
      title: 'New title',
      description: 'New description',
      price_note: 'now per bundle',
      price: { amount: '8.00', currency: 'USD' },
      tags: ['bundle'],
      availability: 4,
      link_url: 'https://shop.example.test/new',
    });
    expectStatus(res, 200);
    expect(res.data).toMatchObject({
      id: listing.id,
      status: 'active',
      price: { amount: '8.00', currency: 'USD' },
      tags: ['bundle'],
      availability: 4,
      link_url: 'https://shop.example.test/new',
    });
    expect(res.data.untrusted).toMatchObject({
      author_handle: 'moonfox',
      title: 'New title',
      description: 'New description',
      price_note: 'now per bundle',
    });
    expect(findOutsideUntrusted(res.data, 'New title')).toEqual([]);
    expect(await getListing(buyer, listing.id)).toMatchObject({ availability: 4 });
  });

  it('a non-owner gets 404 not_found and the listing is unchanged', async () => {
    const listing = await createListing(seller);
    // Positive control: the owner can edit.
    expectStatus(await patch(seller, listing.id, { title: 'Owner edit' }), 200);
    expectStatus(await patch(buyer, listing.id, { title: 'Hijack' }), 404, 'not_found');
    expectStatus(await patch(buyer, listing.id, { status: 'withdrawn' }), 404, 'not_found');
    const after = await getListing(seller, listing.id);
    expect(after.status).toBe('active');
    expect(after.untrusted.title).toBe('Owner edit');
  });

  it('edits never change existing proposal versions', async () => {
    const listing = await createListing(seller, { availability: null });
    const opened = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });
    const before = (await getNegotiation(buyer, opened.id)).versions[0];
    expect(before).toMatchObject({ version_no: 1, price: { amount: '9.50', currency: 'USD' } });

    expectStatus(
      await patch(seller, listing.id, {
        title: 'Entirely new title',
        price: { amount: '99.00', currency: 'USD' },
      }),
      200,
    );

    for (const who of [buyer, seller]) {
      const view = await getNegotiation(who, opened.id);
      expect(view.versions).toHaveLength(1);
      expect(view.versions[0].price).toEqual(before.price);
      expect(view.versions[0].terms_hash).toBe(before.terms_hash);
      expect(view.versions[0].expires_at).toBe(before.expires_at);
    }
  });
});

describe('[US1] pausing a listing', () => {
  it('hides it from available=true searches and restores it when reactivated', async () => {
    const listing = await createListing(seller);
    const found = async (): Promise<string[]> => {
      const res = await buyer.get('/v1/listings?available=true');
      expectStatus(res, 200);
      return res.data.items.map((l: Json) => l.id as string);
    };
    expect(await found()).toContain(listing.id);

    const paused = await patch(seller, listing.id, { status: 'paused' });
    expectStatus(paused, 200);
    expect(paused.data.status).toBe('paused');
    expect(await found()).not.toContain(listing.id);

    const resumed = await patch(seller, listing.id, { status: 'active' });
    expectStatus(resumed, 200);
    expect(resumed.data.status).toBe('active');
    expect(await found()).toContain(listing.id);
  });

  it('refuses a new negotiation with 409 listing_not_active, while an existing one continues', async () => {
    const other = agent(t, { handle: 'lateguest' });
    const listing = await createListing(seller, { availability: null });
    const existing = await openNegotiation(buyer, listing.id, { terms: terms({ amount: '9.50' }) });

    expectStatus(await patch(seller, listing.id, { status: 'paused' }), 200);

    const refused = await other.post('/v1/negotiations', { listing_id: listing.id });
    expectStatus(refused, 409, 'listing_not_active');
    expect(t.count('negotiations', 'listing_id = ?', listing.id)).toBe(1);

    // The negotiation opened before the pause keeps working.
    expectStatus(await message(buyer, existing.id, 'Still interested.'), 201);
    const counter = await proposeOk(seller, existing.id, 1, terms({ amount: '10.00' }));
    expect(counter).toMatchObject({ status: 'negotiating', current_version_no: 2 });
  });
});

describe('[US1] sold out and restocking', () => {
  it('a listing that sold out through a deal returns to active when restocked', async () => {
    const listing = await createListing(seller, { availability: 1 });
    const { negotiationId, versionNo } = await reachProvisional(seller, buyer, listing.id);
    t.clock.advance(MINUTE);
    await approveOk(buyer, negotiationId, versionNo);
    const result = await approveOk(seller, negotiationId, versionNo);
    expect(result.negotiation.status).toBe('approved');

    expect(await getListing(buyer, listing.id)).toMatchObject({
      status: 'sold_out',
      availability: 0,
    });
    const hidden = await buyer.get('/v1/listings?available=true');
    expect(hidden.data.items.map((l: Json) => l.id)).not.toContain(listing.id);

    const restocked = await patch(seller, listing.id, { availability: 2 });
    expectStatus(restocked, 200);
    expect(restocked.data).toMatchObject({ status: 'active', availability: 2 });
    expect(await getListing(buyer, listing.id)).toMatchObject({
      status: 'active',
      availability: 2,
    });
    const visible = await buyer.get('/v1/listings?available=true');
    expect(visible.data.items.map((l: Json) => l.id)).toContain(listing.id);
  });
});

describe('[US1] withdrawing a listing', () => {
  it('sets status withdrawn, which is final: every later PATCH is 409 invalid_state', async () => {
    const listing = await createListing(seller);
    const res = await patch(seller, listing.id, { status: 'withdrawn' });
    expectStatus(res, 200);
    expect(res.data.status).toBe('withdrawn');

    expectStatus(await patch(seller, listing.id, { title: 'Too late' }), 409, 'invalid_state');
    expectStatus(await patch(seller, listing.id, { status: 'active' }), 409, 'invalid_state');
    expectStatus(await patch(seller, listing.id, { status: 'withdrawn' }), 409, 'invalid_state');
    expect(t.row('SELECT status FROM listings WHERE id = ?', listing.id)?.status).toBe('withdrawn');
  });

  it('closes every open negotiation with listing_withdrawn and notifies both sides (T20)', async () => {
    const buyerTwo = agent(t, { handle: 'bluejay' });
    const buyerThree = agent(t, { handle: 'redwren' });
    const listing = await createListing(seller, { availability: null });

    const negotiating = await openNegotiation(buyer, listing.id, { terms: terms() });
    const open = await openNegotiation(buyerTwo, listing.id, { terms: null });
    const declined = await openNegotiation(buyerThree, listing.id, { terms: terms() });
    expectStatus(
      await buyerThree.post(`/v1/negotiations/${declined.id}/decline`, {
        reason: 'changed my mind',
      }),
      200,
    );
    expect(negotiating.status).toBe('negotiating');
    expect(open.status).toBe('open');

    const res = await patch(seller, listing.id, { status: 'withdrawn' });
    expectStatus(res, 200);
    expect(res.data.status).toBe('withdrawn');

    const pairs: [Json, Client][] = [
      [negotiating, buyer],
      [open, buyerTwo],
    ];
    for (const [n, counterparty] of pairs) {
      for (const who of [seller, counterparty]) {
        const view = await getNegotiation(who, n.id);
        expect(view).toMatchObject({ status: 'closed', outcome_reason: 'listing_withdrawn' });
        expect(ofKind(await readAll(who), 'negotiation.closed', n.id)).toHaveLength(1);
      }
    }

    // The negotiation that already ended is untouched and gets no closed event.
    expect(await getNegotiation(buyerThree, declined.id)).toMatchObject({
      status: 'no_deal',
      outcome_reason: 'declined',
    });
    expect(ofKind(await readAll(buyerThree), 'negotiation.closed', declined.id)).toEqual([]);
    expect(ofKind(await readAll(seller), 'negotiation.closed', declined.id)).toEqual([]);

    // A closed negotiation takes no further operations.
    expectStatus(await message(buyer, negotiating.id, 'hello?'), 409, 'negotiation_terminal');
    expectStatus(
      await propose(seller, negotiating.id, 1, terms({ amount: '10.00' })),
      409,
      'negotiation_terminal',
    );
  });
});
