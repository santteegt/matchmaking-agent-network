import { err, type DomainError } from '../errors.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork, MagicLinkPurpose } from '../ports/identity.js';
import {
  createMagicLink,
  createWebSession,
  magicLinkUrl,
  memberActor,
  webActor,
  type IdentityContext,
  type PendingMail,
} from './identityShared.js';
import { applyAdminBootstrap } from './support/adminBootstrap.js';
import { writeAudit } from './support/audit.js';

export type MagicLinkRefusalReason = 'unknown' | 'used' | 'expired';

function linkRefused(reason: MagicLinkRefusalReason): DomainError {
  return err('invalid_state', 'This link is not valid any more; request a new link', {
    details: { reason },
  });
}

/**
 * Sign-in link request (FR-002b, web-flows F3 steps 1 and 2). The result is identical whether or
 * not the e-mail belongs to a member (no enumeration): `mail` is the only difference and it never
 * reaches the requester. Only for a known e-mail does it create a `sign_in` token (`randomToken(32)`,
 * stored as SHA-256, 15 minutes, single use) and return the mail to send after commit.
 */
export function requestSignInLink(
  uow: IdentityUnitOfWork,
  email: string,
  ctx: IdentityContext,
): { mail: PendingMail | null } {
  const address = email.trim();
  const member = address === '' ? null : uow.members.findByEmail(address.toLowerCase());
  if (!member || member.email === null) return { mail: null };

  const token = createMagicLink(uow, member, 'sign_in', ctx);
  writeAudit(
    uow,
    {
      actor: memberActor(member),
      action: 'member.signin_link_requested',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: {},
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return {
    mail: {
      kind: 'sign_in',
      to: member.email,
      link: magicLinkUrl(ctx.config, token),
      handle: member.handle,
    },
  };
}

export interface MagicLinkPreview {
  /** For "Continue as @handle"; null when the member has no handle yet. */
  handle: string | null;
  purpose: MagicLinkPurpose;
}

/**
 * Reads a link token without consuming it (`GET {BASE_PATH}/auth/link`, prefetch-safe, F3 step 3):
 * only the POST consumes. Unknown, used and expired tokens are refused with `details.reason`.
 */
export function peekMagicLink(
  uow: IdentityUnitOfWork,
  token: string,
  ctx: IdentityContext,
): DomainError | MagicLinkPreview {
  const row = uow.magicLinks.findByHash(ctx.deps.hasher.sha256Hex(token));
  if (!row) return linkRefused('unknown');
  if (row.usedAt !== null) return linkRefused('used');
  if (row.expiresAt <= ctx.deps.clock.now()) return linkRefused('expired');
  const member = uow.members.findById(row.memberId);
  if (!member) return linkRefused('unknown');
  return { handle: member.handle, purpose: row.purpose };
}

export interface ConsumeMagicLinkInput {
  token: string;
  /**
   * The member behind the request's session cookie, if any. When it is a Portal member still in
   * `pending_handle` and the link belongs to a different member without a Portal identity, the
   * pending member's Portal identity is attached to the link's member (web-flows F1 step 5).
   */
  sessionMemberId?: string | null;
}

export interface ConsumeMagicLinkResult {
  member: Member;
  purpose: MagicLinkPurpose;
  /** A new raw `mms_` token for `sign_in` links; null for `verify_email` (no session is started). */
  sessionToken: string | null;
  /** True when a pending Portal identity was attached to the member. */
  attachedPortal: boolean;
}

/**
 * Consumes a one-time link (POST only). Refuses unknown, used and expired tokens; marks `used_at`
 * (single use, guarded by the update); sets `email_verified_at` when it is not yet set (both
 * purposes prove mailbox control); applies admin bootstrap (the e-mail list counts only for a
 * verified address, review S1); for `sign_in` also attaches a pending Portal identity when the
 * request carries a Portal-pending session and creates a `web_session` credential.
 */
export function consumeMagicLink(
  uow: IdentityUnitOfWork,
  input: ConsumeMagicLinkInput,
  ctx: IdentityContext,
): DomainError | ConsumeMagicLinkResult {
  const { deps, config } = ctx;
  const now = deps.clock.now();
  const hash = deps.hasher.sha256Hex(input.token);
  const row = uow.magicLinks.findByHash(hash);
  if (!row) return linkRefused('unknown');
  if (row.usedAt !== null) return linkRefused('used');
  if (row.expiresAt <= now) return linkRefused('expired');
  let member = uow.members.findById(row.memberId);
  if (!member) return linkRefused('unknown');
  if (!uow.magicLinks.markUsed(hash, now)) return linkRefused('used');

  // Any consumed link proves control of the mailbox it was sent to (research R6), so both purposes
  // verify the e-mail. Only then may the address grant the bootstrap admin role (review S1).
  if (member.emailVerifiedAt === null) {
    uow.members.setEmailVerified(member.id, now);
    member = { ...member, emailVerifiedAt: now };
    writeAudit(
      uow,
      {
        actor: memberActor(member),
        action: 'member.email_verified',
        subjectKind: 'member',
        subjectId: member.id,
        visibility: 'admin',
        detail: { via: row.purpose },
        requestId: ctx.requestId ?? null,
      },
      deps,
    );
  }

  if (row.purpose === 'verify_email') {
    // The existing web session (from `/join`) keeps its member scopes; the role itself is what the
    // authenticator checks for `admin`, so the promotion takes effect at the next sign-in or when
    // the member's session is renewed.
    member = applyAdminBootstrap(uow, member, config, deps);
    return { member, purpose: row.purpose, sessionToken: null, attachedPortal: false };
  }

  // sign_in
  let attachedPortal = false;
  const pending = input.sessionMemberId ? uow.members.findById(input.sessionMemberId) : null;
  if (
    pending !== null &&
    pending.id !== member.id &&
    pending.status === 'pending_handle' &&
    pending.portalSubject !== null &&
    pending.portalIssuer !== null &&
    pending.inviteId === null &&
    member.portalSubject === null
  ) {
    const portal = {
      issuer: pending.portalIssuer,
      subject: pending.portalSubject,
      userId: pending.portalUserId,
      profileId: pending.portalProfileId,
      displayName: pending.portalDisplayName,
      handle: pending.portalHandle,
    };
    // The pending member never chose a handle and never acted: its Portal identity moves to the
    // invite member (the unique index would otherwise refuse the second link) and its session ends.
    uow.members.detachPortalIdentity(pending.id, now);
    uow.credentials.revokeSessionsOf(pending.id, now);
    uow.members.attachPortalIdentity(member.id, portal, now);
    member = uow.members.findById(member.id) as Member;
    attachedPortal = true;
    writeAudit(
      uow,
      {
        actor: memberActor(member),
        action: 'member.portal_attached',
        subjectKind: 'member',
        subjectId: member.id,
        visibility: 'admin',
        detail: { merged_pending_member_id: pending.id },
        requestId: ctx.requestId ?? null,
      },
      deps,
    );
  }

  member = applyAdminBootstrap(uow, member, config, deps);
  const { credential, token: sessionToken } = createWebSession(uow, member, ctx);
  writeAudit(
    uow,
    {
      actor: webActor(member, credential),
      action: 'member.signed_in',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: { via: 'magic_link', attached_portal: attachedPortal },
      requestId: ctx.requestId ?? null,
    },
    deps,
  );
  return { member, purpose: row.purpose, sessionToken, attachedPortal };
}
