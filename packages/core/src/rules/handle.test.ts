import { describe, expect, it } from 'vitest';
import { RESERVED_HANDLES, validateHandle } from './handle.js';

describe('validateHandle', () => {
  it.each(['moonfox', 'a1b', 'quiet-oak_9', 'x'.repeat(24), '0abc'])('accepts %s', (h) => {
    expect(validateHandle(h)).toBeNull();
  });

  it.each([
    '',
    'ab',
    'x'.repeat(25),
    'Moonfox',
    '-abc',
    '_abc',
    'moon fox',
    'moon.fox',
    'moonfox!',
    'émile',
  ])('refuses %j as malformed (422 validation_failed)', (h) => {
    const error = validateHandle(h);
    expect(error?.code).toBe('validation_failed');
    expect(error?.status).toBe(422);
    expect(error?.details?.reason).toBe('format');
  });

  it.each(RESERVED_HANDLES)('refuses the reserved word %s', (h) => {
    const error = validateHandle(h);
    expect(error?.code).toBe('validation_failed');
    expect(error?.details?.reason).toBe('reserved');
  });

  it('reserves exactly admin, system and matchmaker', () => {
    expect([...RESERVED_HANDLES].sort()).toEqual(['admin', 'matchmaker', 'system']);
  });
});
