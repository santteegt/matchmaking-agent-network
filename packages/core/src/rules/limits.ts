import type { DomainError } from '../errors.js';
import { policyConflictsListing, validationFailed } from '../errors.js';
import type { Listing } from '../model/listing.js';
import type { HardLimitKey, HardLimits } from '../model/policy.js';
import type { Terms } from '../model/terms.js';
import { compareScaled, isValidAmount, isValidCurrency, mustParseAmount } from './money.js';

/** Anything holding hard limits: a stored `Policy` or a validated request body. */
export interface PolicyLimits {
  hardLimits: HardLimits;
}

/**
 * Checks terms against one member's hard limits (FR-013, constitution IV) and returns the first
 * violated key, or `null`. Order: `currency`, `min_amount`, `max_amount`, `max_quantity`.
 *
 * Amounts are compared only in one currency: the policy's `currency`, or, when the policy names
 * none, the listing's currency (`listingCurrency`). Terms in any other currency violate `currency`
 * (a floor of 9 meant as USD must not pass "10 JPY"; MVP review 2026-11-09, D3). A policy with an
 * amount limit but no currency on an unpriced listing is refused at write time (`validatePolicy`);
 * should one exist anyway, its amount limits are treated as violated (`currency`) rather than
 * compared across currencies. A null quantity (a service without quantity) never violates
 * `max_quantity`. The caller is responsible for passing the policy of the member who is acting,
 * and for never revealing the limit value or the outcome to anyone else.
 */
export function checkHardLimits(
  policy: PolicyLimits | null | undefined,
  terms: Pick<Terms, 'price' | 'quantity'>,
  listingCurrency: string | null = null,
): HardLimitKey | null {
  if (!policy) return null;
  const { minAmount, maxAmount, maxQuantity, currency } = policy.hardLimits;

  if (currency !== undefined && terms.price.currency !== currency) return 'currency';
  const hasAmountLimit = minAmount !== undefined || maxAmount !== undefined;
  if (currency === undefined && hasAmountLimit && terms.price.currency !== listingCurrency) {
    return 'currency';
  }

  const price = mustParseAmount(terms.price.amount);
  if (minAmount !== undefined && compareScaled(price, mustParseAmount(minAmount)) < 0) {
    return 'min_amount';
  }
  if (maxAmount !== undefined && compareScaled(price, mustParseAmount(maxAmount)) > 0) {
    return 'max_amount';
  }
  if (maxQuantity !== undefined && terms.quantity !== null && terms.quantity > maxQuantity) {
    return 'max_quantity';
  }
  return null;
}

/**
 * Validates a private policy before it is stored. `validation_failed` when a limit is malformed or
 * `min_amount > max_amount`; `policy_conflicts_listing` for the listing owner when the policy
 * contradicts the advertised terms: for an offer `min_amount > price_amount`, for a want
 * `max_amount < price_amount`, or a `currency` other than the listing currency (spec edge case).
 * A member setting limits on someone else's listing is not subject to the conflict rule.
 * Returns the error to hand back, or `null` when the policy is acceptable.
 */
export function validatePolicy(
  policy: PolicyLimits,
  listing: Pick<Listing, 'side' | 'priceAmount' | 'currency'>,
  isOwner: boolean,
): DomainError | null {
  const { minAmount, maxAmount, maxQuantity, currency } = policy.hardLimits;

  if (minAmount !== undefined && !isValidAmount(minAmount)) {
    return validationFailed('min_amount is not a valid amount');
  }
  if (maxAmount !== undefined && !isValidAmount(maxAmount)) {
    return validationFailed('max_amount is not a valid amount');
  }
  if (maxQuantity !== undefined && (!Number.isInteger(maxQuantity) || maxQuantity < 1)) {
    return validationFailed('max_quantity must be an integer of at least 1');
  }
  if (currency !== undefined && !isValidCurrency(currency)) {
    return validationFailed('currency is not a valid currency code');
  }
  if (
    currency === undefined &&
    listing.currency === null &&
    (minAmount !== undefined || maxAmount !== undefined)
  ) {
    return validationFailed(
      'currency is required for an amount limit on a listing without a price (review D3)',
    );
  }
  if (
    minAmount !== undefined &&
    maxAmount !== undefined &&
    compareScaled(mustParseAmount(minAmount), mustParseAmount(maxAmount)) > 0
  ) {
    return validationFailed('min_amount must not exceed max_amount');
  }

  if (!isOwner) return null;

  if (listing.priceAmount !== null) {
    const advertised = mustParseAmount(listing.priceAmount);
    if (
      listing.side === 'offer' &&
      minAmount !== undefined &&
      compareScaled(mustParseAmount(minAmount), advertised) > 0
    ) {
      return policyConflictsListing('min_amount is above the advertised price of the offer');
    }
    if (
      listing.side === 'want' &&
      maxAmount !== undefined &&
      compareScaled(mustParseAmount(maxAmount), advertised) < 0
    ) {
      return policyConflictsListing('max_amount is below the advertised price of the want');
    }
  }
  if (currency !== undefined && listing.currency !== null && currency !== listing.currency) {
    return policyConflictsListing('currency differs from the listing currency');
  }
  return null;
}
