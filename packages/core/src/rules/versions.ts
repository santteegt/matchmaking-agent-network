import type { DomainError } from '../errors.js';
import { staleVersion, validationFailed } from '../errors.js';
import type { ListingKind } from '../model/listing.js';
import type { EpochMs } from '../model/money.js';
import type { ProposalVersion } from '../model/negotiation.js';
import type { Terms, TermsInput } from '../model/terms.js';
import { isValidAmount, isValidCurrency, normalizeAmount } from './money.js';

/** Maximum length of the free-text term fields (data-model "Conventions"). */
export const TERMS_TEXT_MAX = 1000;

/**
 * Optimistic version check (research R2, FR-019): the caller names the version it saw. Returns
 * `stale_version` carrying `current_version_no` when it is not the current one, else `null`.
 */
export function checkExpectedVersion(
  expectedVersionNo: number,
  currentVersionNo: number,
): DomainError | null {
  return expectedVersionNo === currentVersionNo ? null : staleVersion(currentVersionNo);
}

/** A version can be endorsed or approved only while it is `current` and before `expires_at`. */
export function isVersionLive(
  version: Pick<ProposalVersion, 'status' | 'expiresAt'>,
  now: EpochMs,
): boolean {
  return version.status === 'current' && version.expiresAt > now;
}

/**
 * `expires_at` defaults to the negotiation deadline and may not exceed it (FR-018, data-model
 * "proposal_versions"): a later request is capped, never rejected.
 */
export function resolveExpiresAt(requested: EpochMs | undefined, deadlineAt: EpochMs): EpochMs {
  return requested === undefined ? deadlineAt : Math.min(requested, deadlineAt);
}

/**
 * Term shape rules (FR-018): products require `quantity >= 1`; a service without quantity requires
 * a non-blank `scope`; a quantity, when given, is an integer of at least 1; price and currency match
 * their patterns; text fields stay within 1000 characters; an explicit `expiresAt` lies after
 * `now` when `now` is supplied. Returns `validation_failed` or `null`.
 */
export function validateTermsShape(
  kind: ListingKind,
  input: TermsInput,
  now?: EpochMs,
): DomainError | null {
  if (!isValidAmount(input.price?.amount)) return validationFailed('price amount is not valid');
  if (!isValidCurrency(input.price?.currency)) return validationFailed('currency is not valid');

  const { quantity } = input;
  if (quantity !== undefined && quantity !== null) {
    if (!Number.isInteger(quantity) || quantity < 1) {
      return validationFailed('quantity must be an integer of at least 1');
    }
  } else if (kind === 'product') {
    return validationFailed('quantity is required for products');
  }

  const scope = input.scope ?? null;
  if (kind === 'service' && (quantity === undefined || quantity === null)) {
    if (scope === null || scope.trim() === '') {
      return validationFailed('scope is required for a service without quantity');
    }
  }
  for (const [name, value] of [
    ['scope', scope],
    ['delivery', input.delivery],
    ['conditions', input.conditions],
  ] as const) {
    if (value === null) continue;
    if (typeof value !== 'string') return validationFailed(`${name} must be text`);
    if (value.length > TERMS_TEXT_MAX) {
      return validationFailed(`${name} is longer than ${TERMS_TEXT_MAX} characters`);
    }
  }

  if (input.expiresAt !== undefined) {
    if (!Number.isInteger(input.expiresAt)) return validationFailed('expires_at is not valid');
    if (now !== undefined && input.expiresAt <= now) {
      return validationFailed('expires_at must be in the future');
    }
  }
  return null;
}

/**
 * Builds the stored terms from validated input: the amount normalised, `quantity` and `scope` made
 * explicit nulls, and `expiresAt` defaulted and capped at the negotiation deadline.
 * Call `validateTermsShape` first.
 */
export function buildTerms(input: TermsInput, deadlineAt: EpochMs): Terms {
  return {
    price: { amount: normalizeAmount(input.price.amount), currency: input.price.currency },
    quantity: input.quantity ?? null,
    scope: input.scope ?? null,
    delivery: input.delivery,
    conditions: input.conditions,
    expiresAt: resolveExpiresAt(input.expiresAt, deadlineAt),
  };
}
