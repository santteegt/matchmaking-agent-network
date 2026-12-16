import { describe, expect, it } from 'vitest';
import {
  buildTerms,
  checkExpectedVersion,
  isVersionLive,
  resolveExpiresAt,
  validateTermsShape,
  TERMS_TEXT_MAX,
} from './versions.js';
import type { TermsInput } from '../model/terms.js';

const input = (over: Partial<TermsInput> = {}): TermsInput => ({
  price: { amount: '10', currency: 'USD' },
  quantity: 1,
  delivery: 'd',
  conditions: 'c',
  ...over,
});

describe('checkExpectedVersion', () => {
  it('passes on a match and gives stale_version with current_version_no otherwise', () => {
    expect(checkExpectedVersion(3, 3)).toBeNull();
    expect(checkExpectedVersion(0, 0)).toBeNull();
    const e = checkExpectedVersion(2, 3);
    expect(e?.code).toBe('stale_version');
    expect(e?.status).toBe(409);
    expect(e?.details?.currentVersionNo).toBe(3);
    expect(checkExpectedVersion(4, 3)?.details?.currentVersionNo).toBe(3);
  });
});

describe('isVersionLive', () => {
  it('needs status current and expires_at after now', () => {
    expect(isVersionLive({ status: 'current', expiresAt: 101 }, 100)).toBe(true);
    expect(isVersionLive({ status: 'current', expiresAt: 100 }, 100)).toBe(false);
    expect(isVersionLive({ status: 'current', expiresAt: 99 }, 100)).toBe(false);
    expect(isVersionLive({ status: 'superseded', expiresAt: 500 }, 100)).toBe(false);
    expect(isVersionLive({ status: 'expired', expiresAt: 500 }, 100)).toBe(false);
  });
});

describe('resolveExpiresAt', () => {
  it('defaults to the deadline and caps at it', () => {
    expect(resolveExpiresAt(undefined, 1000)).toBe(1000);
    expect(resolveExpiresAt(500, 1000)).toBe(500);
    expect(resolveExpiresAt(1000, 1000)).toBe(1000);
    expect(resolveExpiresAt(2000, 1000)).toBe(1000);
  });
});

describe('validateTermsShape', () => {
  it('products require quantity >= 1', () => {
    expect(validateTermsShape('product', input())).toBeNull();
    expect(validateTermsShape('product', input({ quantity: undefined }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('product', input({ quantity: null }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('product', input({ quantity: 0 }))?.code).toBe('validation_failed');
    expect(validateTermsShape('product', input({ quantity: -2 }))?.code).toBe('validation_failed');
    expect(validateTermsShape('product', input({ quantity: 1.5 }))?.code).toBe('validation_failed');
  });

  it('services without quantity require a scope; with quantity they do not', () => {
    expect(
      validateTermsShape('service', input({ quantity: undefined, scope: 'two hours' })),
    ).toBeNull();
    expect(validateTermsShape('service', input({ quantity: null, scope: 'two hours' }))).toBeNull();
    expect(validateTermsShape('service', input({ quantity: undefined }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('service', input({ quantity: undefined, scope: '   ' }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('service', input({ quantity: 2 }))).toBeNull();
    expect(validateTermsShape('service', input({ quantity: 0, scope: 'x' }))?.code).toBe(
      'validation_failed',
    );
  });

  it('checks price and currency patterns', () => {
    expect(
      validateTermsShape('product', input({ price: { amount: '-1', currency: 'USD' } }))?.code,
    ).toBe('validation_failed');
    expect(
      validateTermsShape('product', input({ price: { amount: '1.123456789', currency: 'USD' } }))
        ?.code,
    ).toBe('validation_failed');
    expect(
      validateTermsShape('product', input({ price: { amount: '1', currency: 'usd' } }))?.code,
    ).toBe('validation_failed');
  });

  it('limits text fields to 1000 characters', () => {
    const long = 'x'.repeat(TERMS_TEXT_MAX + 1);
    expect(validateTermsShape('product', input({ delivery: long }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('product', input({ conditions: long }))?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('service', input({ quantity: null, scope: long }))?.code).toBe(
      'validation_failed',
    );
    expect(
      validateTermsShape('product', input({ delivery: 'x'.repeat(TERMS_TEXT_MAX) })),
    ).toBeNull();
  });

  it('refuses an explicit expires_at that is not after now', () => {
    expect(validateTermsShape('product', input({ expiresAt: 100 }), 100)?.code).toBe(
      'validation_failed',
    );
    expect(validateTermsShape('product', input({ expiresAt: 101 }), 100)).toBeNull();
    expect(validateTermsShape('product', input({ expiresAt: 50 }))).toBeNull(); // no clock given
  });
});

describe('buildTerms', () => {
  it('normalises the amount, makes absent quantity and scope null, defaults and caps the expiry', () => {
    const t = buildTerms(
      input({ price: { amount: '10.50', currency: 'USD' }, quantity: undefined, scope: 's' }),
      9000,
    );
    expect(t).toEqual({
      price: { amount: '10.5', currency: 'USD' },
      quantity: null,
      scope: 's',
      delivery: 'd',
      conditions: 'c',
      expiresAt: 9000,
    });
    expect(buildTerms(input({ expiresAt: 100 }), 9000).expiresAt).toBe(100);
    expect(buildTerms(input({ expiresAt: 99_999 }), 9000).expiresAt).toBe(9000);
  });
});
