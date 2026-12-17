import { describe, expect, it } from 'vitest';
import {
  addBusinessDays,
  addDays,
  addMonths,
  diffDays,
  isValidIsoDate,
  monthsBetween,
  parseFlexibleDate,
  subtractBusinessDays,
} from '../src/dates.js';
import {
  annualize,
  inferFrequencyFromPeriod,
  normalizeToPeriod,
} from '../src/frequency.js';

describe('dates', () => {
  it('adds and subtracts calendar days across month boundaries', () => {
    expect(addDays('2027-01-31', -30)).toBe('2027-01-01');
    expect(addDays('2026-12-17', 15)).toBe('2027-01-01');
    expect(addDays('2027-01-01', -14)).toBe('2026-12-18');
  });

  it('computes day differences', () => {
    expect(diffDays('2026-12-17', '2027-01-01')).toBe(15);
    expect(diffDays('2027-01-01', '2026-12-17')).toBe(-15);
  });

  it('adds months clamping to month end', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-04-01', 12)).toBe('2027-04-01');
    expect(monthsBetween('2026-04-01', '2027-04-01')).toBe(12);
    expect(monthsBetween('2026-04-01', '2027-03-31')).toBe(11);
  });

  it('handles business days (Mon–Fri, no holidays)', () => {
    // 2027-01-01 is a Friday.
    expect(addBusinessDays('2027-01-04', -1)).toBe('2027-01-01');
    expect(addBusinessDays('2027-01-01', 1)).toBe('2027-01-04');
    expect(addBusinessDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(subtractBusinessDays('2027-01-04', 2)).toBe('2026-12-31');
  });

  it('validates ISO dates', () => {
    expect(isValidIsoDate('2027-01-31')).toBe(true);
    expect(isValidIsoDate('2027-02-30')).toBe(false);
    expect(isValidIsoDate('31/01/2027')).toBe(false);
  });

  it('parses Indian DD/MM/YYYY and flags ambiguity', () => {
    expect(parseFlexibleDate('31/01/2027')).toEqual({ iso: '2027-01-31', ambiguous: false });
    expect(parseFlexibleDate('01/02/2027')).toEqual({ iso: '2027-02-01', ambiguous: true });
  });
});

describe('frequency normalization', () => {
  it('normalizes annual to monthly (₹50,000/yr → ₹4,166.67/mo)', () => {
    expect(normalizeToPeriod(50_000_00n, 'annual', 'monthly')).toBe(4_166_67n);
  });

  it('normalizes annual to quarterly', () => {
    expect(normalizeToPeriod(50_000_00n, 'annual', 'quarterly')).toBe(12_500_00n);
  });

  it('annualizes monthly', () => {
    expect(annualize(4_000_00n, 'monthly')).toBe(48_000_00n);
  });

  it('returns null for usage-based and one-time', () => {
    expect(normalizeToPeriod(100n, 'usage-based', 'monthly')).toBeNull();
    expect(annualize(100n, 'one-time')).toBeNull();
  });

  it('infers cadence from inclusive billing period', () => {
    expect(inferFrequencyFromPeriod('2026-04-01', '2026-04-30')).toBe('monthly');
    expect(inferFrequencyFromPeriod('2026-04-01', '2026-06-30')).toBe('quarterly');
    expect(inferFrequencyFromPeriod('2026-04-01', '2027-03-31')).toBe('annual');
  });
});
