import { describe, expect, it } from 'vitest';
import {
  compareAmounts,
  compareScaled,
  formatAmount,
  isValidAmount,
  isValidCurrency,
  mustParseAmount,
  normalizeAmount,
  parseAmount,
} from './money.js';

describe('money', () => {
  it('parses decimal strings into integers scaled by 10^8', () => {
    expect(parseAmount('0')).toBe(0n);
    expect(parseAmount('1')).toBe(100_000_000n);
    expect(parseAmount('1.5')).toBe(150_000_000n);
    expect(parseAmount('0.00000001')).toBe(1n);
    expect(parseAmount('012')).toBe(1_200_000_000n);
  });

  it('holds the widest legal amount exactly, beyond Number.MAX_SAFE_INTEGER', () => {
    const max = '999999999999.99999999';
    const scaled = parseAmount(max);
    expect(scaled).toBe(99_999_999_999_999_999_999n);
    expect(scaled! > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(formatAmount(scaled!)).toBe(max);
  });

  it('rejects everything outside ^\\d{1,12}(\\.\\d{1,8})?$', () => {
    for (const bad of [
      '',
      '.5',
      '5.',
      '-1',
      '+1',
      '1e3',
      '1,5',
      ' 1',
      '1 ',
      '1.123456789',
      '1234567890123',
      '0x10',
      'NaN',
      'Infinity',
    ]) {
      expect(parseAmount(bad), bad).toBeNull();
      expect(isValidAmount(bad), bad).toBe(false);
    }
    expect(isValidAmount(12)).toBe(false);
    expect(isValidAmount(undefined)).toBe(false);
  });

  it('formats to the shortest decimal string and round-trips', () => {
    expect(formatAmount(0n)).toBe('0');
    expect(formatAmount(100_000_000n)).toBe('1');
    expect(formatAmount(150_000_000n)).toBe('1.5');
    expect(formatAmount(1n)).toBe('0.00000001');
    expect(() => formatAmount(-1n)).toThrow(RangeError);
    for (const s of ['0', '7', '10.25', '0.1', '123456789012.12345678']) {
      expect(formatAmount(mustParseAmount(s))).toBe(s);
    }
  });

  it('normalises equivalent spellings to one string', () => {
    expect(normalizeAmount('10.50')).toBe('10.5');
    expect(normalizeAmount('010.5')).toBe('10.5');
    expect(normalizeAmount('10.00')).toBe('10');
    expect(normalizeAmount('0.0')).toBe('0');
  });

  it('compares numerically, not as text', () => {
    expect(compareAmounts('9', '10')).toBe(-1);
    expect(compareAmounts('10', '9')).toBe(1);
    expect(compareAmounts('1.50', '1.5')).toBe(0);
    expect(compareAmounts('0.1', '0.09999999')).toBe(1);
    expect(compareScaled(1n, 2n)).toBe(-1);
  });

  it('does not suffer float rounding', () => {
    // 0.1 + 0.2 !== 0.3 with floats; scaled integers add exactly
    expect(mustParseAmount('0.1') + mustParseAmount('0.2')).toBe(mustParseAmount('0.3'));
  });

  it('mustParseAmount throws on invalid input', () => {
    expect(() => mustParseAmount('abc')).toThrow(RangeError);
  });

  it('validates currency codes', () => {
    for (const ok of ['USD', 'XDAI', 'WETH', 'USDC', 'ABC123XYZ0'])
      expect(isValidCurrency(ok)).toBe(true);
    for (const bad of ['us', 'usd', 'ABCDEFGHIJK', 'US D', '', 5])
      expect(isValidCurrency(bad)).toBe(false);
  });
});
