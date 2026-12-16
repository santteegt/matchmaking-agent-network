import type { DomainError } from '../errors.js';
import { notFound, validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Member, MemberRole } from '../model/member.js';
import type { UnitOfWork } from '../ports/repository.js';
import { ADMIN_REASON_MAX, type AdminReasonInput } from './adminNegotiation.js';
import type { AdminCredentialView } from './adminViews.js';
import { toAdminCredentialView } from './adminViews.js';
import { asAdminActor, requireAdmin } from './support/adminGuard.js';
import type { UseCaseContext } from './support/context.js';
import { audit, memberIdOf } from './support/context.js';

function validReason(input: AdminReasonInput): DomainError | string {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length === 0) return validationFailed('reason is required');
  if (reason.length > ADMIN_REASON_MAX) {
    return validationFailed(`reason must be at most ${ADMIN_REASON_MAX} characters`);
  }
  return reason;
}

function memberByHandle(uow: UnitOfWork, handle: string): Member | DomainError {
  const member = uow.members.findByHandle(handle.trim());
  if (!member || member.handle === null) return notFound('No such member');
  return member;
}

/**
 * Disables a credential (FR-038; tasks T111): `disabled_at`, `disabled_by_member_id` and
 * `disabled_reason` are set once; its next request is refused 403 `credential_disabled` by the
 * authenticator. Audited `admin.credential_disabled` with the reason in `untrusted` only. Disabling
 * an already disabled credential changes nothing and returns it.
 */
export function disableCredential(
  uow: UnitOfWork,
  actor: Actor,
  credentialId: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): AdminCredentialView | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const reason = validReason(input);
  if (reason instanceof Error) return reason;
  const credential = uow.credentials.findById(credentialId);
  if (!credential) return notFound('No such credential');
  const owner = uow.auth.findMemberById(credential.memberId);
  if (credential.disabledAt === null) {
    uow.admin.disableCredential(credential.id, memberIdOf(actor), reason, ctx.now);
    audit(uow, ctx, {
      actor: asAdminActor(actor),
      action: 'admin.credential_disabled',
      subjectKind: 'credential',
      subjectId: credential.id,
      visibility: 'admin',
      detail: {
        credential_kind: credential.kind,
        token_prefix: credential.tokenPrefix,
        member_id: credential.memberId,
      },
      untrusted: { reason },
    });
  }
  const after = uow.credentials.findById(credential.id) ?? credential;
  return toAdminCredentialView(after, owner?.handle ?? null);
}

/** How many events a requeue would copy (the admin page shows it before confirming). */
export function pendingRequeueCount(
  uow: UnitOfWork,
  actor: Actor,
  handle: string,
): { handle: string; unacknowledged: number } | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const member = memberByHandle(uow, handle);
  if (member instanceof Error) return member;
  return {
    handle: member.handle as string,
    unacknowledged: uow.admin.listUnacknowledgedEvents(member.id).length,
  };
}

/**
 * Requeues a member's unacknowledged events (FR-038; tasks T111): each is re-appended as a copy
 * with a new `seq`, the same payload and `requeue_of` set to the original id, so an agent can skip
 * duplicates; both copies count as unread until acknowledged, and a later decision marks
 * `decided_at` on original and copy alike (`setDecidedAt` matches both). Audited `admin.requeue`.
 */
export function requeue(
  uow: UnitOfWork,
  actor: Actor,
  handle: string,
  input: AdminReasonInput,
  ctx: UseCaseContext,
): { requeued: number } | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const reason = validReason(input);
  if (reason instanceof Error) return reason;
  const member = memberByHandle(uow, handle);
  if (member instanceof Error) return member;

  const pending = uow.admin.listUnacknowledgedEvents(member.id);
  for (const event of pending) {
    uow.inbox.append({
      id: ctx.deps.ids.ulid(),
      createdAt: ctx.now,
      memberId: member.id,
      kind: event.kind,
      negotiationId: event.negotiationId,
      listingId: event.listingId,
      versionNo: event.versionNo,
      action: event.action,
      payload: event.payload,
      requeueOf: event.requeueOf ?? event.id,
    });
  }
  audit(uow, ctx, {
    actor: asAdminActor(actor),
    action: 'admin.requeue',
    subjectKind: 'member',
    subjectId: member.id,
    visibility: 'admin',
    detail: { handle: member.handle, requeued: pending.length },
    untrusted: { reason },
  });
  return { requeued: pending.length };
}

/**
 * Promotes a member to admin (owner decision 7; tasks T111). Reachable from the admin web page only:
 * the API contract has no promotion path in v0.1. Audited `admin.role_granted`; promoting an admin
 * again changes nothing.
 */
export function promoteAdmin(
  uow: UnitOfWork,
  actor: Actor,
  handle: string,
  ctx: UseCaseContext,
): { handle: string; role: MemberRole } | DomainError {
  const refused = requireAdmin(actor);
  if (refused) return refused;
  const member = memberByHandle(uow, handle);
  if (member instanceof Error) return member;
  if (member.role !== 'admin') {
    uow.members.setRole(member.id, 'admin', ctx.now);
    audit(uow, ctx, {
      actor: asAdminActor(actor),
      action: 'admin.role_granted',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: { handle: member.handle, role: 'admin', by_member_id: memberIdOf(actor) },
    });
  }
  return { handle: member.handle as string, role: 'admin' };
}
