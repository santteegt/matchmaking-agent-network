import type { DomainError } from '../errors.js';
import { insufficientScope, notFound } from '../errors.js';
import type { Actor } from '../model/actor.js';
import type { HardLimits, Policy } from '../model/policy.js';
import type { UnitOfWork } from '../ports/repository.js';
import { validatePolicy } from '../rules/limits.js';
import { checkMemberText } from '../rules/textHygiene.js';
import type { UseCaseContext } from './support/context.js';
import { audit, iso, memberIdOf } from './support/context.js';

/** The contracts `HardLimits` shape (snake_case). */
export interface HardLimitsBody {
  min_amount?: string;
  max_amount?: string;
  max_quantity?: number;
  currency?: string;
}

/** The contracts `PolicyPut` shape. */
export interface PolicyPutBody {
  hard_limits: HardLimitsBody;
  soft_preferences?: string | null;
}

/** The contracts `Policy` shape: returned to the policy owner only. */
export interface PolicyView {
  hard_limits: HardLimitsBody;
  soft_preferences: string | null;
  listing_id: string;
  updated_at: string;
}

export function toHardLimits(body: HardLimitsBody): HardLimits {
  const out: HardLimits = {};
  if (body.min_amount !== undefined) out.minAmount = body.min_amount;
  if (body.max_amount !== undefined) out.maxAmount = body.max_amount;
  if (body.max_quantity !== undefined) out.maxQuantity = body.max_quantity;
  if (body.currency !== undefined) out.currency = body.currency;
  return out;
}

export function toPolicyView(policy: Policy): PolicyView {
  const h = policy.hardLimits;
  const limits: HardLimitsBody = {};
  if (h.minAmount !== undefined) limits.min_amount = h.minAmount;
  if (h.maxAmount !== undefined) limits.max_amount = h.maxAmount;
  if (h.maxQuantity !== undefined) limits.max_quantity = h.maxQuantity;
  if (h.currency !== undefined) limits.currency = h.currency;
  return {
    hard_limits: limits,
    soft_preferences: policy.softPreferences,
    listing_id: policy.listingId,
    updated_at: iso(policy.updatedAt),
  };
}

/**
 * Sets the caller's private policy on a listing (FR-012; owner decision 4; tasks T095): scope
 * `listings:write`; the listing must exist in the community (404); `validatePolicy` checks the
 * limits, applying the conflict-with-advertised-terms rule to the listing owner only; the row is
 * upserted by (listing, member). Audit `policy.set` has visibility `owner` and carries no limit
 * value or preference text: the policy leaves the server only in the owner's own responses.
 */
export function setPolicy(
  uow: UnitOfWork,
  actor: Actor,
  listingId: string,
  body: PolicyPutBody,
  ctx: UseCaseContext,
): PolicyView | DomainError {
  if (!actor.scopes.includes('listings:write')) {
    return insufficientScope('This operation requires the listings:write scope');
  }
  const memberId = memberIdOf(actor);
  const listing = uow.listings.getById(listingId);
  if (!listing) return notFound('No such listing');

  const hardLimits = toHardLimits(body.hard_limits);
  const isOwner = listing.ownerMemberId === memberId;
  const refused = validatePolicy({ hardLimits }, listing, isOwner);
  if (refused) return refused;
  const text = checkMemberText([['soft_preferences', body.soft_preferences, 'multi_line']]);
  if (text) return text;

  const existing = uow.policies.getByListingAndMember(listing.id, memberId);
  const policy = uow.policies.upsert({
    id: existing?.id ?? ctx.deps.ids.ulid(),
    listingId: listing.id,
    memberId,
    hardLimits,
    softPreferences: body.soft_preferences ?? null,
    createdAt: existing?.createdAt ?? ctx.now,
    updatedAt: ctx.now,
  });
  audit(uow, ctx, {
    actor,
    action: 'policy.set',
    subjectKind: 'listing',
    subjectId: listing.id,
    visibility: 'owner',
    detail: { listing_id: listing.id, listing_owner: isOwner, replaced: existing !== null },
  });
  return toPolicyView(policy);
}

/**
 * The caller's own policy on a listing (FR-012). 404 when the caller has none, whoever they are:
 * another member's policy is never returned, to admins either (owner ruling 2026-11-09).
 */
export function getPolicy(
  uow: UnitOfWork,
  actor: Actor,
  listingId: string,
): PolicyView | DomainError {
  const memberId = memberIdOf(actor);
  const policy = uow.policies.getByListingAndMember(listingId, memberId);
  if (!policy) return notFound('No policy of yours on this listing');
  return toPolicyView(policy);
}
