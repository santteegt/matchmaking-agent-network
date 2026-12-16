import type { Negotiation, ProposalVersion } from '../../model/negotiation.js';
import type { UnitOfWork } from '../../ports/repository.js';
import type { UseCaseContext } from './context.js';
import { handleOf, iso } from './context.js';
import { notify, otherParticipant } from './notify.js';

/** Numeric terms of a version for event `service` payloads (validated values only). */
export function versionService(v: ProposalVersion): Record<string, unknown> {
  return {
    price: { amount: v.priceAmount, currency: v.currency },
    quantity: v.quantity,
    expires_at: iso(v.expiresAt),
    terms_hash: v.termsHash,
  };
}

/** Text terms of a version for event `untrusted` payloads, with the author's handle. */
export function versionUntrusted(uow: UnitOfWork, v: ProposalVersion): Record<string, string> {
  return {
    author_handle: handleOf(uow, v.authorMemberId),
    ...(v.scope !== null ? { scope: v.scope } : {}),
    delivery: v.delivery,
    conditions: v.conditions,
  };
}

/** `proposal.created` to both: the author first, then the other side with `action: your_turn`. */
export function emitProposalCreated(
  uow: UnitOfWork,
  n: Negotiation,
  v: ProposalVersion,
  authorMemberId: string,
  ctx: UseCaseContext,
): void {
  const service = versionService(v);
  const untrusted = versionUntrusted(uow, v);
  notify(
    uow,
    n,
    authorMemberId,
    { kind: 'proposal.created', versionNo: v.versionNo, service, untrusted },
    ctx,
  );
  notify(
    uow,
    n,
    otherParticipant(n, authorMemberId),
    { kind: 'proposal.created', versionNo: v.versionNo, action: 'your_turn', service, untrusted },
    ctx,
  );
}
