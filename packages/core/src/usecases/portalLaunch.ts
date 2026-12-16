import { err, type DomainError } from '../errors.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork, PortalIdentity } from '../ports/identity.js';
import {
  LAUNCH_JTI_GRACE_MS,
  createWebSession,
  memberActor as webActorless,
  webActor,
  type IdentityContext,
} from './identityShared.js';
import { applyAdminBootstrap } from './support/adminBootstrap.js';
import { writeAudit } from './support/audit.js';

/**
 * The claims of a Portal launch token AFTER the adapter verified it (signature, `iss`, `aud`,
 * `typ`, `moduleSlug`, `exp`, `sub` format; research R5). The raw token never reaches the core.
 */
export interface PortalLaunchClaims {
  iss: string;
  /** `user:<digits>`. */
  sub: string;
  jti: string;
  /** Seconds since the epoch, as in the JWT. */
  exp: number;
  /** Portal display name; admin-only visibility. */
  name?: string;
  /** Portal handle; prefills the handle chooser only (owner decision 2026-11-09). */
  handle?: string;
  profileID?: string;
  userID?: string;
}

export interface PortalLaunchInput {
  claims: PortalLaunchClaims;
  /**
   * The member behind the request's session cookie, if any (spec edge case "Portal user also
   * holding an invite"). Only used together with `attachToCurrent`.
   */
  currentMemberId?: string | null;
  /**
   * True only when that member confirmed, on a same-origin POST with CSRF, that this Portal account
   * is theirs (web-flows F1 step 3b). The callback GET never attaches: a cross-site link could
   * otherwise bind an attacker's Portal account to a signed-in member (review S2).
   */
  attachToCurrent?: boolean;
}

export interface PortalLaunchResult {
  member: Member;
  /** The raw `mms_` session token for the cookie. */
  sessionToken: string;
  /** Where to send the browser: the handle chooser for a `pending_handle` member, else the app. */
  next: 'handle' | 'app';
}

const userIdFromSubject = (sub: string): string | null => /^user:(\d+)$/.exec(sub)?.[1] ?? null;

/**
 * Portal signed launch (FR-002a, research R5, web-flows F1 step 3), in one transaction.
 *
 * Admission is decided by Portal before it signs the token: the Portal module record sets
 * `launchRequiredRoles: ["member"]` (owner decision 2026-11-09, plan "Owner decisions" 2), so only
 * guild members receive a token. This service therefore performs no role check of its own; it
 * verifies the signature (adapter), consumes the `jti` once, and maps the Portal subject to a member.
 *
 * Order: insert `(issuer, jti)` into `launch_jtis` with `expires_at = exp + 120 s` (a primary-key
 * conflict is a reused token and is refused with 401 `unauthorized`); find the member by
 * `(portal_issuer, portal_subject)`; otherwise, when the current member explicitly confirmed the
 * attach (`attachToCurrent`) and has no Portal link, attach the Portal identity to that member (its
 * `admission_source` stays `invite`; audit `member.portal_attached`); otherwise create a
 * `pending_handle` member (`admission_source: portal`, `max_credentials = DEFAULT_MAX_CREDENTIALS`).
 * Admin bootstrap runs before the `web_session` credential is created, so an admin's session carries
 * the `admin` scope. Audit `member.signed_in` never contains the token.
 */
export function portalLaunch(
  uow: IdentityUnitOfWork,
  input: PortalLaunchInput,
  ctx: IdentityContext,
): DomainError | PortalLaunchResult {
  const { deps, config } = ctx;
  const { claims } = input;
  const now = deps.clock.now();

  const fresh = uow.launchJtis.insert({
    issuer: claims.iss,
    jti: claims.jti,
    expiresAt: claims.exp * 1000 + LAUNCH_JTI_GRACE_MS,
    createdAt: now,
  });
  if (!fresh) return err('unauthorized', 'This launch token was already used');

  const portal: PortalIdentity = {
    issuer: claims.iss,
    subject: claims.sub,
    userId: claims.userID ?? userIdFromSubject(claims.sub),
    profileId: claims.profileID ?? null,
    displayName: claims.name ?? null,
    handle: claims.handle ?? null,
  };

  let member = uow.members.findByPortal(claims.iss, claims.sub);
  let created = false;
  let attached = false;
  if (member) {
    // A returning Portal user: refresh the admin-only Portal fields (they never reach other members).
    uow.members.attachPortalIdentity(member.id, portal, now);
  } else {
    const current =
      input.attachToCurrent === true && input.currentMemberId
        ? uow.members.findById(input.currentMemberId)
        : null;
    if (current && current.portalSubject === null) {
      uow.members.attachPortalIdentity(current.id, portal, now);
      member = current;
      attached = true;
      writeAudit(
        uow,
        {
          actor: webActorless(current),
          action: 'member.portal_attached',
          subjectKind: 'member',
          subjectId: current.id,
          visibility: 'admin',
          detail: { via: 'portal_launch_confirmed' },
          requestId: ctx.requestId ?? null,
        },
        deps,
      );
    } else {
      member = uow.members.insert({
        id: deps.ids.ulid(),
        handle: null,
        status: 'pending_handle',
        role: 'member',
        admissionSource: 'portal',
        portalIssuer: portal.issuer,
        portalSubject: portal.subject,
        portalUserId: portal.userId,
        portalProfileId: portal.profileId,
        portalDisplayName: portal.displayName,
        portalHandle: portal.handle,
        discordHandle: null,
        email: null,
        emailVerifiedAt: null,
        contactAfterDeal: null,
        maxCredentials: config.defaultMaxCredentials,
        inviteId: null,
        createdAt: now,
        updatedAt: now,
      });
      created = true;
    }
  }
  member = uow.members.findById(member.id) as Member;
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
      detail: { via: 'portal_launch', created, attached_to_invite_member: attached },
      requestId: ctx.requestId ?? null,
    },
    deps,
  );
  return { member, sessionToken, next: member.status === 'pending_handle' ? 'handle' : 'app' };
}
