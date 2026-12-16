import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The CSRF token (web-flows "Conventions"): base64url(HMAC-SHA256(key = the raw session token,
 * message = "mm-csrf")). It is derived, so nothing extra is stored, and it dies with the session.
 * The page carries it in `<meta name="csrf-token">`; htmx sends it as `X-CSRF-Token`.
 */
export function csrfToken(sessionToken: string): string {
  return createHmac('sha256', sessionToken).update('mm-csrf').digest('base64url');
}

/** Constant-time comparison of the presented header with the token derived from the session. */
export function csrfMatches(sessionToken: string, presented: string | undefined): boolean {
  if (presented === undefined || presented === '') return false;
  const expected = Buffer.from(csrfToken(sessionToken));
  const given = Buffer.from(presented);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
