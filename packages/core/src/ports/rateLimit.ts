/** Fixed-window counter key (research R8, FR-006a). `scopeId` is the negotiation id for the message limit, `''` otherwise. */
export interface RateCounterKey {
  credentialId: string;
  limitKey: string;
  scopeId: string;
  windowStart: number;
}

export interface RateLimitRepository {
  /** Current count in the window; 0 when there is no row. */
  get(key: RateCounterKey): number;
  /** Adds one to the window's counter, creating it at 1, and returns the new count. */
  increment(key: RateCounterKey): number;
}
