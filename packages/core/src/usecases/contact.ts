import { notFound, validationFailed, type DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { IdentityUnitOfWork } from '../ports/identity.js';
import { CONTACT_MAX, type IdentityContext } from './identityShared.js';
import { checkMemberText } from '../rules/textHygiene.js';
import { writeAudit } from './support/audit.js';

/**
 * Sets or clears the caller's "contact after deal" (FR-029a; web-flows F4). At most 200 characters;
 * blank clears it. It is revealed to a counterparty only after an approved deal and only when both
 * sides have one (read live). The audit entry (visibility `owner`) records that it was set or
 * cleared, never the text. Returns whether a contact is set afterwards.
 */
export function setContact(
  uow: IdentityUnitOfWork,
  actor: Actor,
  contact: string | null,
  ctx: IdentityContext,
): DomainError | { set: boolean } {
  if (actor.memberId === null || !uow.members.findById(actor.memberId)) {
    return notFound('No such member');
  }
  const text = (contact ?? '').trim();
  if (text.length > CONTACT_MAX) {
    return validationFailed(`The contact must be at most ${CONTACT_MAX} characters`);
  }
  const hygiene = checkMemberText([['contact', text, 'multi_line']]);
  if (hygiene) return hygiene;
  uow.members.setContact(actor.memberId, text === '' ? null : text, ctx.deps.clock.now());
  writeAudit(
    uow,
    {
      actor,
      action: text === '' ? 'member.contact_cleared' : 'member.contact_set',
      subjectKind: 'member',
      subjectId: actor.memberId,
      visibility: 'owner',
      detail: {},
      requestId: ctx.requestId ?? null,
    },
    ctx.deps,
  );
  return { set: text !== '' };
}
