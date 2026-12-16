import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  credentialDisabled,
  credentialRevoked,
  insufficientScope,
  unauthorized,
  type Actor,
  type Credential,
  type DomainError,
  type Member,
  type Scope,
  writeAudit,
} from '@mm/core';
import type { AppDeps, AppEnv } from './context.js';

export const SESSION_COOKIE = 'mm_session';

/** `mmk_` agent tokens and `mms_` web-session tokens, base64url body (research R7). */
const TOKEN_SHAPE = /^mm[ks]_[A-Za-z0-9_-]{16,200}$/;
const BEARER = /^Bearer[ \t]+(\S+)$/i;

export interface AuthOptions {
  /**
   * Let a member in `pending_handle` through (only the web handle chooser needs this, web-flows F1).
   * Everything else answers 403 `insufficient_scope` to such members.
   */
  allowPendingHandle?: boolean;
  /**
   * Also accept the `mm_session` cookie. Only the web pages set this; the API (`/v1/*`) takes
   * `Authorization: Bearer` alone, so a cross-site navigation carrying the cookie reaches no API
   * route (MVP review S11).
   */
  allowCookie?: boolean;
}

/**
 * The raw token from `Authorization: Bearer` or, only when `allowCookie` is set and the header is
 * absent, the `mm_session` cookie.
 */
export function extractToken(c: Context, allowCookie = false): string | null {
  const header = c.req.header('authorization');
  const raw =
    header !== undefined
      ? (BEARER.exec(header.trim())?.[1] ?? null)
      : allowCookie
        ? (getCookie(c, SESSION_COOKIE) ?? null)
        : null;
  return raw !== null && TOKEN_SHAPE.test(raw) ? raw : null;
}

/**
 * The scopes an actor really holds: `admin` counts only for members whose role is `admin` (research
 * R7). A web session is the member in person, so an admin's session carries `admin` even when the
 * credential was minted before the promotion (an e-mail bootstrap lands when the verify link is used,
 * after the `/join` session exists; review S1). Agent credentials keep exactly the scopes granted.
 */
export function effectiveScopes(credential: Credential, member: Member): Scope[] {
  const scopes = credential.scopes.filter((s) => s !== 'admin' || member.role === 'admin');
  if (credential.kind === 'web_session' && member.role === 'admin' && !scopes.includes('admin')) {
    scopes.push('admin');
  }
  return scopes;
}

export function buildActor(credential: Credential, member: Member): Actor {
  return {
    kind: credential.kind === 'web_session' ? 'web' : 'agent',
    memberId: member.id,
    credentialId: credential.id,
    scopes: effectiveScopes(credential, member),
    role: member.role,
    communityId: member.communityId,
  };
}

/** The same actor attributed as an admin intervention (audit `actor_kind: admin`, FR-038). */
export function asAdmin(actor: Actor): Actor {
  return { ...actor, kind: 'admin' };
}

export function hasScope(actor: Actor, scope: Scope): boolean {
  if (scope === 'admin' && actor.role !== 'admin') return false;
  return actor.scopes.includes(scope);
}

/** One `credential.refused_*` audit row per token prefix per window (review S15). */
export const REFUSAL_AUDIT_WINDOW_MS = 15 * 60 * 1000;
const refusalAudits = new WeakMap<object, Map<string, number>>();

/** True when a refusal of this credential should be audited now; the first one always is. */
function shouldAuditRefusal(deps: AppDeps, credential: Credential): boolean {
  let seen = refusalAudits.get(deps);
  if (!seen) {
    seen = new Map();
    refusalAudits.set(deps, seen);
  }
  const now = deps.clock.now();
  if (seen.size > 10_000) {
    for (const [prefix, at] of seen) if (now - at >= REFUSAL_AUDIT_WINDOW_MS) seen.delete(prefix);
  }
  const last = seen.get(credential.tokenPrefix);
  if (last !== undefined && now - last >= 0 && now - last < REFUSAL_AUDIT_WINDOW_MS) return false;
  seen.set(credential.tokenPrefix, now);
  return true;
}

function refusal(
  deps: AppDeps,
  c: Context<AppEnv>,
  credential: Credential,
  action:
    'credential.refused_revoked' | 'credential.refused_disabled' | 'credential.refused_expired',
  error: DomainError,
): never {
  // Its own small transaction (FR-005); the refusal is thrown after the audit row has committed.
  // A looping holder of a dead token is audited once per window, not once per request (S15).
  if (shouldAuditRefusal(deps, credential)) {
    deps.repository.transactions.immediate((uow) => {
      writeAudit(
        uow,
        {
          actor: {
            kind: credential.kind === 'web_session' ? 'web' : 'agent',
            memberId: credential.memberId,
            credentialId: credential.id,
          },
          action,
          subjectKind: 'credential',
          subjectId: credential.id,
          visibility: 'admin',
          detail: { credential_kind: credential.kind, token_prefix: credential.tokenPrefix },
          requestId: c.get('requestId'),
        },
        deps,
      );
    });
  }
  throw error;
}

/**
 * Resolves the credential (by SHA-256 `token_hash` within the community) and sets `c.var.actor`,
 * `c.var.credential` and `c.var.member`. Refusals (FR-005): missing or unknown 401 `unauthorized`;
 * revoked 401 `credential_revoked`; disabled 403 `credential_disabled`; expired 401 `unauthorized`
 * (each of the last three audited with visibility `admin`); a member in `pending_handle` 403
 * `insufficient_scope`.
 */
export function createAuthenticate(options: AuthOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const deps = c.get('deps');
    const token = extractToken(c, options.allowCookie === true);
    if (token === null) throw unauthorized('A valid credential is required');

    const tokenHash = deps.hasher.sha256Hex(token);
    const found = deps.repository.transactions.read((uow) => {
      const credential = uow.auth.findCredentialByTokenHash(tokenHash);
      const member = credential ? uow.auth.findMemberById(credential.memberId) : null;
      return { credential, member };
    });
    const { credential, member } = found;
    if (!credential || !member) throw unauthorized('A valid credential is required');

    const now = deps.clock.now();
    if (credential.revokedAt !== null) {
      refusal(
        deps,
        c,
        credential,
        'credential.refused_revoked',
        credentialRevoked('This credential was revoked'),
      );
    }
    if (credential.disabledAt !== null) {
      refusal(
        deps,
        c,
        credential,
        'credential.refused_disabled',
        credentialDisabled('This credential was disabled by an administrator'),
      );
    }
    if (credential.expiresAt !== null && credential.expiresAt <= now) {
      refusal(
        deps,
        c,
        credential,
        'credential.refused_expired',
        unauthorized('This credential has expired'),
      );
    }
    if (member.status === 'pending_handle' && !options.allowPendingHandle) {
      throw insufficientScope('Choose a handle before using the service');
    }

    c.set('credential', credential);
    c.set('member', member);
    c.set('actor', buildActor(credential, member));
    await next();
  };
}

/** The default: members must be `active`. */
export const authenticate: MiddlewareHandler<AppEnv> = createAuthenticate();

/**
 * 403 `insufficient_scope` unless the actor holds every listed scope; `admin` counts only for
 * members whose role is `admin` (research R7). Mount after `authenticate`.
 */
export function requireScope(...scopes: Scope[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const actor = c.get('actor');
    if (!actor) throw unauthorized('A valid credential is required');
    for (const scope of scopes) {
      if (!hasScope(actor, scope))
        throw insufficientScope(`This operation requires the ${scope} scope`);
    }
    await next();
  };
}
