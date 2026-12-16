import { describe, expect, it } from 'vitest';
import { checkHardLimits, validatePolicy } from './limits.js';
import type { HardLimits } from '../model/policy.js';
import type { Terms } from '../model/terms.js';

const terms = (amount: string, quantity: number | null = 1, currency = 'USD') => ({
  price: { amount, currency },
  quantity,
});
// Amount limits are compared in the listing currency (USD here) when the policy names none (D3).
const policy = (hardLimits: HardLimits) => ({ hardLimits });

describe('checkHardLimits', () => {
  it('passes with no policy and with empty limits', () => {
    expect(checkHardLimits(null, terms('5'))).toBeNull();
    expect(checkHardLimits(undefined, terms('5'))).toBeNull();
    expect(checkHardLimits(policy({}), terms('5'), 'USD')).toBeNull();
  });

  it('refuses a price below min_amount and above max_amount, inclusive bounds pass', () => {
    const p = policy({ minAmount: '10', maxAmount: '20' });
    expect(checkHardLimits(p, terms('9.99999999'), 'USD')).toBe('min_amount');
    expect(checkHardLimits(p, terms('10'), 'USD')).toBeNull();
    expect(checkHardLimits(p, terms('20'), 'USD')).toBeNull();
    expect(checkHardLimits(p, terms('20.00000001'), 'USD')).toBe('max_amount');
  });

  it('compares amounts numerically, not lexically', () => {
    expect(checkHardLimits(policy({ maxAmount: '100' }), terms('9'), 'USD')).toBeNull();
    expect(checkHardLimits(policy({ minAmount: '9' }), terms('10'), 'USD')).toBeNull();
  });

  it('refuses a quantity above max_quantity; a null quantity never violates it', () => {
    const p = policy({ maxQuantity: 3 });
    expect(checkHardLimits(p, terms('5', 3), 'USD')).toBeNull();
    expect(checkHardLimits(p, terms('5', 4), 'USD')).toBe('max_quantity');
    expect(checkHardLimits(p, terms('5', null), 'USD')).toBeNull();
  });

  it('refuses another currency', () => {
    expect(checkHardLimits(policy({ currency: 'USD' }), terms('5', 1, 'EUR'), 'USD')).toBe(
      'currency',
    );
    expect(checkHardLimits(policy({ currency: 'USD' }), terms('5', 1, 'USD'), 'USD')).toBeNull();
  });

  it('reports currency, not an amount key, when the currency differs (amounts are not comparable)', () => {
    const p = policy({ currency: 'USD', minAmount: '100' });
    expect(checkHardLimits(p, terms('5', 1, 'EUR'), 'USD')).toBe('currency');
  });

  it('returns the first violated key in the order min_amount, max_amount, max_quantity', () => {
    const p = policy({ minAmount: '10', maxAmount: '5', maxQuantity: 1 });
    // 7 is above max_amount and below min_amount of an incoherent policy: min_amount comes first
    expect(checkHardLimits(p, terms('7', 2), 'USD')).toBe('min_amount');
    expect(checkHardLimits(policy({ maxAmount: '5', maxQuantity: 1 }), terms('7', 2), 'USD')).toBe(
      'max_amount',
    );
  });

  it('works on the widest legal amounts', () => {
    const p = policy({ maxAmount: '999999999999.99999999' });
    expect(checkHardLimits(p, terms('999999999999.99999999'), 'USD')).toBeNull();
    expect(
      checkHardLimits(
        policy({ maxAmount: '999999999999.99999998' }),
        terms('999999999999.99999999'),
        'USD',
      ),
    ).toBe('max_amount');
  });

  it('accepts a full Terms object', () => {
    const full: Terms = {
      price: { amount: '12', currency: 'USD' },
      quantity: 2,
      scope: null,
      delivery: 'd',
      conditions: 'c',
      expiresAt: 1,
    };
    expect(checkHardLimits(policy({ maxAmount: '10' }), full, 'USD')).toBe('max_amount');
  });
});

describe('validatePolicy', () => {
  const offer = { side: 'offer' as const, priceAmount: '100', currency: 'USD' };
  const want = { side: 'want' as const, priceAmount: '100', currency: 'USD' };

  it('accepts a coherent policy', () => {
    expect(validatePolicy(policy({ minAmount: '80', maxAmount: '120' }), offer, true)).toBeNull();
    expect(validatePolicy(policy({}), offer, true)).toBeNull();
  });

  it('refuses min_amount > max_amount as validation_failed, for owners and others', () => {
    for (const isOwner of [true, false]) {
      const e = validatePolicy(policy({ minAmount: '10', maxAmount: '9' }), offer, isOwner);
      expect(e?.code).toBe('validation_failed');
      expect(e?.status).toBe(422);
    }
    expect(validatePolicy(policy({ minAmount: '10', maxAmount: '10' }), offer, true)).toBeNull();
  });

  it('refuses malformed limits as validation_failed', () => {
    expect(validatePolicy(policy({ minAmount: 'abc' }), offer, true)?.code).toBe(
      'validation_failed',
    );
    expect(validatePolicy(policy({ maxAmount: '-1' }), offer, false)?.code).toBe(
      'validation_failed',
    );
    expect(validatePolicy(policy({ maxQuantity: 0 }), offer, true)?.code).toBe('validation_failed');
    expect(validatePolicy(policy({ maxQuantity: 1.5 }), offer, true)?.code).toBe(
      'validation_failed',
    );
    expect(validatePolicy(policy({ currency: 'usd' }), offer, true)?.code).toBe(
      'validation_failed',
    );
  });

  it('owner of an offer: min_amount above the advertised price conflicts', () => {
    expect(validatePolicy(policy({ minAmount: '100.00000001' }), offer, true)?.code).toBe(
      'policy_conflicts_listing',
    );
    expect(validatePolicy(policy({ minAmount: '100' }), offer, true)).toBeNull();
    // max_amount is not part of the offer rule
    expect(validatePolicy(policy({ maxAmount: '50' }), offer, true)).toBeNull();
  });

  it('owner of a want: max_amount below the advertised price conflicts', () => {
    expect(validatePolicy(policy({ maxAmount: '99.99999999' }), want, true)?.code).toBe(
      'policy_conflicts_listing',
    );
    expect(validatePolicy(policy({ maxAmount: '100' }), want, true)).toBeNull();
    expect(validatePolicy(policy({ minAmount: '500' }), want, true)).toBeNull();
  });

  it('owner: a currency other than the listing currency conflicts', () => {
    expect(validatePolicy(policy({ currency: 'EUR' }), offer, true)?.code).toBe(
      'policy_conflicts_listing',
    );
    expect(validatePolicy(policy({ currency: 'USD' }), offer, true)).toBeNull();
  });

  it("the conflict rule does not apply to a member setting limits on someone else's listing", () => {
    expect(validatePolicy(policy({ minAmount: '500' }), offer, false)).toBeNull();
    expect(validatePolicy(policy({ maxAmount: '1' }), want, false)).toBeNull();
    expect(validatePolicy(policy({ currency: 'EUR' }), offer, false)).toBeNull();
  });

  it('skips price and currency conflicts when the listing has none ("make an offer")', () => {
    const open = { side: 'offer' as const, priceAmount: null, currency: null };
    expect(validatePolicy(policy({ minAmount: '999', currency: 'EUR' }), open, true)).toBeNull();
    expect(validatePolicy(policy({ maxQuantity: 2 }), open, true)).toBeNull();
  });

  it('requires a currency for an amount limit on an unpriced listing (review D3)', () => {
    const open = { side: 'offer' as const, priceAmount: null, currency: null };
    for (const isOwner of [true, false]) {
      expect(validatePolicy(policy({ minAmount: '9' }), open, isOwner)?.code).toBe(
        'validation_failed',
      );
      expect(validatePolicy(policy({ maxAmount: '9' }), open, isOwner)?.code).toBe(
        'validation_failed',
      );
    }
  });
});

describe('checkHardLimits across currencies (review D3)', () => {
  it('a policy without a currency compares amounts in the listing currency only', () => {
    const floor = policy({ minAmount: '9' });
    expect(checkHardLimits(floor, terms('10', 1, 'USD'), 'USD')).toBeNull();
    expect(checkHardLimits(floor, terms('8', 1, 'USD'), 'USD')).toBe('min_amount');
    // 10 JPY is not above a floor of 9 USD: not comparable, reported as `currency`.
    expect(checkHardLimits(floor, terms('10', 1, 'JPY'), 'USD')).toBe('currency');
    expect(checkHardLimits(policy({ maxAmount: '9' }), terms('1', 1, 'EUR'), 'USD')).toBe(
      'currency',
    );
  });

  it('without any currency to compare in, amount limits are violated rather than compared', () => {
    expect(checkHardLimits(policy({ minAmount: '9' }), terms('10', 1, 'USD'), null)).toBe(
      'currency',
    );
  });

  it('limits without amounts need no currency', () => {
    expect(checkHardLimits(policy({ maxQuantity: 5 }), terms('10', 1, 'JPY'), 'USD')).toBeNull();
    expect(checkHardLimits(policy({ maxQuantity: 5 }), terms('10', 6, 'JPY'), null)).toBe(
      'max_quantity',
    );
  });
});
