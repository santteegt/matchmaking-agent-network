import { describe, expect, it } from 'vitest';
import { RATE_LIMIT_KEYS, allow, windowMs, windowStart } from './rateLimit.js';

const T = Date.UTC(2026, 10, 9, 13, 47, 21, 500); // 2026-11-09T13:47:21.500Z

describe('windowStart', () => {
  it('aligns the day window to 00:00:00 UTC', () => {
    expect(windowStart('listings_per_day', T)).toBe(Date.UTC(2026, 10, 9));
    expect(windowStart('listings_per_day', Date.UTC(2026, 10, 9))).toBe(Date.UTC(2026, 10, 9));
    expect(windowStart('listings_per_day', Date.UTC(2026, 10, 9) - 1)).toBe(Date.UTC(2026, 10, 8));
  });

  it('aligns hour windows to the start of the UTC hour', () => {
    const hour = Date.UTC(2026, 10, 9, 13);
    expect(windowStart('turns_per_hour', T)).toBe(hour);
    expect(windowStart('messages_per_negotiation_per_hour', T)).toBe(hour);
  });

  it('aligns the minute window to the start of the UTC minute', () => {
    expect(windowStart('checkins_per_minute', T)).toBe(Date.UTC(2026, 10, 9, 13, 47));
  });

  it('rolls over at the boundary', () => {
    const edge = Date.UTC(2026, 10, 9, 14);
    expect(windowStart('turns_per_hour', edge - 1)).toBe(Date.UTC(2026, 10, 9, 13));
    expect(windowStart('turns_per_hour', edge)).toBe(edge);
  });

  it('knows the four limit keys and refuses others', () => {
    expect(RATE_LIMIT_KEYS.sort()).toEqual([
      'checkins_per_minute',
      'listings_per_day',
      'messages_per_negotiation_per_hour',
      'turns_per_hour',
    ]);
    expect(() => windowStart('per_fortnight', T)).toThrow(RangeError);
    expect(() => windowMs('toString')).toThrow(RangeError);
  });

  it('window lengths are one day, one hour, one hour, one minute', () => {
    expect(windowMs('listings_per_day')).toBe(86_400_000);
    expect(windowMs('turns_per_hour')).toBe(3_600_000);
    expect(windowMs('messages_per_negotiation_per_hour')).toBe(3_600_000);
    expect(windowMs('checkins_per_minute')).toBe(60_000);
  });
});

describe('allow', () => {
  const key = 'turns_per_hour';
  const start = windowStart(key, T);
  const len = windowMs(key);

  it('admits while the count is below the limit', () => {
    expect(allow(0, 60, T, start, len)).toEqual({ ok: true });
    expect(allow(59, 60, T, start, len)).toEqual({ ok: true });
  });

  it('refuses at the limit with the whole seconds until the window ends', () => {
    // 13:47:21.500 -> window ends 14:00:00.000: 758.5 s, rounded up
    expect(allow(60, 60, T, start, len)).toEqual({ ok: false, retryAfterSeconds: 759 });
    expect(allow(500, 60, T, start, len)).toEqual({ ok: false, retryAfterSeconds: 759 });
  });

  it('retry-after is at least one second, even in the last millisecond', () => {
    const last = start + len - 1;
    expect(allow(60, 60, last, start, len)).toEqual({ ok: false, retryAfterSeconds: 1 });
  });

  it('a limit of zero refuses everything', () => {
    expect(allow(0, 0, T, start, len)).toMatchObject({ ok: false });
  });

  it('window rollover resets the decision: a new window starts at a count of zero', () => {
    const next = start + len;
    expect(windowStart(key, next)).toBe(next);
    expect(allow(0, 60, next, windowStart(key, next), len)).toEqual({ ok: true });
  });

  it('the minute window gives sub-minute retry hints', () => {
    const mStart = windowStart('checkins_per_minute', T);
    expect(allow(12, 12, T, mStart, windowMs('checkins_per_minute'))).toEqual({
      ok: false,
      retryAfterSeconds: 39,
    });
  });
});
