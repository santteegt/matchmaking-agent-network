import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../apps/service/src/config.js';

/** `GUARD_PRICE_FACTOR` (feature 003, T307; FR-206). */

const SECRET = 'x'.repeat(32);
const base = { MATCHMAKER_MODULE_LAUNCH_SECRET: SECRET };

describe('[guards] GUARD_PRICE_FACTOR', () => {
  it('defaults to 10 and leaves negotiation and limits untouched', () => {
    const c = loadConfig(base);
    expect(c.guards).toEqual({ priceFactor: 10 });
    expect(c.negotiation).toEqual({ deadlineDays: 7, maxVersions: 12, stalledAfterHours: 48 });
    expect(Object.keys(c.limits).sort()).toEqual([
      'checkins_per_minute',
      'listings_per_day',
      'max_versions',
      'messages_per_negotiation_per_hour',
      'negotiation_deadline_days',
      'turns_per_hour',
    ]);
  });

  it('reads an integer of at least 2', () => {
    expect(loadConfig({ ...base, GUARD_PRICE_FACTOR: '3' }).guards.priceFactor).toBe(3);
    expect(loadConfig({ ...base, GUARD_PRICE_FACTOR: '2' }).guards.priceFactor).toBe(2);
  });

  it.each(['1', '0', '2.5', 'ten'])('stops the service at startup for %s', (value) => {
    let caught: unknown;
    try {
      loadConfig({ ...base, GUARD_PRICE_FACTOR: value });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    expect((caught as ConfigError).issues.join('\n')).toContain('GUARD_PRICE_FACTOR');
  });
});
