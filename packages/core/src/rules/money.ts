import { AMOUNT_DECIMALS } from '../model/money.js';
import type { Amount, Currency } from '../model/money.js';

/**
 * Money is integer-scaled, never a float (research R10): an amount string is parsed into a bigint
 * holding `amount * 10^AMOUNT_DECIMALS`. The widest legal amount, 12 integer and 8 fractional
 * digits, has 20 digits, which exceeds Number.MAX_SAFE_INTEGER, so the scaled form is a bigint.
 */

/** Decimal string, 1 to 12 integer digits and up to 8 fractional digits (data-model "Conventions"). */
export const AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,8})?$/;

/** ISO 4217 code or token symbol (data-model "Conventions"). */
export const CURRENCY_PATTERN = /^[A-Z0-9]{3,10}$/;

const SCALE = 10n ** BigInt(AMOUNT_DECIMALS);

export function isValidAmount(value: unknown): value is Amount {
  return typeof value === 'string' && AMOUNT_PATTERN.test(value);
}

export function isValidCurrency(value: unknown): value is Currency {
  return typeof value === 'string' && CURRENCY_PATTERN.test(value);
}

/** Parses an amount string into its scaled integer, or `null` when it does not match the pattern. */
export function parseAmount(value: string): bigint | null {
  if (!isValidAmount(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(AMOUNT_DECIMALS, '0'));
}

/** Like `parseAmount` but for values the caller already validated; an invalid value is a bug. */
export function mustParseAmount(value: string): bigint {
  const scaled = parseAmount(value);
  if (scaled === null) throw new RangeError(`not a valid amount: ${JSON.stringify(value)}`);
  return scaled;
}

/** Formats a scaled integer as the shortest decimal string: no trailing zeros, no leading zeros. */
export function formatAmount(scaled: bigint): Amount {
  if (scaled < 0n) throw new RangeError('amounts are never negative');
  const whole = scaled / SCALE;
  const fraction = (scaled % SCALE).toString().padStart(AMOUNT_DECIMALS, '0').replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
}

/** The canonical decimal string of an amount: `"10.50"` and `"010.5"` both become `"10.5"`. */
export function normalizeAmount(value: string): Amount {
  return formatAmount(mustParseAmount(value));
}

export function compareScaled(a: bigint, b: bigint): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares two valid amount strings numerically (`"9"` is below `"10"`, `"1.50"` equals `"1.5"`). */
export function compareAmounts(a: string, b: string): -1 | 0 | 1 {
  return compareScaled(mustParseAmount(a), mustParseAmount(b));
}
