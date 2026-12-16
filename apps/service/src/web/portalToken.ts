import { jwtVerify } from 'jose';
import type { PortalLaunchClaims } from '../identityCore.js';
import type { Config } from '../config.js';

export const LAUNCH_TOKEN_TYP = 'portal_module_launch';
/** Portal signs for 120 s by default; the callback accepts clocks 120 s apart (research R5). */
export const CLOCK_TOLERANCE_SECONDS = 120;
/** `exp - iat` may not exceed 10 minutes. */
export const MAX_LIFETIME_SECONDS = 600;
const MAX_TOKEN_LENGTH = 4096;

export type LaunchVerification =
  { ok: true; claims: PortalLaunchClaims } | { ok: false; reason: string };

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max);
  return typeof value === 'string' && value !== '' ? value.slice(0, max) : undefined;
};

/**
 * Verifies a Portal module launch token exactly as research R5 and tasks T080 state, and returns the
 * claims or a short non-secret reason (for the log; never the token):
 *
 * - `jose` `jwtVerify`, algorithm HS256 only (`none` and `HS512` fail), the shared secret
 *   `MATCHMAKER_MODULE_LAUNCH_SECRET`, `issuer = PORTAL_ISSUER`, `audience = PORTAL_MODULE_SLUG`, required claims
 *   `exp`, `iat`, `jti`, `sub`, `clockTolerance` 120 s, evaluated at `now` (the injected clock);
 * - then `typ === "portal_module_launch"`, `moduleSlug === PORTAL_MODULE_SLUG`, `sub` matching
 *   `user:<digits>`, `exp - iat <= 600`, `iat` at most 120 s ahead of the clock and `exp` at most 720 s ahead (review S10).
 *
 * Admission is Portal's decision: the module record sets `launchRequiredRoles: ["member"]`, so only
 * guild members receive a token (owner decision 2026-11-09); the token carries no role and this
 * service checks none. The token is never logged, stored, used as a session or sent to Portal.
 */
export async function verifyLaunchToken(
  token: string,
  portal: NonNullable<Config['portal']>,
  now: Date,
): Promise<LaunchVerification> {
  if (token === '' || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'malformed' };
  let payload;
  try {
    ({ payload } = await jwtVerify(token, new TextEncoder().encode(portal.launchSecret), {
      algorithms: ['HS256'],
      issuer: portal.issuer,
      audience: portal.moduleSlug,
      requiredClaims: ['exp', 'iat', 'jti', 'sub'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
    }));
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.name : 'verify_failed' };
  }

  if (payload.typ !== LAUNCH_TOKEN_TYP) return { ok: false, reason: 'typ' };
  if (payload.moduleSlug !== portal.moduleSlug) return { ok: false, reason: 'module_slug' };
  const { sub, jti, exp, iat } = payload;
  if (typeof sub !== 'string' || !/^user:\d{1,20}$/.test(sub)) return { ok: false, reason: 'sub' };
  if (typeof jti !== 'string' || jti === '' || jti.length > 200)
    return { ok: false, reason: 'jti' };
  if (typeof exp !== 'number' || typeof iat !== 'number') return { ok: false, reason: 'times' };
  if (exp - iat > MAX_LIFETIME_SECONDS) return { ok: false, reason: 'lifetime' };
  // jose checks `iat` only with `maxTokenAge`, so a token minted for the future would verify when
  // its time comes (review S10): refuse `iat` ahead of the clock beyond the tolerance, and an
  // `exp` further out than the longest lifetime plus the tolerance.
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (iat > nowSeconds + CLOCK_TOLERANCE_SECONDS) return { ok: false, reason: 'iat_future' };
  if (exp - nowSeconds > MAX_LIFETIME_SECONDS + CLOCK_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'lifetime' };
  }

  const claims: PortalLaunchClaims = { iss: portal.issuer, sub, jti, exp };
  const name = text(payload.name, 200);
  const handle = text(payload.handle, 100);
  const profileID = text(payload.profileID, 100);
  const userID = text(payload.userID, 100);
  if (name !== undefined) claims.name = name;
  if (handle !== undefined) claims.handle = handle;
  if (profileID !== undefined) claims.profileID = profileID;
  if (userID !== undefined) claims.userID = userID;
  return { ok: true, claims };
}
