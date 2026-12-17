import { describe, expect, it } from 'vitest';
import {
  addMoney,
  formatINR,
  formatMoney,
  groupIndian,
  money,
  parseMajorToMinor,
  percentOf,
  roundDivide,
} from '../src/money.js';

describe('money (integer paise, no floats)', () => {
  it('formats INR with Indian grouping', () => {
    expect(formatINR(10_000_00)).toBe('₹10,000');
    expect(formatINR(1_00_000_00)).toBe('₹1,00,000');
    expect(formatINR(48_000_00)).toBe('₹48,000');
    expect(formatINR(12_544_000)).toBe('₹1,25,440');
    expect(formatINR(-4_000_00)).toBe('-₹4,000');
  });

  it('shows paise only when non-zero', () => {
    expect(formatINR(4_166_67)).toBe('₹4,166.67');
    expect(formatINR(4_166_00)).toBe('₹4,166');
    expect(formatINR(100)).toBe('₹1');
  });

  it('groups Indian digits correctly', () => {
    expect(groupIndian('1234567')).toBe('12,34,567');
    expect(groupIndian('100000')).toBe('1,00,000');
    expect(groupIndian('999')).toBe('999');
  });

  it('computes exact percentages', () => {
    expect(percentOf(money(4_000_00), 18).minor).toBe(720_00n);
    expect(percentOf(money(14_000_00), 18).minor).toBe(2_520_00n);
    expect(percentOf(money(10_000_00), '0.5').minor).toBe(50_00n);
  });

  it('rounds half away from zero', () => {
    expect(roundDivide(1n, 2n)).toBe(1n);
    expect(roundDivide(-1n, 2n)).toBe(-1n);
    expect(roundDivide(5n, 2n)).toBe(3n);
  });

  it('rejects mixing currencies', () => {
    expect(() => addMoney(money(100, 'INR'), money(100, 'USD'))).toThrow(/Currency mismatch/);
  });

  it('parses major decimals to minor units without float drift', () => {
    expect(parseMajorToMinor('4,166.67')).toBe(4_166_67n);
    expect(parseMajorToMinor('₹1,00,000')).toBe(1_00_000_00n);
    expect(parseMajorToMinor('0.1')).toBe(10n);
  });

  it('formats USD without Indian grouping', () => {
    expect(formatMoney(money(1_234_56, 'USD'))).toBe('$1,234.56');
  });
});
