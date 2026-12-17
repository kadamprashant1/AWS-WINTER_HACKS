import { describe, expect, it } from 'vitest';
import {
  assignImpactBucket,
  summarizeImpact,
  type ImpactFinding,
} from '../src/rules/impact.js';
import { classifyBillingRisk, classifyNoticeRisk } from '../src/rules/risk.js';
import {
  buildAllowedNumericSet,
  extractNumericTokens,
  normalizeNumericToken,
  validateExplanationNumbers,
} from '../src/explain.js';

const finding = (over: Partial<ImpactFinding>): ImpactFinding => ({
  type: 'Billing discrepancy',
  verification_status: 'Verified difference',
  impact_bucket: 'Recoverable',
  amount_minor: 4_000_00,
  run_rate_annual_minor: 48_000_00,
  ...over,
});

describe('§5.3 / §8.7 impact buckets', () => {
  it('Potential savings = Recoverable + Avoidable (+ marked commitments only)', () => {
    const findings: ImpactFinding[] = [
      finding({ amount_minor: 12_000_00, impact_bucket: 'Recoverable' }),
      finding({
        type: 'Escalation variance',
        verification_status: 'Potential',
        impact_bucket: 'Avoidable',
        amount_minor: 8_000_00,
        run_rate_annual_minor: null,
      }),
      finding({
        type: 'Not comparable item',
        verification_status: 'Not comparable',
        impact_bucket: null,
        amount_minor: 50_000_00,
        run_rate_annual_minor: null,
      }),
      finding({
        type: 'Exit constraint',
        verification_status: 'Informational',
        impact_bucket: null,
        amount_minor: null,
        run_rate_annual_minor: null,
      }),
    ];
    const contracts = [
      { contract_id: 'ct_hub', decision: 'undecided' as const, renewal_value_minor: 50_000_00 },
      { contract_id: 'ct_mnt', decision: 'cancel' as const, renewal_value_minor: 1_00_000_00 },
    ];
    const s = summarizeImpact(findings, contracts);
    expect(s.recoverable_minor).toBe(12_000_00);
    expect(s.avoidable_minor).toBe(8_000_00);
    expect(s.commitment_at_risk_minor).toBe(1_00_000_00);
    expect(s.potential_savings_minor).toBe(1_20_000_00);
    expect(s.run_rate_annual_minor).toBe(48_000_00);
    expect(s.buckets['Run-rate']).toBe(48_000_00);
    expect(s.counts.excluded_not_comparable).toBe(1);
    expect(s.counts.excluded_informational).toBe(1);
    expect(s.renewal_commitments_90d_minor).toBe(1_50_000_00);
  });

  it('does not count Not comparable or unknown payment status', () => {
    const s = summarizeImpact([]);
    expect(s.potential_savings_minor).toBe(0);
    expect(
      assignImpactBucket({ type: 'Potential duplicate invoice', amount_minor: 100, payment_status: 'unknown' }),
    ).toBeNull();
    expect(
      assignImpactBucket({ type: 'Potential duplicate invoice', amount_minor: 100, payment_status: 'paid' }),
    ).toBe('Recoverable');
    expect(
      assignImpactBucket({ type: 'Potential duplicate invoice', amount_minor: 100, payment_status: 'unpaid' }),
    ).toBe('Avoidable');
    expect(
      assignImpactBucket({ type: 'Escalation variance', amount_minor: 100, source: 'renewal_notice' }),
    ).toBe('Avoidable');
  });

  it('run-rate only counts verified recurring discrepancies', () => {
    const s = summarizeImpact([
      finding({ verification_status: 'Potential', amount_minor: 4_000_00, run_rate_annual_minor: 48_000_00 }),
    ]);
    expect(s.run_rate_annual_minor).toBe(0);
  });
});

describe('§8.8 risk classification', () => {
  it('billing: ≥10% of component OR ≥ ₹10,000 cumulative → High, else Medium', () => {
    expect(
      classifyBillingRisk({ differenceMinor: 4_000_00n, componentAmountMinor: 10_000_00n, cumulativeMinor: 4_000_00n }),
    ).toBe('High');
    expect(
      classifyBillingRisk({ differenceMinor: 500_00n, componentAmountMinor: 10_000_00n, cumulativeMinor: 500_00n }),
    ).toBe('Medium');
    expect(
      classifyBillingRisk({ differenceMinor: 500_00n, componentAmountMinor: 50_000_00n, cumulativeMinor: 10_000_00n }),
    ).toBe('High');
  });

  it('notice risk respects day bands and auto-renewal', () => {
    expect(classifyNoticeRisk({ daysRemaining: 10, status: 'Notice window open', autoRenewal: true })).toBe('High');
    expect(classifyNoticeRisk({ daysRemaining: 30, status: 'Notice window open', autoRenewal: true })).toBe('Medium');
    expect(classifyNoticeRisk({ daysRemaining: 60, status: 'Notice window open', autoRenewal: true })).toBe('Low');
    expect(classifyNoticeRisk({ daysRemaining: 120, status: 'Active', autoRenewal: true })).toBeNull();
    expect(classifyNoticeRisk({ daysRemaining: -2, status: 'Deadline passed', autoRenewal: true })).toBe('High');
    expect(classifyNoticeRisk({ daysRemaining: 10, status: 'Notice window open', autoRenewal: false })).toBeNull();
  });
});

describe('Stage-6 explanation numeric allow-list', () => {
  it('normalises tokens', () => {
    expect(normalizeNumericToken('4,000')).toBe('4000');
    expect(normalizeNumericToken('4000.00')).toBe('4000');
    expect(normalizeNumericToken('4,000.50')).toBe('4000.5');
  });

  it('accepts an explanation whose numbers all come from the finding', () => {
    const allowed = buildAllowedNumericSet([4_000_00, 720_00, 4720_00, '48,000', 18]);
    const text = 'The invoice is ₹4,000 above the contract price, plus ₹720 GST (18%), a total difference of ₹4,720.';
    expect(validateExplanationNumbers(text, allowed)).toEqual({ valid: true, unexpected: [] });
  });

  it('rejects an invented number', () => {
    const allowed = buildAllowedNumericSet([4_000_00, 720_00]);
    const text = 'The invoice is ₹4,000 above contract, so you overpaid by ₹9,999 in total.';
    const result = validateExplanationNumbers(text, allowed);
    expect(result.valid).toBe(false);
    expect(result.unexpected).toEqual(['9999']);
  });

  it('extracts numbers from text', () => {
    expect(extractNumericTokens('₹1,00,000 plus 18% = ₹1,18,000')).toEqual(['100000', '18', '118000']);
  });
});
