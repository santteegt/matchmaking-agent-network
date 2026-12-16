import { expect } from 'vitest';
import type { ApiResponse } from './app.js';
import type { Client } from './actors.js';
import type { Json } from './json.js';

/** Small, explicit helpers shared by the acceptance files. Each `...Ok` helper asserts the status. */

export const DEFAULT_DELIVERY = 'Key by Discord DM within 24h of payment';
export const DEFAULT_CONDITIONS = 'Payment by USDC on Gnosis';

/** Fails with the status, error code and message instead of a bare number mismatch. */
export function expectStatus(res: ApiResponse, status: number, code?: string): void {
  const actual =
    code === undefined ? { status: res.status } : { status: res.status, code: res.data?.code };
  const expected = code === undefined ? { status } : { status, code };
  expect(actual, `${res.url} answered ${res.status}: ${res.text.slice(0, 300)}`).toEqual(expected);
}

export interface TermsOver {
  amount?: string;
  currency?: string;
  quantity?: number | null;
  scope?: string | null;
  delivery?: string;
  conditions?: string;
  expires_at?: string;
}

export function terms(o: TermsOver = {}): Json {
  const out: Json = {
    price: { amount: o.amount ?? '9.50', currency: o.currency ?? 'USD' },
    delivery: o.delivery ?? DEFAULT_DELIVERY,
    conditions: o.conditions ?? DEFAULT_CONDITIONS,
  };
  const quantity = o.quantity === undefined ? 1 : o.quantity;
  if (quantity !== null) out.quantity = quantity;
  if (o.scope !== undefined && o.scope !== null) out.scope = o.scope;
  if (o.expires_at) out.expires_at = o.expires_at;
  return out;
}

export function listingBody(over: Json = {}): Json {
  return {
    side: 'offer',
    kind: 'product',
    title: 'Steam key: Hades II',
    description: 'Unused key, region free.',
    tags: ['games', 'digital'],
    price: { amount: '12.00', currency: 'USD' },
    availability: 1,
    link_url: null,
    ...over,
  };
}

export async function createListing(c: Client, over: Json = {}): Promise<Json> {
  const res = await c.post('/v1/listings', listingBody(over));
  expectStatus(res, 201);
  return res.data;
}

/** Opens a negotiation; `terms` defaults to 9.50 USD for 1 unit, `null` opens without terms. */
export async function openNegotiation(
  c: Client,
  listingId: string,
  o: { terms?: Json | null; message?: string } = {},
): Promise<Json> {
  const body: Json = { listing_id: listingId };
  const t = o.terms === undefined ? terms() : o.terms;
  if (t !== null) body.terms = t;
  if (o.message !== undefined) body.message = o.message;
  const res = await c.post('/v1/negotiations', body);
  expectStatus(res, 201);
  return res.data;
}

export function propose(
  c: Client,
  nid: string,
  expectedVersion: number,
  t: Json = terms(),
): Promise<ApiResponse> {
  return c.post(`/v1/negotiations/${nid}/proposals`, {
    expected_version: expectedVersion,
    terms: t,
  });
}

export async function proposeOk(
  c: Client,
  nid: string,
  expectedVersion: number,
  t: Json = terms(),
): Promise<Json> {
  const res = await propose(c, nid, expectedVersion, t);
  expectStatus(res, 201);
  return res.data;
}

export function endorse(c: Client, nid: string, versionNo: number): Promise<ApiResponse> {
  return c.post(`/v1/negotiations/${nid}/endorsements`, { version_no: versionNo });
}

export async function endorseOk(c: Client, nid: string, versionNo: number): Promise<Json> {
  const res = await endorse(c, nid, versionNo);
  expectStatus(res, 201);
  return res.data;
}

export function decide(c: Client, nid: string, body: Json): Promise<ApiResponse> {
  return c.post(`/v1/negotiations/${nid}/decisions`, body);
}

export function approve(c: Client, nid: string, versionNo: number): Promise<ApiResponse> {
  return decide(c, nid, { kind: 'approve', version_no: versionNo });
}

export async function approveOk(c: Client, nid: string, versionNo: number): Promise<Json> {
  const res = await approve(c, nid, versionNo);
  expectStatus(res, 201);
  return res.data;
}

export function message(
  c: Client,
  nid: string,
  body: string,
  kind: 'message' | 'question' = 'message',
): Promise<ApiResponse> {
  return c.post(`/v1/negotiations/${nid}/messages`, { kind, body });
}

export async function getNegotiation(c: Client, nid: string): Promise<Json> {
  const res = await c.get(`/v1/negotiations/${nid}`);
  expectStatus(res, 200);
  return res.data;
}

export async function getListing(c: Client, id: string): Promise<Json> {
  const res = await c.get(`/v1/listings/${id}`);
  expectStatus(res, 200);
  return res.data;
}

export async function putPolicy(
  c: Client,
  listingId: string,
  hardLimits: Json,
  soft?: string | null,
): Promise<Json> {
  const body: Json = { hard_limits: hardLimits };
  if (soft !== undefined) body.soft_preferences = soft;
  const res = await c.put(`/v1/listings/${listingId}/policy`, body);
  expectStatus(res, 200);
  return res.data;
}

/** The buyer opens with 9.50 USD (version 1); both endorse it; the negotiation is `provisional`. */
export async function reachProvisional(
  seller: Client,
  buyer: Client,
  listingId: string,
  over: TermsOver = {},
): Promise<{ negotiationId: string; versionNo: number }> {
  const n = await openNegotiation(buyer, listingId, { terms: terms(over) });
  await endorseOk(seller, n.id, 1);
  const after = await endorseOk(buyer, n.id, 1);
  expect(after.status).toBe('provisional');
  return { negotiationId: n.id, versionNo: 1 };
}

/** Both approve the same version; returns the second approval's body (with the deal). */
export async function reachDeal(
  seller: Client,
  buyer: Client,
  listingId: string,
  over: TermsOver = {},
): Promise<{ negotiationId: string; result: Json }> {
  const { negotiationId, versionNo } = await reachProvisional(seller, buyer, listingId, over);
  await approveOk(buyer, negotiationId, versionNo);
  const result = await approveOk(seller, negotiationId, versionNo);
  return { negotiationId, result };
}
