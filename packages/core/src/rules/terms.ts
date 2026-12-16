import type { Hasher } from '../ports/hash.js';
import type { Terms } from '../model/terms.js';
import { normalizeAmount } from './money.js';

/**
 * Canonical JSON (research R10): object keys sorted by code point at every level, no insignificant
 * whitespace, strings escaped as JSON.stringify does. Accepts only what terms contain: strings,
 * integers, booleans, null, arrays and plain objects. `undefined` members are dropped; floats and
 * other values are refused because a canonical form must be reproducible everywhere.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isSafeInteger(value)) {
        throw new RangeError('canonical JSON accepts integers only; money is a decimal string');
      }
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
    }
    default:
      throw new TypeError(`cannot canonicalise a value of type ${typeof value}`);
  }
}

/**
 * The canonical JSON stored in `proposal_versions.terms_canonical`. Money is a normalised decimal
 * string, so `"10.50"` and `"10.5"` give the same text; keys are the column names of the version.
 */
export function canonicalTerms(terms: Terms): string {
  return canonicalJson({
    conditions: terms.conditions,
    currency: terms.price.currency,
    delivery: terms.delivery,
    expires_at: terms.expiresAt,
    price_amount: normalizeAmount(terms.price.amount),
    quantity: terms.quantity,
    scope: terms.scope,
  });
}

/** SHA-256 hex of the canonical text, through the injected hasher; informational only (R10). */
export function termsHash(hasher: Hasher, canonical: string): string {
  return hasher.sha256Hex(canonical);
}
