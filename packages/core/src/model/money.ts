/** Decimal string matching `^\d{1,12}(\.\d{1,8})?$` (data-model "Conventions", research R10). */
export type Amount = string;

/** ISO 4217 code or token symbol matching `^[A-Z0-9]{3,10}$`. */
export type Currency = string;

export interface Money {
  amount: Amount;
  currency: Currency;
}

/** The core compares money as integers scaled by 10^AMOUNT_DECIMALS (research R10). */
export const AMOUNT_DECIMALS = 8;

/** Timestamps in the core are epoch milliseconds UTC. */
export type EpochMs = number;
