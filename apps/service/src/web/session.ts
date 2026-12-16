import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Actor, Credential, Member } from '@mm/core';
import type { Config } from '../config.js';
import { SESSION_COOKIE, createAuthenticate } from '../http/auth.js';
import type { AppEnv } from '../http/context.js';
import { csrfToken } from './csrf.js';

/** A signed-in web visitor: the `mm_session` cookie resolved to a `web_session` credential. */
export interface WebSession {
  /** The raw `mms_` session token from the cookie (never rendered; only the CSRF token derives from it). */
  token: string;
  csrf: string;
  actor: Actor;
  credential: Credential;
  member: Member;
}

/** 12 hours, like the credential's own expiry (web-flows "Conventions"). */
const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

/** `Path={BASE_PATH}` (`/` when the service runs at the root). */
const cookiePath = (config: Config): string => config.basePath || '/';

/**
 * Sets `mm_session` with `HttpOnly; Secure; SameSite=Lax; Path={BASE_PATH}` and a 12 h lifetime;
 * `Secure` is dropped only when `SECURE_COOKIES=false` (local http development).
 */
export function setSessionCookie(c: Context<AppEnv>, config: Config, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'Lax',
    path: cookiePath(config),
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(c: Context<AppEnv>, config: Config): void {
  deleteCookie(c, SESSION_COOKIE, {
    path: cookiePath(config),
    secure: config.secureCookies,
  });
}

const SESSIONS = new WeakMap<object, WebSession | null>();

/**
 * Resolves the `mm_session` cookie through the same authenticator as the API (T038), as a
 * `web_session` credential only, and lets members in `pending_handle` through (the handle
 * chooser). Returns null for a guest: no cookie, or a cookie that is unknown, revoked, disabled or
 * expired (those refusals are audited by the authenticator, and the cookie is cleared so it does
 * not repeat). Resolved once per request.
 */
export async function loadSession(c: Context<AppEnv>): Promise<WebSession | null> {
  const cached = SESSIONS.get(c.req.raw);
  if (cached !== undefined) return cached;

  const token = getCookie(c, SESSION_COOKIE);
  let session: WebSession | null = null;
  if (token) {
    try {
      await createAuthenticate({ allowPendingHandle: true, allowCookie: true })(
        c,
        async () => undefined,
      );
      const credential = c.get('credential');
      const noBearer = c.req.header('authorization') === undefined;
      if (credential.kind === 'web_session' && noBearer) {
        session = {
          token,
          csrf: csrfToken(token),
          actor: c.get('actor'),
          credential,
          member: c.get('member'),
        };
      }
    } catch {
      clearSessionCookie(c, c.get('deps').config);
    }
  }
  SESSIONS.set(c.req.raw, session);
  return session;
}

/**
 * For pages of active members: the session, or the redirect to send instead (the guest landing
 * without a session, the handle chooser for a member still in `pending_handle`). Later stories'
 * pages use this too.
 */
export async function requireActiveSession(
  c: Context<AppEnv>,
): Promise<{ session: WebSession } | { redirect: Response }> {
  const base = c.get('deps').config.basePath;
  const session = await loadSession(c);
  if (!session) return { redirect: c.redirect(`${base}/`, 303) };
  if (session.member.status === 'pending_handle') {
    return { redirect: c.redirect(`${base}/app/handle`, 303) };
  }
  return { session };
}
