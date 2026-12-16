import { describe, expect, it } from 'vitest';
import { parseSince } from '../../packages/core/src/index.js';

/** The pilot report's `since` parser (task T132): a plain UTC date or an ISO 8601 date-time with a zone. */

describe('parseSince', () => {
  it.each([
    ['2026-11-14', Date.UTC(2026, 10, 14)],
    ['2026-11-14T00:00:00Z', Date.UTC(2026, 10, 14)],
    ['2026-11-14T00:00Z', Date.UTC(2026, 10, 14)],
    ['2026-11-14T00:00:00.250Z', Date.UTC(2026, 10, 14, 0, 0, 0, 250)],
    ['2026-11-14T02:00:00+02:00', Date.UTC(2026, 10, 14)],
    ['2026-11-13T22:30:00-01:30', Date.UTC(2026, 10, 14)],
    ['2024-02-29', Date.UTC(2024, 1, 29)],
    ['2999-01-01', Date.UTC(2999, 0, 1)],
  ])('accepts %s', (value, expected) => {
    expect(parseSince(value)).toBe(expected);
  });

  it.each([
    '',
    ' ',
    'nope',
    '2026-13-40',
    '2026-02-30',
    '2025-02-29',
    '2026-11-14T24:00:00Z',
    '2026-11-14T10:61:00Z',
    '2026-11-14T10:00:61Z',
    '2026-11-14T10:00:00',
    '2026-11-14T10:00:00+0200',
    '2026-11-14T10:00:00+25:00',
    '2026-11-14 10:00:00Z',
    '2026-11-14t10:00:00z',
    '14-11-2026',
    '2026-1-4',
    '1700000000000',
  ])('refuses %j', (value) => {
    expect(parseSince(value)).toBeNull();
  });
});
