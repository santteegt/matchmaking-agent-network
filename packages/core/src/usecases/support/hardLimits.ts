import type { DomainError } from '../../errors.js';
import { hardLimitViolation } from '../../errors.js';
import type { Actor } from '../../model/actor.js';
import type { Listing } from '../../model/listing.js';
import type { ProposalVersion } from '../../model/negotiation.js';
import type { Terms, TermsInput } from '../../model/terms.js';
import type { UnitOfWork } from '../../ports/repository.js';
import { checkHardLimits } from '../../rules/limits.js';
import type { UseCaseContext } from './context.js';
import { audit, memberIdOf } from './context.js';

/** The operation being guarded; names the audit action `<operation>.refused_hard_limit`. */
export type GuardedOperation = 'proposal' | 'endorse' | 'decision';

/** The two shapes terms arrive in. */
export function termsOfInput(input: TermsInput): Pick<Terms, 'price' | 'quantity'> {
  return { price: input.price, quantity: input.quantity ?? null };
}
export function termsOfVersion(version: ProposalVersion): Pick<Terms, 'price' | 'quantity'> {
  return {
    price: { amount: version.priceAmount, currency: version.currency },
    quantity: version.quantity,
  };
}

/**
 * Enforces the caller's own hard limits (FR-013, constitution IV; tasks T096; owner ruling
 * 2026-11-09: approvals too). Loads the caller's policy for the listing and checks `terms` with
 * `checkHardLimits`, comparing amounts in the policy's currency or else the listing's. On a
 * violation it writes one audit entry `<operation>.refused_hard_limit` with visibility `owner`,
 * naming the violated key but never its value, and returns the 422 `hard_limit_violation` the
 * caller commits (the audit row is the only write). It never looks at the counterparty's policy
 * and emits no event, so the other side cannot learn that a limit exists or was hit.
 */
export function enforceHardLimits(
  uow: UnitOfWork,
  actor: Actor,
  listing: Pick<Listing, 'id' | 'currency'>,
  terms: Pick<Terms, 'price' | 'quantity'>,
  operation: GuardedOperation,
  ctx: UseCaseContext,
  subject: { negotiationId?: string | null; versionNo?: number | null } = {},
): DomainError | null {
  const memberId = memberIdOf(actor);
  const policy = uow.policies.getByListingAndMember(listing.id, memberId);
  if (!policy) return null;
  const violated = checkHardLimits(policy, terms, listing.currency);
  if (!violated) return null;
  audit(uow, ctx, {
    actor,
    action: `${operation}.refused_hard_limit`,
    subjectKind: subject.negotiationId ? 'negotiation' : 'listing',
    subjectId: subject.negotiationId ?? listing.id,
    negotiationId: subject.negotiationId ?? null,
    visibility: 'owner',
    detail: {
      limit: violated,
      listing_id: listing.id,
      ...(subject.versionNo !== undefined && subject.versionNo !== null
        ? { version_no: subject.versionNo }
        : {}),
    },
  });
  return hardLimitViolation(violated, `Outside your hard limit ${violated}`);
}
