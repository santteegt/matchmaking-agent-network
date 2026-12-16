import { invalidState, notFound, validationFailed, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Credential, Scope } from '../model/credential.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import {
  CREDENTIAL_LABEL_MAX,
  CREDENTIAL_LABEL_PATTERN,
  MEMBER_SCOPES,
  type IdentityContext,
} from './identityShared.js';
import { writeAudit } from './support/audit.js';

export interface CreateCredentialInput {
  /** Up to 64 characters; used for the harness count of the pilot report (SC-003). Blank is stored as null. */
  label?: string | null;
  /** A non-empty subset of `read`, `listings:write`, `negotiate`, `decide`; `admin` for admin members only. Default: the four member scopes. */
  scopes?: Scope[];
}

export interface CreatedCredential {
  credential: Credential;
  /** `mmk_` + 43 base64url characters: shown once, never stored (only its SHA-256 is). */
  token: string;
}

/** A credential as the agents page lists it. */
export interface CredentialView {
  id: string;
  label: string | null;
  prefix: string;
  scopes: Scope[];
  lastCheckinAt: number | null;
  createdAt: number;
  revokedAt: number | null;
  disabledAt: number | null;
  status: 'active' | 'revoked' | 'disabled';
}

const ALL_SCOPES: readonly Scope[] = [...MEMBER_SCOPES, 'admin'];

/**
 * Creates an agent credential for the caller (FR-005, FR-006; research R7; web-flows F4). Refused
 * with 409 `invalid_state` ("credential limit reached") when the member already holds
 * `max_credentials` agent credentials with `revoked_at IS NULL`; revoked credentials do not count.
 * The token is `mmk_` + `randomToken(32)` (43 base64url characters), stored as SHA-256 with an
 * 8-character prefix, returned once. Agents cannot mint credentials: the route set exposes this to
 * web sessions only (the owner authorises the agent).
 */
export function createCredential(
  uow: IdentityUnitOfWork,
  actor: Actor,
  input: CreateCredentialInput,
  ctx: IdentityContext,
): DomainError | CreatedCredential {
  if (actor.memberId === null) return notFound('No such member');
  const member = uow.members.findById(actor.memberId);
  if (!member) return notFound('No such member');

  const label = (input.label ?? '').trim();
  if (label.length > CREDENTIAL_LABEL_MAX) {
    return validationFailed(`label must be at most ${CREDENTIAL_LABEL_MAX} characters`);
  }
  // A label is structured data, not text: it reaches admins (overview, report keys) outside
  // `untrusted`, so it is constrained like a tag (implementation review 2026-11-09, F1).
  if (label !== '' && !CREDENTIAL_LABEL_PATTERN.test(label)) {
    return validationFailed(
      'label must be 1 to 32 characters: lowercase letters, digits, ".", "_" or "-", starting with a letter or digit (for example claude-code)',
    );
  }
  const requested = input.scopes ?? [...MEMBER_SCOPES];
  const scopes = ALL_SCOPES.filter((s) => requested.includes(s));
  if (scopes.length === 0 || scopes.length !== new Set(requested).size) {
    return validationFailed('scopes must be a non-empty subset of the known scopes');
  }
  if (scopes.includes('admin') && member.role !== 'admin') {
    return validationFailed('Only admin members can grant the admin scope');
  }
  if (uow.credentials.countActiveAgents(member.id) >= member.maxCredentials) {
    return invalidState('credential limit reached');
  }

  const token = `mmk_${ctx.deps.ids.randomToken(32)}`;
  const now = ctx.deps.clock.now();
  const credential = uow.credentials.insert({
    id: ctx.deps.ids.ulid(),
    memberId: member.id,
    kind: 'agent',
    label: label === '' ? null : label,
    tokenHash: ctx.deps.hasher.sha256Hex(token),
    tokenPrefix: token.slice(0, 8),
    scopes,
    expiresAt: null,
    revokedAt: null,
    disabledAt: null,
    disabledByMemberId: null,
    disabledReason: null,
    lastCheckinAt: null,
    previousCheckinAt: null,
    createdAt: now,
  });
  writeAudit(
    uow,
    {
      actor,
      action: 'credential.created',
      subjectKind: 'credential',
      subjectId: credential.id,
      visibility: 'admin',
      detail: { token_prefix: credential.tokenPrefix, scopes },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { credential, token };
}

/**
 * Revokes one of the caller's own agent credentials (FR-005). Anything else (another member's
 * credential, a web session, an unknown id) is 404. Revoking twice is harmless. The agent's next
 * request gets 401 `credential_revoked`, which the authenticator audits.
 */
export function revokeCredential(
  uow: IdentityUnitOfWork,
  actor: Actor,
  credentialId: string,
  ctx: IdentityContext,
): DomainError | Credential {
  const credential = uow.credentials.findById(credentialId);
  if (!credential || credential.kind !== 'agent' || credential.memberId !== actor.memberId) {
    return notFound('No such credential');
  }
  if (credential.revokedAt !== null) return credential;

  const now = ctx.deps.clock.now();
  uow.credentials.revoke(credentialId, now);
  writeAudit(
    uow,
    {
      actor,
      action: 'credential.revoked',
      subjectKind: 'credential',
      subjectId: credentialId,
      visibility: 'admin',
      detail: { token_prefix: credential.tokenPrefix },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { ...credential, revokedAt: now };
}

/** The caller's agent credentials, newest first, revoked ones included (agents page, web-flows F4). */
export function listCredentials(uow: IdentityUnitOfWork, actor: Actor): CredentialView[] {
  if (actor.memberId === null) return [];
  return uow.credentials.listAgentsForMember(actor.memberId).map((c) => ({
    id: c.id,
    label: c.label,
    prefix: c.tokenPrefix,
    scopes: c.scopes,
    lastCheckinAt: c.lastCheckinAt,
    createdAt: c.createdAt,
    revokedAt: c.revokedAt,
    disabledAt: c.disabledAt,
    status: c.revokedAt !== null ? 'revoked' : c.disabledAt !== null ? 'disabled' : 'active',
  }));
}
