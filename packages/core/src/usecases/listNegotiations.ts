import type { Actor } from '../model/actor.js';
import type { NegotiationStatus } from '../model/negotiation.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { NegotiationSummaryView } from './mappers/negotiation.js';
import { toNegotiationSummary } from './mappers/negotiation.js';
import { memberIdOf } from './support/context.js';

/** Active states of data-model.md "Negotiation state machine" (`paused` is administrative). */
export const ACTIVE_STATUSES: readonly NegotiationStatus[] = [
  'open',
  'negotiating',
  'needs_guidance',
  'provisional',
];

export interface ListNegotiationsInput {
  status?: NegotiationStatus;
  /** true: active states only; false: everything else. */
  active?: boolean;
}

/** The caller's negotiations, newest first, filtered on the effective status (reads never write). */
export function listNegotiations(
  uow: UnitOfWork,
  actor: Actor,
  input: ListNegotiationsInput,
  now: number,
): { items: NegotiationSummaryView[] } {
  const memberId = memberIdOf(actor);
  const items = uow.negotiations
    .listForMember(memberId)
    .map((n) => toNegotiationSummary(uow, n, memberId, now))
    .filter((s) => input.status === undefined || s.status === input.status)
    .filter(
      (s) => input.active === undefined || ACTIVE_STATUSES.includes(s.status) === input.active,
    );
  return { items };
}
