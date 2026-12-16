import type { ApiResponse, TestApp } from './app.js';
import { csrfFor, newIdempotencyKey, SESSION_COOKIE } from './actors.js';

/**
 * The member web page contract that acceptance check 9 (T026) relies on. web-flows.md fixes the
 * flows and the conventions (cookie, CSRF, htmx) but not the URLs or form field names, so the test
 * proposes them here in one place; the web tasks (T104 to T106) follow this module, or change it
 * together with the implementation.
 */
export const WEB = {
  /** F6: the Browse page lists listings with the same filters as GET /v1/listings. */
  browse: '/app/browse',
  /** F6: listing page with the "Make an offer" form. */
  listing: (listingId: string): string => `/app/listings/${listingId}`,
  /** F6: POST (htmx form) opening a negotiation, with the terms fields below. */
  openNegotiation: (listingId: string): string => `/app/listings/${listingId}/negotiations`,
  /** F6/F7: the negotiation page, including the approval panel when `provisional`. */
  negotiation: (negotiationId: string): string => `/app/negotiations/${negotiationId}`,
  /** F6: POST counter (fields: expected_version plus the terms fields). */
  counter: (negotiationId: string): string => `/app/negotiations/${negotiationId}/proposals`,
  /** F6: POST endorse (field: version_no). */
  endorse: (negotiationId: string): string => `/app/negotiations/${negotiationId}/endorsements`,
  /** F7: POST approve or reject (fields: kind, version_no). */
  decisions: (negotiationId: string): string => `/app/negotiations/${negotiationId}/decisions`,
} as const;

/** Form field names for the terms form (price, quantity or scope, delivery, conditions, expiry, message). */
export const TERMS_FIELDS = {
  amount: 'price_amount',
  currency: 'currency',
  quantity: 'quantity',
  scope: 'scope',
  delivery: 'delivery',
  conditions: 'conditions',
  expiresAt: 'expires_at',
  message: 'message',
} as const;

export function termsForm(o: {
  amount: string;
  currency: string;
  quantity?: number;
  scope?: string;
  delivery: string;
  conditions: string;
  message?: string;
}): Record<string, string> {
  const f: Record<string, string> = {
    [TERMS_FIELDS.amount]: o.amount,
    [TERMS_FIELDS.currency]: o.currency,
    [TERMS_FIELDS.delivery]: o.delivery,
    [TERMS_FIELDS.conditions]: o.conditions,
  };
  if (o.quantity !== undefined) f[TERMS_FIELDS.quantity] = String(o.quantity);
  if (o.scope !== undefined) f[TERMS_FIELDS.scope] = o.scope;
  if (o.message !== undefined) f[TERMS_FIELDS.message] = o.message;
  return f;
}

// ---------------------------------------------------------------------------------------------
// Cookie-jar web client (tasks T064)
// ---------------------------------------------------------------------------------------------

/** Form fields; an array repeats the name (a checkbox group). */
export type FormFields = Record<string, string | string[]>;

/** A response plus where the client ended up after following redirects. */
export type WebResponse = ApiResponse & {
  /** The path (without `BASE_PATH`) of the final request. */
  path: string;
  /** Every redirect target followed, in order, as paths without `BASE_PATH`. */
  redirects: string[];
};

export interface BrowserRequestOptions {
  /** Follow 303 redirects and `HX-Redirect`; default true. */
  follow?: boolean;
  headers?: Record<string, string>;
}

export interface SubmitOptions extends BrowserRequestOptions {
  /** Omit the CSRF token with `null`, or send a wrong one with a string. */
  csrf?: string | null;
  /** Omit `Origin` with `null`. */
  origin?: string | null;
  /** Omit the key with `null`. */
  idempotencyKey?: string | null;
  /** Send `HX-Request: true` (default true: the pages post through htmx). */
  htmx?: boolean;
}

/**
 * A minimal browser for the web page: a cookie jar (`mm_session` from `Set-Cookie`, dropped on
 * `Max-Age=0`), 303 and `HX-Redirect` following, and htmx-style form posts that carry `Origin`,
 * `HX-Request`, `X-CSRF-Token` (computed as in web-flows: HMAC-SHA256 of the session token) and a
 * per-form `Idempotency-Key`. Paths are relative to `BASE_PATH`, like `TestApp.request`.
 */
export class WebBrowser {
  readonly cookies = new Map<string, string>();

  constructor(readonly t: TestApp) {}

  /** The raw session token (`mms_...`), when a session cookie is held. */
  get sessionToken(): string | undefined {
    return this.cookies.get(SESSION_COOKIE);
  }

  /** The CSRF token the page would carry, when a session cookie is held. */
  get csrf(): string | null {
    const token = this.sessionToken;
    return token ? csrfFor(token) : null;
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  private store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';').map((p) => p.trim());
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const maxAge = attributes.find((a) => /^max-age=/i.test(a));
      const expired = maxAge !== undefined && Number(maxAge.split('=')[1]) <= 0;
      if (value === '' || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  private strip(location: string): string {
    const base = this.t.basePath;
    const path = location.startsWith(this.t.origin)
      ? location.slice(this.t.origin.length)
      : location;
    return base !== '' && path.startsWith(base) ? path.slice(base.length) || '/' : path;
  }

  private async send(
    method: string,
    path: string,
    headers: Record<string, string>,
    form?: FormFields,
  ): Promise<ApiResponse> {
    const h = { ...headers };
    if (this.cookies.size > 0) h.Cookie = this.cookieHeader;
    let body: string | undefined;
    if (form) {
      h['Content-Type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(form)) {
        for (const v of Array.isArray(value) ? value : [value]) params.append(name, v);
      }
      body = params.toString();
    }
    const res = await this.t.app.request(`${this.t.basePath}${path}`, { method, headers: h, body });
    const text = await res.clone().text();
    this.store(res);
    let data = null;
    if ((res.headers.get('content-type') ?? '').includes('json')) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return Object.assign(res, { data, text });
  }

  private async finish(
    first: ApiResponse,
    path: string,
    follow: boolean,
    headers: Record<string, string>,
  ): Promise<WebResponse> {
    const redirects: string[] = [];
    let res = first;
    let at = path;
    for (let hop = 0; follow && hop < 10; hop += 1) {
      const target =
        res.status === 303 || res.status === 302
          ? res.headers.get('location')
          : res.headers.get('hx-redirect');
      if (!target) break;
      at = this.strip(target);
      redirects.push(at);
      res = await this.send('GET', at, headers);
    }
    return Object.assign(res, { path: at, redirects });
  }

  /** GET a page. */
  async get(path: string, o: BrowserRequestOptions = {}): Promise<WebResponse> {
    const headers = { ...(o.headers ?? {}) };
    return this.finish(await this.send('GET', path, headers), path, o.follow ?? true, headers);
  }

  /** POST an htmx form. */
  async submit(path: string, fields: FormFields, o: SubmitOptions = {}): Promise<WebResponse> {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.htmx ?? true) headers['HX-Request'] = 'true';
    const origin = o.origin === undefined ? this.t.origin : o.origin;
    if (origin !== null) headers.Origin = origin;
    const csrf = o.csrf === undefined ? this.csrf : o.csrf;
    if (csrf !== null) headers['X-CSRF-Token'] = csrf;
    const key = o.idempotencyKey === undefined ? newIdempotencyKey('web') : o.idempotencyKey;
    if (key !== null) headers['Idempotency-Key'] = key;
    const first = await this.send('POST', path, headers, fields);
    return this.finish(first, path, o.follow ?? true, {});
  }
}

/** The identity pages of user story 2 (paths relative to `BASE_PATH`). */
export const WEB_IDENTITY = {
  guest: '/',
  app: '/app',
  handle: '/app/handle',
  join: '/join',
  signin: '/signin',
  authLink: '/auth/link',
  portalCallback: '/portal/callback',
  /** F1 step 3b: the signed-in member confirms linking (or switching to) the launched Portal account. */
  portalConfirm: '/portal/confirm',
  agents: '/app/agents',
  createCredential: '/app/agents/credentials',
  revokeCredential: (id: string): string => `/app/agents/credentials/${id}/revoke`,
  contact: '/app/profile/contact',
  htmx: '/static/htmx.min.js',
} as const;
