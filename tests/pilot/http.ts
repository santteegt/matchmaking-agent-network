import { randomBytes } from 'node:crypto';
import { csrfToken } from '../../apps/service/src/web/csrf.js';
import type { Json } from '../support/json.js';

/**
 * HTTP plumbing of the pilot dry run (T129): one paced, counted fetch wrapper, a cookie-jar browser
 * that behaves like the member web pages (Origin, CSRF, htmx headers, redirects) and an agent client
 * that follows `docs/skill.md`. Secrets (tokens, cookies, CSRF values, invite codes) live in memory
 * only: nothing here prints a header or a body.
 */

/** Raised on a 5xx, a network failure or a response that does not look like this service. */
export class Fatal extends Error {}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface Res {
  status: number;
  headers: Headers;
  text: string;
  /** The parsed JSON body, or null when the body is not JSON. */
  data: Json;
  ms: number;
}

export interface RawOptions {
  headers?: Record<string, string>;
  body?: string;
}

/** Shows at most the first 8 characters of a secret (the credential prefix convention). */
export const redact = (secret: string): string => `${secret.slice(0, 8)}...`;

/** The counted, paced fetch wrapper shared by every client of a run. */
export class Net {
  requests = 0;
  http429 = 0;
  readonly timings: number[] = [];
  readonly origin: string;
  readonly baseUrl: string;
  /** When false, a 429 is returned to the caller (and counted) instead of waited out and retried once. */
  retryOn429 = true;
  private last = 0;

  constructor(
    baseUrl: string,
    private readonly paceMs = 150,
  ) {
    const url = new URL(baseUrl);
    this.origin = url.origin;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  /** `path` is relative to the base URL (`/v1/me`); an absolute URL passes through. */
  url(path: string): string {
    return /^https?:\/\//.test(path) ? path : `${this.baseUrl}${path}`;
  }

  /**
   * One request: paced, timed, counted. On 429 it waits `Retry-After` once and retries with the same
   * headers (hence the same `Idempotency-Key`). A 5xx or a network failure is fatal.
   */
  async raw(method: string, path: string, o: RawOptions = {}): Promise<Res> {
    let res = await this.once(method, path, o);
    if (res.status === 429) {
      this.http429 += 1;
      if (!this.retryOn429) return res;
      const wait = Math.min(Math.max(Number(res.headers.get('retry-after') ?? '1'), 1), 120);
      await sleep(wait * 1000 + 250);
      res = await this.once(method, path, o);
      if (res.status === 429) this.http429 += 1;
    }
    if (res.status >= 500)
      throw new Fatal(`HTTP ${res.status} from ${method} ${path.split('?')[0]}`);
    return res;
  }

  private async once(method: string, path: string, o: RawOptions): Promise<Res> {
    const gap = this.paceMs - (Date.now() - this.last);
    if (gap > 0) await sleep(gap);
    const started = Date.now();
    this.requests += 1;
    let response: Response;
    let text: string;
    try {
      response = await fetch(this.url(path), {
        method,
        headers: o.headers ?? {},
        body: o.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
      text = await response.text();
    } catch (error) {
      throw new Fatal(
        `network failure on ${method} ${path.split('?')[0]}: ${error instanceof Error ? error.name : 'error'}`,
      );
    }
    const ms = Date.now() - started;
    this.last = Date.now();
    this.timings.push(ms);
    let data: Json = null;
    if ((response.headers.get('content-type') ?? '').includes('json')) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { status: response.status, headers: response.headers, text, data, ms };
  }
}

/** A short random id: handles, labels and idempotency keys carry it. */
export const randomId = (bytes = 3): string => randomBytes(bytes).toString('hex');

/** The agent client: Bearer token, a unique `Idempotency-Key` per write, a check-in throttle. */
export class Agent {
  private readonly checkins: number[] = [];

  constructor(
    readonly net: Net,
    readonly name: string,
    private readonly token: string,
    private readonly runId: string,
    private readonly counter: { n: number },
  ) {}

  get prefix(): string {
    return redact(this.token);
  }

  key(tag: string): string {
    this.counter.n += 1;
    return `dr-${this.runId}-${tag}-${this.counter.n}`;
  }

  /** Waits so that no more than 11 check-ins (`/v1/home`, `/v1/inbox`) fall in any 60 seconds. */
  private async throttle(path: string): Promise<void> {
    if (!/^\/v1\/(home|inbox)(\?|$)/.test(path)) return;
    const now = Date.now();
    while (this.checkins.length > 0 && now - (this.checkins[0] as number) > 60_000)
      this.checkins.shift();
    if (this.checkins.length >= 11) {
      await sleep(60_000 - (now - (this.checkins[0] as number)) + 500);
      this.checkins.shift();
    }
    this.checkins.push(Date.now());
  }

  async call(
    method: string,
    path: string,
    body?: unknown,
    o: { key?: string; token?: string | null } = {},
  ): Promise<Res> {
    await this.throttle(path);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (o.token !== null) headers.Authorization = `Bearer ${o.token ?? this.token}`;
    let payload: string | undefined;
    if (method !== 'GET') {
      headers['Idempotency-Key'] = o.key ?? this.key('w');
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        payload = JSON.stringify(body);
      }
    }
    return this.net.raw(method, path, { headers, body: payload });
  }

  get = (path: string): Promise<Res> => this.call('GET', path);
  post = (path: string, body?: unknown, key?: string): Promise<Res> =>
    this.call('POST', path, body ?? {}, key === undefined ? {} : { key });
  put = (path: string, body: unknown): Promise<Res> => this.call('PUT', path, body);
  patch = (path: string, body: unknown): Promise<Res> => this.call('PATCH', path, body);

  /** The same token with no `Authorization` replaced: used to prove a revoked token answers 401. */
  probe(): Promise<Res> {
    return this.call('GET', '/v1/me');
  }
}

/** The error code of a JSON error body, or of an HTML refusal (`data-error-code`). */
export function errorCode(res: Res): string {
  if (res.data && typeof res.data === 'object' && typeof res.data.code === 'string')
    return res.data.code;
  const m = /data-error-code="([^"]+)"/.exec(res.text);
  return m ? (m[1] as string) : '';
}

/** A one-line, secret-free description of a response for a check detail. */
export function brief(res: Res): string {
  const code = errorCode(res);
  const rule =
    res.data && typeof res.data === 'object' && typeof res.data.rule === 'string'
      ? ` rule=${res.data.rule}`
      : '';
  return `HTTP ${res.status}${code ? ` ${code}` : ''}${rule}`;
}

export interface WebResult extends Res {
  /** The path of the last request, including the base path. */
  finalPath: string;
}

/** A member's browser: a cookie jar keyed by cookie name, redirects, CSRF, htmx. */
export class Browser {
  private readonly jar = new Map<string, string>();
  private formCount = 0;

  constructor(
    readonly net: Net,
    readonly name: string,
    private readonly runId: string,
  ) {}

  private cookieHeader(): Record<string, string> {
    if (this.jar.size === 0) return {};
    return { Cookie: [...this.jar].map(([n, v]) => `${n}=${v}`).join('; ') };
  }

  private store(res: Res): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';').map((p) => p.trim());
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const maxAge = attributes.find((a) => /^max-age=/i.test(a));
      const expired = maxAge !== undefined && Number(maxAge.split('=')[1]) <= 0;
      const value = pair.slice(eq + 1);
      if (value === '' || expired) this.jar.delete(pair.slice(0, eq));
      else this.jar.set(pair.slice(0, eq), value);
    }
  }

  get signedIn(): boolean {
    return this.jar.has('mm_session');
  }

  private csrf(): string | null {
    const token = this.jar.get('mm_session');
    return token ? csrfToken(token) : null;
  }

  private target(location: string): string {
    return location.startsWith('http') ? location : `${this.net.origin}${location}`;
  }

  private async follow(
    first: Res,
    startPath: string,
    headers: Record<string, string>,
  ): Promise<WebResult> {
    let res = first;
    let at = startPath;
    for (let hop = 0; hop < 8; hop += 1) {
      const location =
        res.status >= 300 && res.status < 400
          ? res.headers.get('location')
          : res.headers.get('hx-redirect');
      if (!location) break;
      at = this.target(location);
      res = await this.net.raw('GET', at, { headers: { ...headers, ...this.cookieHeader() } });
      this.store(res);
    }
    return { ...res, finalPath: at };
  }

  async get(path: string, extra: Record<string, string> = {}): Promise<WebResult> {
    const headers = { Accept: 'text/html', ...extra };
    const res = await this.net.raw('GET', path, {
      headers: { ...headers, ...this.cookieHeader() },
    });
    this.store(res);
    return this.follow(res, path, headers);
  }

  /** POST a form like an htmx page does (`Origin`, `HX-Request`, `X-CSRF-Token`, `Idempotency-Key`). */
  async submit(
    path: string,
    fields: Record<string, string | string[]>,
    key?: string,
  ): Promise<WebResult> {
    this.formCount += 1;
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(fields)) {
      for (const v of Array.isArray(value) ? value : [value]) params.append(name, v);
    }
    const headers: Record<string, string> = {
      Accept: 'text/html',
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: this.net.origin,
      'HX-Request': 'true',
      'Idempotency-Key': key ?? `dr-${this.runId}-web-${this.name}-${this.formCount}`,
    };
    const csrf = this.csrf();
    if (csrf !== null) headers['X-CSRF-Token'] = csrf;
    const res = await this.net.raw('POST', path, {
      headers: { ...headers, ...this.cookieHeader() },
      body: params.toString(),
    });
    this.store(res);
    return this.follow(res, path, { Accept: 'text/html' });
  }
}
