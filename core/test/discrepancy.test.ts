import { describe, expect, it } from 'vitest';
import { detectBillingDiscrepancy } from '../src/rules/discrepancy.js';

const abcComponent = {
  component_id: 'comp_abc',
  name: 'Cloud hosting and managed services',
  type: 'recurring' as const,
  amount_minor: 10_000_00,
  currency: 'INR',
  frequency: 'monthly' as const,
  tax_treatment: 'exclusive' as const,
};

const abcInvoice = {
  invoice_id: 'inv_abc',
  invoice_number: 'INV-ABC-2604',
  currency: 'INR',
  subtotal_minor: 14_000_00,
  tax_minor: 2_520_00,
  total_minor: 16_520_00,
  period_start: '2026-04-01',
  period_end: '2026-04-30',
  billing_frequency: 'monthly' as const,
};

describe('§8.3 billing discrepancy — worked example verbatim', () => {
  it('₹10,000/mo excl. GST vs ₹14,000 subtotal → ₹4,000 diff, ₹720 tax, ₹4,720 total, ₹48,000 run-rate', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Cloud hosting and managed services — April 2026', amount_minor: 14_000_00 },
      abcComponent,
      abcInvoice,
      { criticalFieldsConfirmed: true },
    );
    expect(result.outcome).toBe('discrepancy');
    expect(result.verification_status).toBe('Verified difference');
    expect(result.comparison_basis).toBe('pre-tax');
    expect(result.expected_minor).toBe(10_000_00n);
    expect(result.actual_minor).toBe(14_000_00n);
    expect(result.difference_minor).toBe(4_000_00n);
    expect(result.tax_effect_minor).toBe(720_00n);
    expect(result.total_difference_minor).toBe(4_720_00n);
    expect(result.annual_run_rate_minor).toBe(48_000_00n);
  });

  it('across 3 invoices → Recoverable ₹12,000 in total', () => {
    const total = [0, 1, 2]
      .map(() =>
        detectBillingDiscrepancy(
          { description: 'Cloud hosting and managed services', amount_minor: 14_000_00 },
          abcComponent,
          abcInvoice,
          { criticalFieldsConfirmed: true },
        ),
      )
      .reduce((sum, r) => sum + r.difference_minor, 0n);
    expect(total).toBe(12_000_00n);
  });

  it('annual ₹50,000 vs monthly ₹4,166.67 → no finding', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Platform subscription — monthly instalment', amount_minor: 4_166_67, frequency: 'monthly' },
      {
        name: 'Platform subscription',
        type: 'recurring',
        amount_minor: 50_000_00,
        currency: 'INR',
        frequency: 'annual',
        tax_treatment: 'exclusive',
      },
      {
        invoice_number: 'INV-MH-1',
        currency: 'INR',
        subtotal_minor: 4_166_67,
        tax_minor: 75_000,
        total_minor: 4_916_67,
        period_start: '2026-04-01',
        period_end: '2026-04-30',
      },
      { criticalFieldsConfirmed: true },
    );
    expect(result.outcome).toBe('no_finding');
    expect(result.difference_minor).toBe(0n);
    expect(result.expected_minor).toBe(4_166_67n);
  });

  it('tax-inclusive contract compares gross amounts (clean control)', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Office supplies', amount_minor: 2_360_00, tax_minor: 0 },
      {
        name: 'Office supplies',
        type: 'recurring',
        amount_minor: 2_360_00,
        currency: 'INR',
        frequency: 'monthly',
        tax_treatment: 'inclusive',
      },
      {
        currency: 'INR',
        subtotal_minor: 2_360_00,
        tax_minor: 0,
        total_minor: 2_360_00,
        period_start: '2026-04-01',
        period_end: '2026-04-30',
        tax_treatment: 'inclusive',
      },
      { criticalFieldsConfirmed: true },
    );
    expect(result.outcome).toBe('no_finding');
    expect(result.comparison_basis).toBe('inclusive');
  });

  it('caps verification at Potential when critical fields are unconfirmed', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Cloud hosting and managed services', amount_minor: 14_000_00 },
      abcComponent,
      abcInvoice,
      { criticalFieldsConfirmed: false },
    );
    expect(result.outcome).toBe('discrepancy');
    expect(result.verification_status).toBe('Potential');
  });

  it('stays Potential when contract tax treatment is unknown', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Cloud hosting and managed services', amount_minor: 14_000_00 },
      { ...abcComponent, tax_treatment: 'unknown' as const },
      abcInvoice,
      { criticalFieldsConfirmed: true },
    );
    expect(result.outcome).toBe('discrepancy');
    expect(result.verification_status).toBe('Potential');
    expect(result.assumptions.join(' ')).toMatch(/tax treatment is unknown/i);
  });

  it('ignores differences within the ₹1 tolerance, flags anything above', () => {
    const within = detectBillingDiscrepancy(
      { description: 'Cloud hosting', amount_minor: 10_001_00 },
      abcComponent,
      { ...abcInvoice, subtotal_minor: 10_001_00, tax_minor: 1_800_18, total_minor: 11_801_18 },
      { criticalFieldsConfirmed: true },
    );
    expect(within.outcome).toBe('no_finding');
    const above = detectBillingDiscrepancy(
      { description: 'Cloud hosting', amount_minor: 10_001_01 },
      abcComponent,
      { ...abcInvoice, subtotal_minor: 10_001_01, tax_minor: 1_800_18, total_minor: 11_801_19 },
      { criticalFieldsConfirmed: true },
    );
    expect(above.outcome).toBe('discrepancy');
  });

  it('routes usage-based and currency mismatch to Not comparable', () => {
    const usage = detectBillingDiscrepancy(
      { description: 'Event overage', amount_minor: 50_000_00 },
      {
        name: 'Event overage',
        type: 'usage-based',
        amount_minor: null,
        currency: 'INR',
        frequency: 'usage-based',
        tax_treatment: 'exclusive',
      },
      abcInvoice,
    );
    expect(usage.outcome).toBe('not_comparable');
    expect(usage.verification_status).toBe('Not comparable');

    const usd = detectBillingDiscrepancy(
      { description: 'Cloud hosting', amount_minor: 150_00 },
      abcComponent,
      { ...abcInvoice, currency: 'USD', subtotal_minor: 150_00, tax_minor: 0, total_minor: 150_00 },
    );
    expect(usd.outcome).toBe('not_comparable');
    expect(usd.reason).toMatch(/Currency mismatch/i);
  });

  it('flags underbilling as a discrepancy with direction underbilled', () => {
    const result = detectBillingDiscrepancy(
      { description: 'Cloud hosting', amount_minor: 9_000_00 },
      abcComponent,
      { ...abcInvoice, subtotal_minor: 9_000_00, tax_minor: 1_620_00, total_minor: 10_620_00 },
      { criticalFieldsConfirmed: true },
    );
    expect(result.outcome).toBe('discrepancy');
    expect(result.direction).toBe('underbilled');
    expect(result.difference_minor).toBe(-1_000_00n);
  });
});
