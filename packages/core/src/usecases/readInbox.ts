import type { DomainError } from '../errors.js';
import { validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { InboxEventView } from './mappers/inbox.js';
import { toInboxEventView } from './mappers/inbox.js';
import { memberIdOf } from './support/context.js';

export const INBOX_PAGE_DEFAULT = 50;
export const INBOX_PAGE_MAX = 100;

export interface ReadInboxInput {
  after?: number;
  limit?: number;
}

export interface InboxPageView {
  events: InboxEventView[];
  next_after: number;
  has_more: boolean;
}

/**
 * Events with `seq > after` in `seq` order (FR-032; limit 1 to 100, default 50). Sets
 * `first_delivered_at` on first delivery only; never sets `received_at` (FR-033) and never touches
 * negotiation state. Repeated reads are harmless.
 */
export function readInbox(
  uow: UnitOfWork,
  actor: Actor,
  input: ReadInboxInput,
  now: number,
): InboxPageView | DomainError {
  const memberId = memberIdOf(actor);
  const after = input.after ?? 0;
  const limit = input.limit ?? INBOX_PAGE_DEFAULT;
  if (!Number.isInteger(after) || after < 0) return validationFailed('after must be 0 or more');
  if (!Number.isInteger(limit) || limit < 1 || limit > INBOX_PAGE_MAX) {
    return validationFailed(`limit must be between 1 and ${INBOX_PAGE_MAX}`);
  }
  const rows = uow.inbox.listAfter(memberId, after, limit + 1);
  const page = rows.slice(0, limit);
  const undelivered = page.filter((e) => e.firstDeliveredAt === null).map((e) => e.id);
  if (undelivered.length > 0) uow.inbox.markDelivered(undelivered, now);
  const last = page[page.length - 1];
  return {
    events: page.map(toInboxEventView),
    next_after: last ? last.seq : after,
    has_more: rows.length > limit,
  };
}
