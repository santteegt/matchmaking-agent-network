import { randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { DEV_LAUNCH_SECRET } from '../config.js';

/**
 * Signs a Portal-style module launch token (HS256) for tests and the `portal:dev-token` CLI
 * (tasks T064, T124). It mirrors what Portal's `/api/modules/<slug>/launch` signs: `typ:
 * "portal_module_launch"`, `aud` and `moduleSlug` = the module slug, `iss` = the Portal issuer,
 * `sub: "user:<id>"`, a random `jti`, `iat` now, `exp` now + 120 s, and the optional `name`,
 * `handle` and `profileID` claims. Development only: never import this from production code paths.
 */
export interface LaunchTokenOptions {
  /** Shared HS256 secret; default `MATCHMAKER_MODULE_LAUNCH_SECRET` or the development secret. */
  secret?: string;
  /** JWS algorithm; default HS256. HS512 and the unsecured `none` are used to test refusals. */
  algorithm?: string;
  issuer?: string;
  moduleSlug?: string;
  /** Epoch seconds for `iat`; default now. */
  now?: number;
  /** Seconds from `iat` to `exp`; default 120. */
  ttlSeconds?: number;
  /** Claim overrides, applied last; `undefined` removes the claim (e.g. `{ jti: undefined }`). */
  claims?: Record<string, unknown>;
  /** Shorthands for the common optional claims. */
  sub?: string;
  name?: string;
  handle?: string;
  profileID?: string;
  userID?: string;
}

export const DEFAULT_ISSUER = 'https://portal.raidguild.org';
export const DEFAULT_MODULE_SLUG = 'matchmaker-network';

export async function signLaunchToken(overrides: LaunchTokenOptions = {}): Promise<string> {
  const slug = overrides.moduleSlug ?? process.env.PORTAL_MODULE_SLUG ?? DEFAULT_MODULE_SLUG;
  const iat = overrides.now ?? Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    typ: 'portal_module_launch',
    moduleSlug: slug,
    aud: slug,
    iss: overrides.issuer ?? process.env.PORTAL_ISSUER ?? DEFAULT_ISSUER,
    sub: overrides.sub ?? 'user:13',
    jti: randomBytes(12).toString('hex'),
    iat,
    exp: iat + (overrides.ttlSeconds ?? 120),
  };
  if (overrides.name !== undefined) payload.name = overrides.name;
  if (overrides.handle !== undefined) payload.handle = overrides.handle;
  if (overrides.profileID !== undefined) payload.profileID = overrides.profileID;
  if (overrides.userID !== undefined) payload.userID = overrides.userID;
  for (const [key, value] of Object.entries(overrides.claims ?? {})) {
    if (value === undefined) delete payload[key];
    else payload[key] = value;
  }

  const secret = new TextEncoder().encode(
    overrides.secret ?? process.env.MATCHMAKER_MODULE_LAUNCH_SECRET ?? DEV_LAUNCH_SECRET,
  );
  const algorithm = overrides.algorithm ?? 'HS256';
  if (algorithm === 'none') {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${part({ alg: 'none', typ: 'JWT' })}.${part(payload)}.`;
  }
  return new SignJWT(payload).setProtectedHeader({ alg: algorithm }).sign(secret);
}
