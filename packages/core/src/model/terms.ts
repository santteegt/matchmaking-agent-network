import type { EpochMs, Money } from './money.js';

/** Terms of a proposal version (FR-018). `quantity` is required for products; `scope` for services without quantity. */
export interface Terms {
  price: Money;
  quantity: number | null;
  scope: string | null;
  delivery: string;
  conditions: string;
  expiresAt: EpochMs;
}

/** Terms as supplied by a caller: `expiresAt` is optional and defaults to the negotiation deadline. */
export interface TermsInput {
  price: Money;
  quantity?: number | null;
  scope?: string | null;
  delivery: string;
  conditions: string;
  expiresAt?: EpochMs;
}
