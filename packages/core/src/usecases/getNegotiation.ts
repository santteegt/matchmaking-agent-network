import type { DomainError } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { UnitOfWork } from '../ports/repository.js';
import type { NegotiationView } from './mappers/negotiation.js';
import { toNegotiationView } from './mappers/negotiation.js';
import { memberIdOf } from './support/context.js';
import { loadForParticipant } from './support/negotiationGuards.js';

/**
 * The participant view (FR-016); 404 for anyone else. A read: it shows the effective status and
 * never writes (owner ruling 2026-11-09).
 */
export function getNegotiation(
  uow: UnitOfWork,
  actor: Actor,
  negotiationId: string,
  now: number,
): NegotiationView | DomainError {
  const n = loadForParticipant(uow, actor, negotiationId);
  if (n instanceof Error) return n;
  return toNegotiationView(uow, n, memberIdOf(actor), now);
}
