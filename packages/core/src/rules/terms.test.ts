import { describe, expect, it } from 'vitest';
import { canonicalJson, canonicalTerms, termsHash } from './terms.js';
import type { Terms } from '../model/terms.js';
import type { Hasher } from '../ports/hash.js';

const base: Terms = {
  price: { amount: '10.50', currency: 'USD' },
  quantity: 2,
  scope: null,
  delivery: 'pickup',
  conditions: 'cash',
  expiresAt: 1_700_000_000_000,
};

describe('canonicalJson', () => {
  it('sorts keys at every level and drops whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: 'x', c: [2, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[2,{"y":2,"z":1}],"d":"x"},"b":1}',
    );
  });

  it('is independent of insertion order', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('drops undefined members, keeps null, escapes strings like JSON', () => {
    expect(canonicalJson({ a: undefined, b: null, c: 'q"\n' })).toBe('{"b":null,"c":"q\\"\\n"}');
  });

  it('refuses floats, NaN and unsupported values', () => {
    expect(() => canonicalJson({ a: 1.5 })).toThrow(RangeError);
    expect(() => canonicalJson({ a: NaN })).toThrow(RangeError);
    expect(() => canonicalJson({ a: () => 1 })).toThrow(TypeError);
    expect(() => canonicalJson({ a: 1n })).toThrow(TypeError);
  });
});

describe('canonicalTerms', () => {
  it('emits sorted keys, a decimal-string price and no whitespace', () => {
    expect(canonicalTerms(base)).toBe(
      '{"conditions":"cash","currency":"USD","delivery":"pickup","expires_at":1700000000000,' +
        '"price_amount":"10.5","quantity":2,"scope":null}',
    );
  });

  it('gives the same text for equivalent amount spellings', () => {
    const a = canonicalTerms(base);
    expect(canonicalTerms({ ...base, price: { amount: '10.5', currency: 'USD' } })).toBe(a);
    expect(canonicalTerms({ ...base, price: { amount: '010.50000000', currency: 'USD' } })).toBe(a);
  });

  it('differs when any term differs', () => {
    const a = canonicalTerms(base);
    const variants: Terms[] = [
      { ...base, price: { amount: '10.51', currency: 'USD' } },
      { ...base, price: { amount: '10.50', currency: 'EUR' } },
      { ...base, quantity: 3 },
      { ...base, quantity: null, scope: 'a week' },
      { ...base, delivery: 'post' },
      { ...base, conditions: 'card' },
      { ...base, expiresAt: base.expiresAt + 1 },
    ];
    for (const v of variants) expect(canonicalTerms(v)).not.toBe(a);
  });

  it('is valid JSON that round-trips to the same values', () => {
    const parsed = JSON.parse(canonicalTerms(base));
    expect(parsed).toEqual({
      conditions: 'cash',
      currency: 'USD',
      delivery: 'pickup',
      expires_at: 1_700_000_000_000,
      price_amount: '10.5',
      quantity: 2,
      scope: null,
    });
  });
});

describe('termsHash', () => {
  it('delegates to the injected Hasher with the canonical text', () => {
    const seen: string[] = [];
    const hasher: Hasher = {
      sha256Hex: (s) => {
        seen.push(s);
        return 'f'.repeat(64);
      },
    };
    const canonical = canonicalTerms(base);
    expect(termsHash(hasher, canonical)).toBe('f'.repeat(64));
    expect(seen).toEqual([canonical]);
  });
});
