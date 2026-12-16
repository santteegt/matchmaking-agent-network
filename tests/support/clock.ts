import type { Clock } from '@mm/core';

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Fixed start of every test app: 2026-11-20T10:00:00Z (the date used in the skill document). */
export const TEST_START = '2026-11-20T10:00:00.000Z';

/**
 * A controllable `Clock` (core port). Time only moves when a test says so, so expiry, deadlines
 * and rate-limit windows are deterministic.
 */
export class FakeClock implements Clock {
  private current: number;

  constructor(start: string | number = TEST_START) {
    this.current = typeof start === 'number' ? start : Date.parse(start);
  }

  now(): number {
    return this.current;
  }

  /** Moves time forward by `ms` milliseconds. */
  advance(ms: number): void {
    if (ms < 0) throw new RangeError('FakeClock.advance cannot go backwards');
    this.current += ms;
  }

  /** Jumps to an ISO 8601 instant or epoch milliseconds. */
  set(instant: string | number): void {
    this.current = typeof instant === 'number' ? instant : Date.parse(instant);
  }

  /** The current time as ISO 8601, the way the API renders timestamps. */
  iso(): string {
    return new Date(this.current).toISOString();
  }
}
