import { describe, expect, it } from 'vitest';
import {
  checkEscalationVariance,
  expectedEscalatedPrice,
  expectedPriceSchedule,
} from '../src/rules/escalation.js';

describe('§8.5 escalation rule — worked example verbatim', () => {
  const BASE = 1_00_000_00n; // ₹1,00,000

  it('year 2 @ 12% → ₹1,12,000 for both modes', () => {
    expect(expectedEscalatedPrice(BASE, 12, 2, 'compounding')).toBe(1_12_000_00n);
    expect(expectedEscalatedPrice(BASE, 12, 2, 'linear')).toBe(1_12_000_00n);
  });

  it('year 3 @ 12% → ₹1,25,440 compounding vs ₹1,24,000 linear', () => {
    expect(expectedEscalatedPrice(BASE, 12, 3, 'compounding')).toBe(1_25_440_00n);
    expect(expectedEscalatedPrice(BASE, 12, 3, 'linear')).toBe(1_24_000_00n);
  });

  it('schedule table matches the PRD', () => {
    const schedule = expectedPriceSchedule(BASE, 12, 3);
    expect(schedule).toEqual([
      { year: 1, compounding_minor: 1_00_000_00n, linear_minor: 1_00_000_00n },
      { year: 2, compounding_minor: 1_12_000_00n, linear_minor: 1_12_000_00n },
      { year: 3, compounding_minor: 1_25_440_00n, linear_minor: 1_24_000_00n },
    ]);
  });

  it('renewal notice at ₹1,20,000 vs expected ₹1,12,000 → variance ₹8,000', () => {
    const result = checkEscalationVariance({
      base_minor: BASE,
      rate_percent: 12,
      contract_year: 2,
      mode: 'compounding',
      actual_price_minor: 1_20_000_00n,
      source: 'renewal_notice',
    });
    expect(result.outcome).toBe('finding');
    expect(result.expected_minor).toBe(1_12_000_00n);
    expect(result.variance_minor).toBe(8_000_00n);
    expect(result.status).toBe('Potential');
    expect(result.actual_minor).toBe(1_20_000_00n);
  });

  it('correctly escalated renewal → no finding', () => {
    const result = checkEscalationVariance({
      base_minor: BASE,
      rate_percent: 12,
      contract_year: 2,
      mode: 'compounding',
      actual_price_minor: 1_12_000_00n,
      source: 'renewal_notice',
    });
    expect(result.outcome).toBe('no_finding');
    expect(result.variance_minor).toBe(0n);
  });

  it('a price below the contractual expectation is not leakage', () => {
    const result = checkEscalationVariance({
      base_minor: BASE,
      rate_percent: 12,
      contract_year: 3,
      mode: 'compounding',
      actual_price_minor: 1_20_000_00n,
      source: 'invoice',
    });
    expect(result.outcome).toBe('no_finding');
    expect(result.variance_minor).toBeLessThan(0n);
  });

  it('unspecified mode shows both schedules and stays Potential (conservative)', () => {
    const result = checkEscalationVariance({
      base_minor: BASE,
      rate_percent: 12,
      contract_year: 3,
      mode: 'unspecified',
      actual_price_minor: 1_30_000_00n,
      source: 'renewal_notice',
    });
    expect(result.outcome).toBe('finding');
    expect(result.expected_minor).toBe(1_25_440_00n);
    expect(result.expected_linear_minor).toBe(1_24_000_00n);
    expect(result.status).toBe('Potential');
    expect(result.assumptions.join(' ')).toMatch(/does not state/i);
    expect(result.variance_minor).toBe(4_560_00n);
  });

  it('applies caps when extracted', () => {
    const result = checkEscalationVariance({
      base_minor: BASE,
      rate_percent: 20,
      contract_year: 4,
      mode: 'compounding',
      actual_price_minor: 1_60_000_00n,
      cap_percent: 10,
      source: 'invoice',
    });
    // cap = 110% of base = ₹1,10,000 → actual ₹1,60,000 - cap = ₹50,000
    expect(result.expected_minor).toBe(1_10_000_00n);
    expect(result.variance_minor).toBe(50_000_00n);
    expect(result.assumptions.join(' ')).toMatch(/capped/i);
  });

  it('handles decimal rates exactly', () => {
    const r = expectedEscalatedPrice(1_00_000_00n, '5.5', 2, 'compounding');
    expect(r).toBe(1_05_500_00n);
  });
});
