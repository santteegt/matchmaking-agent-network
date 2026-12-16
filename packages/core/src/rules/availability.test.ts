import { describe, expect, it } from 'vitest';
import { canTake, unitsTaken } from './availability.js';

describe('availability', () => {
  it('null means unlimited', () => {
    expect(canTake(null, 1_000_000)).toBe(true);
    expect(canTake(null, null)).toBe(true);
  });

  it('canTake compares the quantity with the remaining stock', () => {
    expect(canTake(5, 5)).toBe(true);
    expect(canTake(5, 6)).toBe(false);
    expect(canTake(0, 1)).toBe(false);
    expect(canTake(3, 1)).toBe(true);
  });

  it('refuses quantities that are not positive integers', () => {
    expect(canTake(5, 0)).toBe(false);
    expect(canTake(5, -1)).toBe(false);
    expect(canTake(5, 1.5)).toBe(false);
    expect(canTake(null, 0)).toBe(false);
  });

  it('a deal without quantity takes one unit of a finite stock', () => {
    expect(canTake(1, null)).toBe(true);
    expect(canTake(0, null)).toBe(false);
    expect(unitsTaken(null)).toBe(1);
  });

  it('unitsTaken is the quantity of a version that has one', () => {
    expect(unitsTaken(2)).toBe(2);
    expect(unitsTaken(5)).toBe(5);
  });
});
