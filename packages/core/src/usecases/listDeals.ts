import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { DealView } from './mappers/deal.js';
import { toDealView } from './mappers/deal.js';
import { memberIdOf } from './support/context.js';

/**
 * Deals the caller is party to (FR-029), newest first. The counterparty's contact is read live and
 * shown only when both members currently have one set (FR-029a).
 */
export function listDeals(uow: UnitOfWork, actor: Actor): { items: DealView[] } {
  const memberId = memberIdOf(actor);
  return { items: uow.deals.listForMember(memberId).map((d) => toDealView(uow, d, memberId)) };
}
