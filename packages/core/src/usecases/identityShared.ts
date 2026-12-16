import type { Actor } from '../model/actor.js';
import type { Credential, Scope } from '../model/credential.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import type { UseCaseDeps } from './support/deps.js';
import type { AdminBootstrapConfig } from './support/adminBootstrap.js';

/** Web sessions last 12 hours (web-flows "Conventions", research R7). */
export const WEB_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** One-time links last 15 minutes (research R6). */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
/** `launch_jtis` rows are kept until `exp + 120 s` (research R5). */
export const LAUNCH_JTI_GRACE_MS = 120 * 1000;

/** The four scopes a member may hold; `admin` is added for admins only (research R7). */
export const MEMBER_SCOPES: readonly Scope[] = ['read', 'listings:write', 'negotiate', 'decide'];

export const CREDENTIAL_LABEL_MAX = 64;
/** Labels are tags, like listing tags: structured, so they may appear outside `untrusted` (review F1). */
export const CREDENTIAL_LABEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
export const CONTACT_MAX = 200;
export const DISCORD_HANDLE_MAX = 64;

/** What the identity use cases need beyond the repositories: configuration values. */
export interface IdentityConfig extends AdminBootstrapConfig {
  /** `DEFAULT_MAX_CREDENTIALS`: the credential limit of Portal-admitted members. */
  defaultMaxCredentials: number;
  /** `PUBLIC_ORIGIN` plus `BASE_PATH`, no trailing slash: the prefix of every link in mail. */
  appBaseUrl: string;
}

export interface IdentityContext {
  deps: UseCaseDeps;
  config: IdentityConfig;
  requestId?: string | null;
}

/** A one-time-link mail the adapter renders and sends after the transaction commits (R6). */
export interface PendingMail {
  kind: 'verify_email' | 'sign_in';
  to: string;
  /** `{PUBLIC_ORIGIN}{BASE_PATH}/auth/link?token=...`; contains the raw token: never log it. */
  link: string;
  handle: string | null;
}

/** The `Actor` of a signed-in web session; an admin's session always carries `admin` (see the HTTP authenticator). */
export function webActor(member: Member, credential: Credential): Actor {
  const scopes = credential.scopes.filter((s) => s !== 'admin' || member.role === 'admin');
  if (member.role === 'admin' && !scopes.includes('admin')) scopes.push('admin');
  return {
    kind: 'web',
    memberId: member.id,
    credentialId: credential.id,
    scopes,
    role: member.role,
    communityId: member.communityId,
  };
}

/** A web actor without a credential (steps that happen before a session exists). */
export function memberActor(member: Member): Actor {
  return {
    kind: 'web',
    memberId: member.id,
    credentialId: null,
    scopes: [],
    role: member.role,
    communityId: member.communityId,
  };
}

/** The scopes of a new web session: the four member scopes, plus `admin` for admins. */
export function sessionScopes(member: Member): Scope[] {
  return member.role === 'admin' ? [...MEMBER_SCOPES, 'admin'] : [...MEMBER_SCOPES];
}

/**
 * Creates a `web_session` credential (`mms_` + 43 base64url characters, SHA-256 stored, 12 hours)
 * for `member` and returns it with the raw token (shown to nobody; it goes into the cookie).
 */
export function createWebSession(
  uow: IdentityUnitOfWork,
  member: Member,
  ctx: IdentityContext,
): { credential: Credential; token: string } {
  const token = `mms_${ctx.deps.ids.randomToken(32)}`;
  const now = ctx.deps.clock.now();
  const credential = uow.credentials.insert({
    id: ctx.deps.ids.ulid(),
    memberId: member.id,
    kind: 'web_session',
    label: null,
    tokenHash: ctx.deps.hasher.sha256Hex(token),
    tokenPrefix: token.slice(0, 8),
    scopes: sessionScopes(member),
    expiresAt: now + WEB_SESSION_TTL_MS,
    revokedAt: null,
    disabledAt: null,
    disabledByMemberId: null,
    disabledReason: null,
    lastCheckinAt: null,
    previousCheckinAt: null,
    createdAt: now,
  });
  return { credential, token };
}

/** Creates a magic-link token (256 bits, stored as SHA-256) and returns the raw token. */
export function createMagicLink(
  uow: IdentityUnitOfWork,
  member: Member,
  purpose: 'verify_email' | 'sign_in',
  ctx: IdentityContext,
): string {
  const token = ctx.deps.ids.randomToken(32);
  const now = ctx.deps.clock.now();
  uow.magicLinks.insert({
    tokenHash: ctx.deps.hasher.sha256Hex(token),
    memberId: member.id,
    purpose,
    expiresAt: now + MAGIC_LINK_TTL_MS,
    createdAt: now,
  });
  return token;
}

export function magicLinkUrl(config: IdentityConfig, token: string): string {
  return `${config.appBaseUrl}/auth/link?token=${token}`;
}

/** A pragmatic e-mail shape check (one `@`, no spaces, a dot in the domain); delivery proves the rest. */
export function isPlausibleEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
