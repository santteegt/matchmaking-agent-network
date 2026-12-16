import { handleTaken, invalidState, validationFailed, type DomainError } from '../errors.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import { validateHandle } from '../rules/handle.js';
import {
  createMagicLink,
  isPlausibleEmail,
  magicLinkUrl,
  type IdentityContext,
} from './identityShared.js';
import { writeAudit } from './support/audit.js';

export interface FirstAdmin {
  member: Member;
  /** A one-time sign-in link (15 minutes), for the operator's terminal only. */
  link: string;
}

/**
 * Creates the community's first admin (the `admin:create` CLI; owner request 2026-12-16). Invites
 * need an admin and `ADMIN_EMAILS` promotes existing members only, so a community without a portal
 * has no other way to start. Refused once any admin exists: from then on admins promote members on
 * the members page. Whoever runs it already controls the host, so no further proof is asked; the
 * e-mail still counts as unverified until a one-time link is used. The audit row names no address.
 */
export function createFirstAdmin(
  uow: IdentityUnitOfWork,
  input: { handle: string; email: string },
  ctx: IdentityContext,
): DomainError | FirstAdmin {
  const { deps, config } = ctx;
  if (uow.members.hasAdmin()) {
    return invalidState('This community already has an admin, who can promote other members');
  }
  const handle = input.handle.trim();
  const bad = validateHandle(handle);
  if (bad) return bad;
  const email = input.email.trim();
  if (!isPlausibleEmail(email)) {
    return validationFailed('Enter a valid e-mail address', { field: 'email' });
  }
  if (uow.members.findByHandle(handle)) return handleTaken('That handle is already taken');
  if (uow.members.findByEmail(email.toLowerCase())) {
    return invalidState('That e-mail belongs to a member; add it to ADMIN_EMAILS instead');
  }

  const now = deps.clock.now();
  const member = uow.members.insert({
    id: deps.ids.ulid(),
    handle,
    status: 'active',
    role: 'admin',
    admissionSource: 'invite',
    portalIssuer: null,
    portalSubject: null,
    portalUserId: null,
    portalProfileId: null,
    portalDisplayName: null,
    portalHandle: null,
    discordHandle: null,
    email,
    emailVerifiedAt: null,
    contactAfterDeal: null,
    maxCredentials: config.defaultMaxCredentials,
    inviteId: null,
    createdAt: now,
    updatedAt: now,
  });
  writeAudit(
    uow,
    {
      actor: 'system:admin_bootstrap',
      action: 'member.role_granted_bootstrap',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: { via: 'cli' },
    },
    deps,
  );
  return { member, link: magicLinkUrl(config, createMagicLink(uow, member, 'sign_in', ctx)) };
}
