import type { Amount, Currency } from '../model/money.js';
import type { ProposalGuardRule } from '../model/guards.js';
import { mustParseAmount } from './money.js';

/** Default of GUARD_PRICE_FACTOR (feature 003, D2c). */
export const DEFAULT_GUARD_PRICE_FACTOR = 10;
/** Smallest factor a deployment may set. */
export const MIN_GUARD_PRICE_FACTOR = 2;

/** Everything rules a to c look at; all of it is visible to both participants. */
export interface ProposalGuardFacts {
  proposed: {
    /** Validated by terms_shape. */
    amount: Amount;
    currency: Currency;
    quantity: number | null;
    /** canonicalTerms() of the terms as they would be stored; null when no version exists yet. */
    canonical: string | null;
  };
  /** The listing as it is now. */
  listing: { amount: Amount | null; currency: Currency | null };
  /** Currency of version 1; null when the negotiation has no version yet (or does not exist). */
  firstVersionCurrency: Currency | null;
  /** The version named by current_version_no; null for version 1. */
  current: {
    versionNo: number;
    amount: Amount;
    quantity: number | null;
    /** proposal_versions.terms_canonical */
    canonical: string;
    /** isVersionLive(version, now) */
    live: boolean;
  } | null;
  /** GUARD_PRICE_FACTOR, an integer >= 2. */
  priceFactor: number;
}

export interface ProposalGuardViolation {
  rule: ProposalGuardRule;
  message: string;
}
export type ProposalGuardCheck = (facts: ProposalGuardFacts) => ProposalGuardViolation | null;

/**
 * Rule a (feature 003, D2a): one currency per negotiation. Version 1 fixes it; the listing binds
 * only version 1.
 */
export function checkCurrencyContinuity(facts: ProposalGuardFacts): ProposalGuardViolation | null {
  const expected = facts.firstVersionCurrency ?? facts.listing.currency;
  if (expected !== null && facts.proposed.currency !== expected) {
    return {
      rule: 'currency',
      message: `This negotiation is in ${expected}; propose in ${expected}`,
    };
  }
  return null;
}

/** Rule b (D2b): the terms may not repeat the live current version; endorse it instead. */
export function checkUnchangedTerms(facts: ProposalGuardFacts): ProposalGuardViolation | null {
  const { current, proposed } = facts;
  if (
    current !== null &&
    current.live &&
    proposed.canonical !== null &&
    proposed.canonical === current.canonical
  ) {
    return {
      rule: 'unchanged_terms',
      message: `These terms equal the current version ${current.versionNo}; endorse it instead of proposing it again`,
    };
  }
  return null;
}

/**
 * Rule c (D2c): the amount may not move more than `priceFactor` times up or down from the previous
 * version (the listing price for version 1), unless the price per unit stays within it. Bounds are
 * inclusive; scaled bigint arithmetic only.
 */
export function checkPriceMovement(facts: ProposalGuardFacts): ProposalGuardViolation | null {
  const { current, listing, proposed } = facts;
  const refAmount = current ? current.amount : listing.amount;
  const qR = current ? current.quantity : 1;
  if (refAmount === null) return null;
  const P = mustParseAmount(proposed.amount);
  const R = mustParseAmount(refAmount);
  const F = BigInt(facts.priceFactor);
  if (P === 0n || R === 0n) return null;
  const rawOut = P > F * R || P * F < R;
  let unitOut = true;
  if (proposed.quantity !== null && qR !== null) {
    const qP = BigInt(proposed.quantity);
    const qRb = BigInt(qR);
    unitOut = P * qRb > F * R * qP || P * qRb * F < R * qP;
  }
  if (rawOut && unitOut) {
    return {
      rule: 'price_movement',
      message: `The price may not move more than ${facts.priceFactor} times up or down from ${
        current ? 'the previous version' : 'the listing price'
      }`,
    };
  }
  return null;
}

/** Rules a to c in stage order. */
export const PROPOSAL_GUARDS: ReadonlyArray<{
  rule: ProposalGuardRule;
  check: ProposalGuardCheck;
}> = [
  { rule: 'currency', check: checkCurrencyContinuity },
  { rule: 'unchanged_terms', check: checkUnchangedTerms },
  { rule: 'price_movement', check: checkPriceMovement },
];

/** The first violation in PROPOSAL_GUARDS order, or null. */
export function checkProposalGuards(facts: ProposalGuardFacts): ProposalGuardViolation | null {
  for (const { check } of PROPOSAL_GUARDS) {
    const violation = check(facts);
    if (violation) return violation;
  }
  return null;
}
