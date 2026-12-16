import { handleTaken, invalidState, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { Member } from '../model/member.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import { validateHandle } from '../rules/handle.js';
import type { IdentityContext } from './identityShared.js';
import { writeAudit } from './support/audit.js';

export interface HandleChooser {
  /** The Portal `handle` claim, or `''` when the token carried none. */
  prefill: string;
  /**
   * True when the field is prefilled: the page then warns that keeping the Portal handle lets
   * counterparties link this account to the Portal profile and recommends a different one.
   */
  showLinkabilityWarning: boolean;
}

/** What the handle chooser shows (FR-003; owner decision 3, web-flows F1 step 5). */
export function getHandleChooser(member: Member): HandleChooser {
  const prefill = member.portalHandle ?? '';
  return { prefill, showLinkabilityWarning: prefill !== '' };
}

/**
 * Chooses the handle of a `pending_handle` member (FR-003). A set handle is immutable in v0.1 (409
 * `invalid_state`). The handle is validated (`validateHandle`), must be free (409 `handle_taken`),
 * and the member becomes `active`. Audit `member.handle_chosen` records that the chosen handle
 * equals the Portal handle or not, never the Portal handle itself.
 */
export function chooseHandle(
  uow: IdentityUnitOfWork,
  actor: Actor,
  handle: string,
  ctx: IdentityContext,
): DomainError | Member {
  if (actor.memberId === null) return invalidState('A member is required');
  const member = uow.members.findById(actor.memberId);
  if (!member) return invalidState('A member is required');
  if (member.status !== 'pending_handle' || member.handle !== null) {
    return invalidState('Your handle is already set and cannot be changed');
  }
  const chosen = handle.trim();
  const bad = validateHandle(chosen);
  if (bad) return bad;
  if (uow.members.findByHandle(chosen)) return handleTaken('That handle is already taken');

  const now = ctx.deps.clock.now();
  uow.members.setHandle(member.id, chosen, now);
  writeAudit(
    uow,
    {
      actor,
      action: 'member.handle_chosen',
      subjectKind: 'member',
      subjectId: member.id,
      visibility: 'admin',
      detail: {
        kept_portal_handle: member.portalHandle !== null && member.portalHandle === chosen,
      },
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { ...member, handle: chosen, status: 'active', updatedAt: now };
}
