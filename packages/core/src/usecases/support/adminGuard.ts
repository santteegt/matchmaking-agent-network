import type { DomainError } from '../../errors.js';
import { insufficientScope, notFound } from '../../errors.js';
import type { Actor } from '../../model/actor.js';
import type { Negotiation } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { isParticipant } from './negotiationGuards.js';

/** 403 `insufficient_scope` unless the actor is an admin member holding the `admin` scope (research R7). */
export function requireAdmin(actor: Actor): DomainError | null {
  if (actor.role !== 'admin' || !actor.scopes.includes('admin')) {
    return insufficientScope('This operation requires the admin scope');
  }
  return null;
}

/** The actor attributed as an admin intervention in audit entries (`actor_kind: admin`, FR-038). */
export function asAdminActor(actor: Actor): Actor {
  return { ...actor, kind: 'admin' };
}

/**
 * A negotiation for an admin view or action: 404 when unknown, 403 `insufficient_scope` when the
 * admin takes part in it (owner ruling 2026-11-09: a participant admin gets the participant view
 * and no admin action on that negotiation).
 */
export function loadForAdmin(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
): Negotiation | DomainError {
  const n = uow.negotiations.getForUpdate(negotiationId);
  if (!n) return notFound('No such negotiation');
  if (isParticipant(n, actor.memberId)) {
    return insufficientScope(
      'Admins take part in this negotiation as members; use the member view',
    );
  }
  return n;
}
