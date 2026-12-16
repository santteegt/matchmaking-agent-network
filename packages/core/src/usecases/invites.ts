import {
  insufficientScope,
  invalidState,
  notFound,
  validationFailed,
  type DomainError,
} from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Invite } from '../model/member.js';
import type { IdentityUnitOfWork, InviteWithRedeemer } from '../ports/identity.js';
import { DISCORD_HANDLE_MAX, type IdentityContext } from './identityShared.js';
import { writeAudit } from './support/audit.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const INVITE_DEFAULT_EXPIRES_IN_DAYS = 7;
export const INVITE_DEFAULT_MAX_CREDENTIALS = 3;

export interface IssueInviteInput {
  /** The member's Discord handle, up to 64 characters (FR-002). */
  discordHandle: string;
  /** 1 to 30, default 7. */
  expiresInDays?: number;
  /** 1 to 10, default 3 (US2 scenario 4). */
  maxCredentials?: number;
}

export interface IssuedInvite {
  invite: Invite;
  /** The only time the code exists in clear; the database holds its SHA-256. */
  code: string;
}

function requireAdmin(actor: Actor): DomainError | null {
  return actor.role === 'admin' ? null : insufficientScope('This operation requires an admin');
}

function intInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Issues an invite (FR-002, data-model "invites"; admin only). The code is `randomToken(20)` shown
 * once, stored as `code_hash` (SHA-256) plus an 8-character `code_prefix`. Audit `admin.invite_issued`
 * (admin visibility) carries the invite id and limits, never the code or the Discord handle.
 */
export function issueInvite(
  uow: IdentityUnitOfWork,
  actor: Actor,
  input: IssueInviteInput,
  ctx: IdentityContext,
): DomainError | IssuedInvite {
  const denied = requireAdmin(actor);
  if (denied) return denied;

  const discordHandle = input.discordHandle.trim();
  const expiresInDays = input.expiresInDays ?? INVITE_DEFAULT_EXPIRES_IN_DAYS;
  const maxCredentials = input.maxCredentials ?? INVITE_DEFAULT_MAX_CREDENTIALS;
  if (discordHandle === '' || discordHandle.length > DISCORD_HANDLE_MAX) {
    return validationFailed(`discord_handle must be 1 to ${DISCORD_HANDLE_MAX} characters`);
  }
  if (!intInRange(expiresInDays, 1, 30)) {
    return validationFailed('expires_in_days must be an integer from 1 to 30');
  }
  if (!intInRange(maxCredentials, 1, 10)) {
    return validationFailed('max_credentials must be an integer from 1 to 10');
  }
  if (actor.memberId === null) return insufficientScope('An admin member is required');

  const now = ctx.deps.clock.now();
  const code = ctx.deps.ids.randomToken(20);
  const invite = uow.invites.insert({
    id: ctx.deps.ids.ulid(),
    codeHash: ctx.deps.hasher.sha256Hex(code),
    codePrefix: code.slice(0, 8),
    discordHandle,
    expiresAt: now + expiresInDays * DAY_MS,
    maxCredentials,
    createdByMemberId: actor.memberId,
    redeemedAt: null,
    redeemedByMemberId: null,
    revokedAt: null,
    createdAt: now,
  });
  writeAudit(
    uow,
    {
      actor,
      action: 'admin.invite_issued',
      subjectKind: 'invite',
      subjectId: invite.id,
      visibility: 'admin',
      detail: {
        code_prefix: invite.codePrefix,
        expires_in_days: expiresInDays,
        max_credentials: maxCredentials,
      },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { invite, code };
}

/** Lists invites with the redeemer's handle (admin only; newest first). */
export function listInvites(
  uow: IdentityUnitOfWork,
  actor: Actor,
): DomainError | InviteWithRedeemer[] {
  return requireAdmin(actor) ?? uow.invites.list();
}

/**
 * Revokes an unredeemed invite (admin web page only; there is no API path in v0.1).
 * Revoking twice is harmless; revoking a redeemed invite is 409 `invalid_state`.
 */
export function revokeInvite(
  uow: IdentityUnitOfWork,
  actor: Actor,
  inviteId: string,
  ctx: IdentityContext,
): DomainError | Invite {
  const denied = requireAdmin(actor);
  if (denied) return denied;
  const invite = uow.invites.list().find((i) => i.id === inviteId);
  if (!invite) return notFound('No such invite');
  if (invite.redeemedAt !== null) return invalidState('This invite was already redeemed');
  if (invite.revokedAt !== null) return invite;

  const now = ctx.deps.clock.now();
  uow.invites.revoke(inviteId, now);
  writeAudit(
    uow,
    {
      actor,
      action: 'admin.invite_revoked',
      subjectKind: 'invite',
      subjectId: inviteId,
      visibility: 'admin',
      detail: { code_prefix: invite.codePrefix },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { ...invite, revokedAt: now };
}
