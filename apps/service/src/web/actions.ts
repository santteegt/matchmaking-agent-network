import type { Context } from 'hono';
import { jsx, type Child } from 'hono/jsx';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ErrorBody } from '@mm/contracts';
import type { Config } from '../config.js';
import type { PendingMail } from '../identityCore.js';
import type { AppEnv } from '../http/context.js';
import { stamp } from '../http/errors.js';
import { ok, runMutationResult, type MutationFn, type MutationOptions } from '../http/mutation.js';
import { createMailer, renderMail } from '../mail/index.js';
import type { Mailer } from '../identityCore.js';
import { csrfMatches } from './csrf.js';
import { PortalContext } from './siteContext.js';
import { ThemeContext } from './themes/context.js';
import { resolveTheme } from './themes/index.js';
import type { WebSession } from './session.js';

export { ok };

/** The Hono context of a web handler. */
export type WebContext = Context<AppEnv>;

/** `{BASE_PATH}{path}`: every internal link and redirect goes through here. */
export const webPath = (c: WebContext, path: string): string =>
  `${c.get('deps').config.basePath}${path}`;

/**
 * Redirects after a successful POST. An htmx request cannot follow a 303 into its swap target, so
 * it gets 200 with `HX-Redirect` (a full page navigation); any other client gets `303 See Other`.
 */
export function redirectTo(c: WebContext, location: string): Response {
  if (c.req.header('hx-request') === 'true') {
    c.header('HX-Redirect', location);
    return c.body(null, 200);
  }
  return c.redirect(location, 303);
}

/**
 * The checks every web `POST` must pass before anything changes (web-flows "Conventions"): `Origin`
 * equals `PUBLIC_ORIGIN`, and with a session the `X-CSRF-Token` header equals the token derived from
 * the session. Returns the 403 response, or null when the request may proceed. Flows without a
 * session (`/join`, `/signin`, `/auth/link`) have no CSRF token and rely on `Origin` plus their
 * single-use natural key.
 */
export function guardWebPost(c: WebContext, session: WebSession | null): Response | null {
  const { config } = c.get('deps');
  const origin = c.req.header('origin');
  const csrfOk = session === null || csrfMatches(session.token, c.req.header('x-csrf-token'));
  if (origin !== config.publicOrigin || !csrfOk) {
    c.header('Cache-Control', 'no-store');
    return c.text('Forbidden: missing or wrong origin or CSRF token', 403);
  }
  return null;
}

export type WebMutationResult =
  | { ok: true; body: Record<string, unknown>; replayed: boolean }
  | { ok: false; status: number; error: ErrorBody };

/**
 * Runs a signed-in web mutation through the same core runner as the API (`runMutation`, T039;
 * `packages/core/src/runner/`): one
 * `BEGIN IMMEDIATE` transaction with the idempotency replay (`Idempotency-Key` from the form's
 * `hx-headers`), limits, the use case, and audit, so web and API share guards and records (FR-009).
 * It returns the outcome as data for the page to render instead of a JSON response.
 *
 * Secrets (a new agent token) must not be returned in `ok(...)`: the runner stores that body for
 * replay. Hand them out through a closure variable instead.
 */
export async function runWebMutation(
  c: WebContext,
  fn: MutationFn,
  options: MutationOptions = {},
): Promise<WebMutationResult> {
  const result = await runMutationResult(c, options, fn);
  stamp(c);
  const json = (result.body === '' ? {} : JSON.parse(result.body)) as Record<string, unknown>;
  if (result.status >= 200 && result.status < 300) {
    return { ok: true, body: json, replayed: result.replayed };
  }
  if (result.retryAfterSeconds !== null) c.header('Retry-After', String(result.retryAfterSeconds));
  return { ok: false, status: result.status, error: json as unknown as ErrorBody };
}

export const asStatus = (status: number): ContentfulStatusCode => status as ContentfulStatusCode;

/** One mailer per app, created on first use (a console mailer in development). */
const MAILERS = new WeakMap<object, Mailer>();
function mailerFor(c: WebContext): Mailer {
  const deps = c.get('deps');
  let mailer = MAILERS.get(deps);
  if (!mailer) {
    mailer = (deps.mailer as Mailer | undefined) ?? createMailer(deps.config);
    MAILERS.set(deps, mailer);
  }
  return mailer;
}

/**
 * Sends a one-time-link mail after the transaction has committed. The call is not awaited: the
 * response time must not tell whether an e-mail is known (F3), a failure is logged without the
 * link and is not retried (research R6).
 */
export function dispatchMail(c: WebContext, mail: PendingMail | null): void {
  if (mail === null) return;
  const deps = c.get('deps');
  const requestId = c.get('requestId');
  const message = renderMail(mail, deps.config.communityName);
  // `send` is called synchronously (so a capturing mailer sees it before the response is returned)
  // and its outcome is handled out of band.
  let sending: Promise<void>;
  try {
    sending = mailerFor(c).send(message);
  } catch (error) {
    sending = Promise.reject(error);
  }
  sending.catch((error: unknown) => {
    deps.logger.error(
      {
        request_id: requestId,
        kind: mail.kind,
        err: error instanceof Error ? error.name : 'mail error',
      },
      'mail send failed',
    );
  });
}

/** True for requests made by htmx (they swap a fragment; others get the full page). */
export const isHtmx = (c: WebContext): boolean => c.req.header('hx-request') === 'true';

/** A fresh `Idempotency-Key` for one rendered form (web-flows "Conventions"). */
export const newFormKey = (c: WebContext): string => `web-${c.get('deps').ids.randomToken(12)}`;

/**
 * A 403 for an audited GET reached from another site (review F3): browsers send `Sec-Fetch-Site`
 * on every request, `same-origin` for the app's own links and `none` for a typed address or a
 * bookmark. Any other value present (`cross-site`, `same-site`) is refused before anything is
 * read or audited. A client that omits the header (not a browser) passes: it cannot ride a
 * victim's cookie.
 */
export function refuseCrossSite(c: WebContext): Response | null {
  const site = c.req.header('sec-fetch-site');
  if (site === undefined || site === 'same-origin' || site === 'none') return null;
  c.header('Cache-Control', 'no-store');
  return c.text('This request must start on this site.', 403);
}

/** The origin of `PORTAL_ISSUER`, the only other origin allowed to frame guest pages; null without a portal. */
export function portalOrigin(config: Config): string | null {
  return config.portal ? new URL(config.portal.issuer).origin : null;
}

export interface HtmlOptions {
  status?: number;
  /**
   * Guest pages may be framed by the Portal origin only (the Portal embed; review S14); signed-in
   * pages and the one-time link pages never are.
   */
  framable?: boolean;
}

/**
 * Sends an HTML page or fragment with the headers every web response carries: `no-store` (pages
 * hold session state and link tokens), `Referrer-Policy: no-referrer` (the one-time link token is
 * in the URL), a CSP that allows only this origin's scripts, and `nosniff`.
 */
export function htmlResponse(c: WebContext, node: unknown, options: HtmlOptions = {}): Response {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Content-Type-Options', 'nosniff');
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
  ];
  if (options.framable) {
    // `X-Frame-Options` cannot express an allow-list, so it stays absent here (S14).
    const origin = portalOrigin(c.get('deps').config);
    csp.push(`frame-ancestors 'self'${origin ? ` ${origin}` : ''}`);
  } else {
    csp.push("frame-ancestors 'none'");
    c.header('X-Frame-Options', 'DENY');
  }
  c.header('Content-Security-Policy', csp.join('; '));
  // The active theme pack travels in a hono/jsx context, so no page passes it down by hand.
  const { webTheme, communityName, portal } = c.get('deps').config;
  const pack = resolveTheme(webTheme, communityName);
  const themed = jsx(ThemeContext.Provider, { value: pack, children: node as Child });
  const site = portal ? { name: portal.name, url: portal.url } : null;
  const body = String(jsx(PortalContext.Provider, { value: site, children: themed }));
  // Pages carry the doctype; htmx fragments (no `<html>`) do not.
  return c.html(
    body.startsWith('<html') ? `<!DOCTYPE html>${body}` : body,
    asStatus(options.status ?? 200),
  );
}
