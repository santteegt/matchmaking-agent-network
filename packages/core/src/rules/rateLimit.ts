/**
 * Fixed-window rate limiting decisions (research R8, FR-006a). Counters live in storage; this
 * module only decides, from a count and a clock reading, so it is pure and testable with a fake
 * clock. Windows are aligned to UTC.
 */

/** The four limits of R8 and the window each one uses. */
export const RATE_LIMIT_WINDOWS = {
  listings_per_day: 24 * 60 * 60 * 1000,
  turns_per_hour: 60 * 60 * 1000,
  messages_per_negotiation_per_hour: 60 * 60 * 1000,
  checkins_per_minute: 60 * 1000,
} as const;

export type RateLimitKey = keyof typeof RATE_LIMIT_WINDOWS;

export const RATE_LIMIT_KEYS = Object.keys(RATE_LIMIT_WINDOWS) as RateLimitKey[];

/** Window length in milliseconds for a limit key; throws RangeError for an unknown key. */
export function windowMs(limitKey: string): number {
  if (!Object.prototype.hasOwnProperty.call(RATE_LIMIT_WINDOWS, limitKey)) {
    throw new RangeError(`unknown rate limit key: ${limitKey}`);
  }
  return RATE_LIMIT_WINDOWS[limitKey as RateLimitKey];
}

/** Start (epoch ms) of the UTC day, hour or minute window of `limitKey` that contains `now`. */
export function windowStart(limitKey: string, now: number): number {
  const size = windowMs(limitKey);
  return now - (((now % size) + size) % size);
}

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

/**
 * Whether one more request fits in the window. `count` is the number already recorded in the
 * window that started at `windowStart` and lasts `windowLengthMs` (see `windowMs`). Over the limit,
 * `retryAfterSeconds` is the whole seconds until the window ends, at least 1, for `Retry-After`.
 */
export function allow(
  count: number,
  limit: number,
  now: number,
  windowStartMs: number,
  windowLengthMs: number,
): RateDecision {
  if (count < limit) return { ok: true };
  const remainingMs = windowStartMs + windowLengthMs - now;
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
}
