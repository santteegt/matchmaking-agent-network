import type { Member } from '../../model/member.js';
import type { IdentityUnitOfWork } from '../../ports/identity.js';
import { writeAudit } from './audit.js';
import type { WriterDeps } from './deps.js';

/** The two environment lists of owner decision 7 (plan "Owner decisions"); entries lower-cased. */
export interface AdminBootstrapConfig {
  /** `ADMIN_PORTAL_SUBJECTS`, e.g. `user:13`. */
  adminPortalSubjects: readonly string[];
  /** `ADMIN_EMAILS`. */
  adminEmails: readonly string[];
}

/**
 * True when the member's Portal subject, or the member's VERIFIED e-mail, is in the bootstrap lists
 * (case-insensitive). An unverified e-mail never counts: at `/join` the address is typed by whoever
 * holds an invite code, so matching it would let any invitee claim an admin address (MVP review
 * 2026-11-09, S1). The Portal subject comes from a token Portal signed, so it counts at once.
 */
export function isBootstrapAdmin(member: Member, config: AdminBootstrapConfig): boolean {
  const subject = member.portalSubject?.toLowerCase() ?? null;
  const email = member.emailVerifiedAt !== null ? (member.email?.toLowerCase() ?? null) : null;
  return (
    (subject !== null && config.adminPortalSubjects.some((s) => s.toLowerCase() === subject)) ||
    (email !== null && config.adminEmails.some((e) => e.toLowerCase() === email))
  );
}

/**
 * Admin bootstrap (owner decision 7, tasks T069): grants `role: admin` when the member's
 * `portal_subject` is in `ADMIN_PORTAL_SUBJECTS` or the lower-cased, verified e-mail is in
 * `ADMIN_EMAILS`, and writes audit `member.role_granted_bootstrap` with actor `system` once (only
 * when the role actually changes). It never demotes: a member who is already an admin, or who is
 * not listed, keeps the role they have. Later admins are promoted by the admin web action (T111).
 *
 * Call it at every sign-in path (Portal launch, magic link, invite redemption for an attached
 * Portal member), before the session credential is created, so the session carries the `admin`
 * scope. The e-mail path fires only once a one-time link has proved mailbox control
 * (`consumeMagicLink`); a member whose admin e-mail is still unverified is signed in as `member`
 * and promoted when the verify link is used. Returns the member as it is after the call.
 */
export function applyAdminBootstrap(
  uow: IdentityUnitOfWork,
  member: Member,
  config: AdminBootstrapConfig,
  deps: WriterDeps,
): Member {
  if (member.role === 'admin' || !isBootstrapAdmin(member, config)) return member;
  const at = deps.clock.now();
  const subject = member.portalSubject?.toLowerCase() ?? null;
  const viaSubject =
    subject !== null && config.adminPortalSubjects.some((s) => s.toLowerCase() === subject);
  uow.members.setRole(member.id, 'admin', at);
  writeAudit(
    uow,
    {
      actor: 'system:admin_bootstrap',
      action: 'member.role_granted_bootstrap',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: { via: viaSubject ? 'portal_subject' : 'email' },
    },
    deps,
  );
  return { ...member, role: 'admin', updatedAt: at };
}
