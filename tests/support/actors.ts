import { createHash, createHmac, randomBytes } from 'node:crypto';
import { schema } from '@mm/db';
import type { Scope } from '@mm/core';
import type { ApiResponse, RequestOptions, TestApp } from './app.js';
import { HOUR } from './clock.js';
import type { Json } from './json.js';

/**
 * Test actors. They insert `active` members and credentials directly through Drizzle, not through
 * the join or credential use cases, so user story 1 tests do not depend on user story 2 (T017).
 */

export const MEMBER_SCOPES: Scope[] = ['read', 'listings:write', 'negotiate', 'decide'];
export const ADMIN_SCOPES: Scope[] = [...MEMBER_SCOPES, 'admin'];
export const SESSION_COOKIE = 'mm_session';

export interface ActorOptions {
  /** Pseudonymous handle (3 to 24 chars of `[a-z0-9_-]`). Defaults to `member-<n>`. */
  handle?: string;
  scopes?: Scope[];
  /** Sets `members.contact_after_deal` (FR-029a). */
  contactAfterDeal?: string | null;
  role?: 'member' | 'admin';
  /** A community other than the app's; the community row is created if missing. */
  communityId?: string;
  maxCredentials?: number;
  label?: string;
  /** `invite` (Discord handle and email) or `portal` (Portal subject and display name). */
  admission?: 'invite' | 'portal';
}

/** The values that must never appear in any member-facing response (FR-004). */
export interface IdentityValues {
  discordHandle: string | null;
  email: string | null;
  portalSubject: string | null;
  portalUserId: string | null;
  portalDisplayName: string | null;
}

export interface CallOptions {
  /** Default: a fresh unique key on every mutating call. `null` sends none. */
  idempotencyKey?: string | null;
  headers?: Record<string, string>;
}

let seq = 0;
const nextSeq = (): number => {
  seq += 1;
  return seq;
};

export function newIdempotencyKey(prefix = 'k'): string {
  return `${prefix}-${nextSeq()}-${randomBytes(4).toString('hex')}`;
}

export function newToken(prefix: 'mmk_' | 'mms_'): { token: string; hash: string; prefix: string } {
  // 32 random bytes encode to exactly 43 base64url characters (research R7).
  const token = `${prefix}${randomBytes(32).toString('base64url')}`;
  return {
    token,
    hash: createHash('sha256').update(token).digest('hex'),
    prefix: token.slice(0, 8),
  };
}

/** The CSRF token web-flows.md derives: base64url(HMAC-SHA256(key = session token, "mm-csrf")). */
export function csrfFor(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('mm-csrf').digest('base64url');
}

export class Client {
  constructor(
    readonly t: TestApp,
    readonly kind: 'agent' | 'web',
    readonly handle: string,
    readonly memberId: string,
    readonly credentialId: string,
    readonly token: string,
    readonly tokenPrefix: string,
    readonly communityId: string,
    readonly identity: IdentityValues,
    readonly role: 'member' | 'admin',
  ) {}

  /** Sends one request as this actor. */
  request(
    method: string,
    path: string,
    body?: unknown,
    opts: CallOptions = {},
  ): Promise<ApiResponse> {
    const o: RequestOptions = { headers: { ...(opts.headers ?? {}) } };
    if (this.kind === 'agent' || path.startsWith('/v1/')) {
      // The API takes `Authorization: Bearer` only (review S11); a web session token works there too.
      o.token = this.token;
    } else {
      o.cookie = `${SESSION_COOKIE}=${this.token}`;
      Object.assign(o.headers as Record<string, string>, {
        Origin: this.t.origin,
        'HX-Request': 'true',
        'X-CSRF-Token': csrfFor(this.token),
      });
    }
    if (body !== undefined) o.body = body;
    if (method !== 'GET' && method !== 'HEAD') {
      const key = opts.idempotencyKey === undefined ? newIdempotencyKey() : opts.idempotencyKey;
      if (key !== null) o.idempotencyKey = key;
    }
    return this.t.request(method, path, o);
  }

  get(path: string, opts: CallOptions = {}): Promise<ApiResponse> {
    return this.request('GET', path, undefined, opts);
  }
  post(path: string, body?: unknown, opts: CallOptions = {}): Promise<ApiResponse> {
    return this.request('POST', path, body ?? {}, opts);
  }
  put(path: string, body?: unknown, opts: CallOptions = {}): Promise<ApiResponse> {
    return this.request('PUT', path, body ?? {}, opts);
  }
  patch(path: string, body?: unknown, opts: CallOptions = {}): Promise<ApiResponse> {
    return this.request('PATCH', path, body ?? {}, opts);
  }

  /** Every identity string of this member (for leak scans); nulls dropped. */
  identityStrings(): string[] {
    return Object.values(this.identity).filter((v): v is string => typeof v === 'string');
  }
}

export class WebClient extends Client {
  /** The CSRF token the page would carry in its `<meta name="csrf-token">`. */
  get csrf(): string {
    return csrfFor(this.token);
  }

  /** GET an HTML page with the session cookie. */
  page(path: string): Promise<ApiResponse> {
    return this.t.request('GET', path, { cookie: `${SESSION_COOKIE}=${this.token}` });
  }

  /**
   * An htmx form POST: urlencoded fields, `HX-Request`, `Origin`, `X-CSRF-Token` and an
   * `Idempotency-Key`. Pass `csrf: null` to omit the token, or a string to send a wrong one;
   * `origin: null` omits the Origin header.
   */
  submit(
    path: string,
    fields: Record<string, string>,
    o: { csrf?: string | null; origin?: string | null; idempotencyKey?: string | null } = {},
  ): Promise<ApiResponse> {
    const headers: Record<string, string> = { 'HX-Request': 'true' };
    const csrf = o.csrf === undefined ? this.csrf : o.csrf;
    if (csrf !== null) headers['X-CSRF-Token'] = csrf;
    const origin = o.origin === undefined ? this.t.origin : o.origin;
    if (origin !== null) headers.Origin = origin;
    const key = o.idempotencyKey === undefined ? newIdempotencyKey('web') : o.idempotencyKey;
    return this.t.request('POST', path, {
      cookie: `${SESSION_COOKIE}=${this.token}`,
      form: fields,
      headers,
      ...(key !== null ? { idempotencyKey: key } : {}),
    });
  }
}

function ensureCommunity(t: TestApp, communityId: string): void {
  if (t.count('communities', 'id = ?', communityId) > 0) return;
  t.db
    .insert(schema.communities)
    .values({ id: communityId, name: communityId, createdAt: t.clock.now() })
    .run();
}

interface Inserted {
  memberId: string;
  communityId: string;
  handle: string;
  identity: IdentityValues;
  role: 'member' | 'admin';
}

function insertMember(
  t: TestApp,
  o: ActorOptions,
  defaults: { admission: 'invite' | 'portal'; role: 'member' | 'admin' },
): Inserted {
  const n = nextSeq();
  const handle = o.handle ?? `member-${n}`;
  const communityId = o.communityId ?? t.config.communityId;
  ensureCommunity(t, communityId);
  const admission = o.admission ?? defaults.admission;
  const role = o.role ?? defaults.role;
  const identity: IdentityValues =
    admission === 'portal'
      ? {
          discordHandle: null,
          email: null,
          portalSubject: `user:portal-${handle}`,
          portalUserId: `portal-uid-${handle}`,
          portalDisplayName: `Display Name ${handle}`,
        }
      : {
          discordHandle: `${handle}-discord-handle`,
          email: `${handle}.private@example.test`,
          portalSubject: null,
          portalUserId: null,
          portalDisplayName: null,
        };
  const memberId = t.ids.ulid();
  const now = t.clock.now();
  t.db
    .insert(schema.members)
    .values({
      id: memberId,
      communityId,
      handle,
      status: 'active',
      role,
      admissionSource: admission,
      portalIssuer: identity.portalSubject ? t.config.portal!.issuer : null,
      portalSubject: identity.portalSubject,
      portalUserId: identity.portalUserId,
      portalDisplayName: identity.portalDisplayName,
      discordHandle: identity.discordHandle,
      email: identity.email,
      contactAfterDeal: o.contactAfterDeal ?? null,
      maxCredentials: o.maxCredentials ?? 3,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return { memberId, communityId, handle, identity, role };
}

function insertCredential(
  t: TestApp,
  m: Inserted,
  kind: 'agent' | 'web_session',
  scopes: Scope[],
  label: string | undefined,
): { credentialId: string; token: string; prefix: string } {
  const tok = newToken(kind === 'agent' ? 'mmk_' : 'mms_');
  const credentialId = t.ids.ulid();
  const now = t.clock.now();
  t.db
    .insert(schema.credentials)
    .values({
      id: credentialId,
      communityId: m.communityId,
      memberId: m.memberId,
      kind,
      label: label ?? (kind === 'agent' ? 'test-agent' : 'web'),
      tokenHash: tok.hash,
      tokenPrefix: tok.prefix,
      scopes,
      expiresAt: kind === 'web_session' ? now + 12 * HOUR : null,
      createdAt: now,
    })
    .run();
  return { credentialId, token: tok.token, prefix: tok.prefix };
}

/** An active member with one agent credential (`mmk_` token, scopes `read listings:write negotiate decide`). */
export function agent(t: TestApp, o: ActorOptions = {}): Client {
  const m = insertMember(t, o, { admission: 'invite', role: 'member' });
  const c = insertCredential(t, m, 'agent', o.scopes ?? MEMBER_SCOPES, o.label);
  return new Client(
    t,
    'agent',
    m.handle,
    m.memberId,
    c.credentialId,
    c.token,
    c.prefix,
    m.communityId,
    m.identity,
    m.role,
  );
}

/** An active Portal-admitted member with a `web_session` credential (`mms_` token, 12 h expiry). */
export function webMember(t: TestApp, o: ActorOptions = {}): WebClient {
  const m = insertMember(t, o, { admission: 'portal', role: 'member' });
  const c = insertCredential(t, m, 'web_session', o.scopes ?? MEMBER_SCOPES, o.label);
  return new WebClient(
    t,
    'web',
    m.handle,
    m.memberId,
    c.credentialId,
    c.token,
    c.prefix,
    m.communityId,
    m.identity,
    m.role,
  );
}

/** An admin member whose agent credential also carries scope `admin` (and the four member scopes). */
export function admin(t: TestApp, o: ActorOptions = {}): Client {
  const m = insertMember(t, { ...o, role: 'admin' }, { admission: 'invite', role: 'admin' });
  const c = insertCredential(t, m, 'agent', o.scopes ?? ADMIN_SCOPES, o.label ?? 'admin-agent');
  return new Client(
    t,
    'agent',
    m.handle,
    m.memberId,
    c.credentialId,
    c.token,
    c.prefix,
    m.communityId,
    m.identity,
    'admin',
  );
}

/** A second (third, ...) agent credential for the same member, e.g. for concurrency tests. */
export function extraCredential(
  t: TestApp,
  client: Client,
  o: { scopes?: Scope[]; label?: string } = {},
): Client {
  const m: Inserted = {
    memberId: client.memberId,
    communityId: client.communityId,
    handle: client.handle,
    identity: client.identity,
    role: client.role,
  };
  const c = insertCredential(t, m, 'agent', o.scopes ?? MEMBER_SCOPES, o.label ?? 'extra-agent');
  return new Client(
    t,
    'agent',
    client.handle,
    client.memberId,
    c.credentialId,
    c.token,
    c.prefix,
    client.communityId,
    client.identity,
    client.role,
  );
}

/** Sets or clears `contact_after_deal` directly (the agents page is a later task). */
export function setContact(t: TestApp, client: Client, value: string | null): void {
  t.sqlite
    .prepare('UPDATE members SET contact_after_deal = ?, updated_at = ? WHERE id = ?')
    .run(value, t.clock.now(), client.memberId);
}

/** Inserts an active listing straight into the database (for other-community fixtures). */
export function seedListing(
  t: TestApp,
  owner: Client,
  o: {
    title?: string;
    side?: 'offer' | 'want';
    kind?: 'product' | 'service';
    amount?: string;
    currency?: string;
    availability?: number | null;
  } = {},
): string {
  const id = t.ids.ulid();
  const now = t.clock.now();
  t.db
    .insert(schema.listings)
    .values({
      id,
      communityId: owner.communityId,
      ownerMemberId: owner.memberId,
      side: o.side ?? 'offer',
      kind: o.kind ?? 'product',
      title: o.title ?? 'Seeded listing',
      description: 'Inserted directly by the test support.',
      tags: [],
      priceAmount: o.amount ?? '5.00',
      currency: o.currency ?? 'USD',
      availabilityRemaining: o.availability === undefined ? 1 : o.availability,
      status: 'active',
      createdByCredentialId: owner.credentialId,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}

export type { Json };
