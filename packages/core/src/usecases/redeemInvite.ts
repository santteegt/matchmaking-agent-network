import { err, handleTaken, invalidState, validationFailed, type DomainError } from '../errors.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import { validateHandle } from '../rules/handle.js';
import {
  DISCORD_HANDLE_MAX,
  createMagicLink,
  createWebSession,
  isPlausibleEmail,
  magicLinkUrl,
  webActor,
  type IdentityContext,
  type PendingMail,
} from './identityShared.js';
import { applyAdminBootstrap } from './support/adminBootstrap.js';
import { writeAudit } from './support/audit.js';

export type InviteRefusalReason = 'unknown' | 'used' | 'revoked' | 'expired' | 'unusable';

export interface RedeemInviteInput {
  code: string;
  handle: string;
  email: string;
  /**
   * The member behind the request's session cookie, if any. When it is a Portal-admitted member
   * without an invite, the invite is attached to that member and no second member is created
   * (spec edge case "Portal user also holding an invite").
   */
  currentMemberId?: string | null;
}

export interface RedeemInviteResult {
  member: Member;
  /** The raw `mms_` session token for the cookie. */
  sessionToken: string;
  /** True when the invite was attached to the current Portal member instead of creating one. */
  attached: boolean;
  /** The `verify_email` link to send after commit; null when the member's e-mail is already verified. */
  mail: PendingMail | null;
}

/** The refusal for a code that cannot be redeemed; `details.reason` says why (for the web page). */
function inviteRefused(reason: InviteRefusalReason): DomainError {
  const message =
    reason === 'used'
      ? 'This invite code was already used'
      : reason === 'expired'
        ? 'This invite code has expired'
        : reason === 'revoked'
          ? 'This invite code was revoked'
          : reason === 'unusable'
            ? 'This invite cannot be used with these details. Check them, or ask the admin who invited you.'
            : 'This invite code is not valid';
  return err('invalid_state', message, { details: { reason } });
}

/**
 * Redeems an invite (FR-002, FR-002b; data-model "invites"; web-flows F2), in one transaction.
 *
 * Guard: `redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now`; anything else is
 * refused (409 `invalid_state`, `details.reason`) and nothing is created. Then handle format and
 * uniqueness (422 / 409 `handle_taken`) and case-insensitive e-mail uniqueness. A Portal-admitted
 * current member without an invite receives the invite (Discord handle, credential limit, invite
 * id, and the e-mail when it has none) and keeps its handle; otherwise a member is created
 * (`active`, `admission_source: invite`). The invite is marked redeemed, a `web_session`
 * credential and a `verify_email` token created, and `member.joined` audited. Admin bootstrap runs
 * here only for the Portal subject of an attached Portal member: the typed e-mail is unverified and
 * never grants admin (review S1); `consumeMagicLink` applies the e-mail list once the link is used.
 * The returned mail is sent by the adapter after commit (no network inside a write transaction).
 */
export function redeemInvite(
  uow: IdentityUnitOfWork,
  input: RedeemInviteInput,
  ctx: IdentityContext,
): DomainError | RedeemInviteResult {
  const { deps, config } = ctx;
  const now = deps.clock.now();

  const code = input.code.trim();
  const invite = code === '' ? null : uow.invites.findByCodeHash(deps.hasher.sha256Hex(code));
  if (!invite) return inviteRefused('unknown');
  if (invite.redeemedAt !== null) return inviteRefused('used');
  if (invite.revokedAt !== null) return inviteRefused('revoked');
  if (invite.expiresAt <= now) return inviteRefused('expired');

  const email = input.email.trim();
  if (!isPlausibleEmail(email)) {
    return validationFailed('Enter a valid e-mail address', { field: 'email' });
  }
  if (invite.discordHandle.length > DISCORD_HANDLE_MAX) {
    return invalidState('This invite is malformed');
  }

  const current = input.currentMemberId ? uow.members.findById(input.currentMemberId) : null;
  const attachTo =
    current !== null && current.portalSubject !== null && current.inviteId === null
      ? current
      : null;

  // The handle: validated for a new member, or for an attached member that has none yet.
  const handle = input.handle.trim();
  const needsHandle = attachTo === null || attachTo.handle === null;
  if (needsHandle) {
    const bad = validateHandle(handle);
    if (bad) return bad;
    if (uow.members.findByHandle(handle)) return handleTaken('That handle is already taken');
  }

  // E-mail: unique per community, case-insensitive. An attached member that already has an e-mail
  // keeps it (the submitted one is ignored).
  if (attachTo === null || attachTo.email === null) {
    const owner = uow.members.findByEmail(email.toLowerCase());
    if (owner && owner.id !== attachTo?.id) {
      // Neutral on purpose (review S8): the refusal never says the address belongs to a member, so
      // `/join` does not undo the no-enumeration property of `/signin`. The code stays unused.
      return inviteRefused('unusable');
    }
  }

  let member: Member;
  if (attachTo) {
    uow.members.attachInvite(
      attachTo.id,
      {
        inviteId: invite.id,
        discordHandle: invite.discordHandle,
        maxCredentials: invite.maxCredentials,
        email: attachTo.email === null ? email : null,
      },
      now,
    );
    if (attachTo.handle === null) uow.members.setHandle(attachTo.id, handle, now);
    member = uow.members.findById(attachTo.id) as Member;
  } else {
    member = uow.members.insert({
      id: deps.ids.ulid(),
      handle,
      status: 'active',
      role: 'member',
      admissionSource: 'invite',
      portalIssuer: null,
      portalSubject: null,
      portalUserId: null,
      portalProfileId: null,
      portalDisplayName: null,
      portalHandle: null,
      discordHandle: invite.discordHandle,
      email,
      emailVerifiedAt: null,
      contactAfterDeal: null,
      maxCredentials: invite.maxCredentials,
      inviteId: invite.id,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (!uow.invites.markRedeemed(invite.id, member.id, now)) return inviteRefused('used');
  member = applyAdminBootstrap(uow, member, config, deps);

  const { credential, token: sessionToken } = createWebSession(uow, member, ctx);
  let mail: PendingMail | null = null;
  if (member.emailVerifiedAt === null && member.email !== null) {
    const linkToken = createMagicLink(uow, member, 'verify_email', ctx);
    mail = {
      kind: 'verify_email',
      to: member.email,
      link: magicLinkUrl(config, linkToken),
      handle: member.handle,
    };
  }

  writeAudit(
    uow,
    {
      actor: webActor(member, credential),
      action: 'member.joined',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: {
        admission_source: member.admissionSource,
        invite_id: invite.id,
        attached_to_portal_member: attachTo !== null,
      },
      requestId: ctx.requestId ?? null,
    },
    deps,
  );
  return { member, sessionToken, attached: attachTo !== null, mail };
}
