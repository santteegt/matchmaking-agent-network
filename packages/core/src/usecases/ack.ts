import type { DomainError } from '../errors.js';
import { validationFailed } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import { memberIdOf } from './support/context.js';

export const ACK_MAX_SEQS = 200;

export interface AckInput {
  seqs?: readonly number[];
  up_to?: number;
  owner_notified?: boolean;
}

/** The contracts `AckResult` shape. */
export interface AckView {
  acknowledged: number;
  owner_notified: number;
}

/**
 * Acknowledges inbox events (FR-033, FR-034; US4 scenario 2; tasks T088): sets `received_at` once
 * on the caller's own events selected by `seqs` (at most 200) or `up_to`, and `owner_notified_at`
 * once when `owner_notified` is true. It touches no negotiation, decision or deal row, writes no
 * event and no audit entry: acknowledging is receipt, never consent (constitution I). Seqs of other
 * members never match. Repeating an acknowledgement is harmless and counts zero.
 */
export function ack(
  uow: UnitOfWork,
  actor: Actor,
  input: AckInput,
  now: number,
): AckView | DomainError {
  const memberId = memberIdOf(actor);
  const hasSeqs = input.seqs !== undefined;
  const hasUpTo = input.up_to !== undefined;
  if (hasSeqs === hasUpTo) {
    return validationFailed('Send exactly one of seqs or up_to');
  }
  if (input.seqs !== undefined) {
    if (input.seqs.length === 0) return validationFailed('seqs must not be empty');
    if (input.seqs.length > ACK_MAX_SEQS) {
      return validationFailed(`seqs holds at most ${ACK_MAX_SEQS} entries`);
    }
    if (!input.seqs.every((s) => Number.isInteger(s) && s >= 1)) {
      return validationFailed('seqs must be positive integers');
    }
  }
  if (input.up_to !== undefined && (!Number.isInteger(input.up_to) || input.up_to < 0)) {
    return validationFailed('up_to must be 0 or more');
  }
  const selection =
    input.seqs !== undefined ? { seqs: input.seqs } : { upTo: input.up_to as number };
  const result = uow.inbox.acknowledge(memberId, selection, input.owner_notified === true, now);
  return { acknowledged: result.acknowledged, owner_notified: result.ownerNotified };
}
