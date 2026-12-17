import { describe, expect, it } from 'vitest';
import {
  runReconciliation,
  type ConfirmedContract,
  type ConfirmedInvoice,
  type ConfirmedRenewalNotice,
} from '../src/reconcile.js';
import { summarizeImpact } from '../src/rules/impact.js';
import type { FindingRecord } from '../src/reconcile.js';

const ev = (doc: string, quote: string, page = 1) => ({
  evidence_id: `ev_${doc}_${page}_${quote.length}`,
  document_id: doc,
  page,
  quote,
});

function abcContract(): ConfirmedContract {
  return {
    contract_id: 'ct_abc',
    vendor_id: 'v_abc',
    document_id: 'doc_ct_abc',
    contract_reference: 'CT-ABC-001',
    effective_date: '2026-04-01',
    term_months: 12,
    expiration_date: '2027-03-31',
    currency: 'INR',
    charge_components: [
      {
        component_id: 'comp_abc_hosting',
        name: 'Cloud hosting and managed services',
        type: 'recurring',
        amount_minor: 10_000_00,
        currency: 'INR',
        frequency: 'monthly',
        tax_treatment: 'exclusive',
        evidence: [ev('doc_ct_abc', 'Cloud hosting and managed services — Rs. 10,000 per month exclusive of GST')],
      },
    ],
    auto_renewal: false,
    critical_fields_confirmed: true,
    evidence: [ev('doc_ct_abc', 'Cloud hosting and managed services — Rs. 10,000 per month exclusive of GST')],
  };
}

function abcInvoice(n: number, month: string, start: string, end: string): ConfirmedInvoice {
  const doc = `doc_inv_abc_${n}`;
  const invoiceNo = `INV-ABC-${2600 + n}`;
  return {
    invoice_id: `inv_abc_${n}`,
    vendor_id: 'v_abc',
    document_id: doc,
    invoice_number: invoiceNo,
    invoice_date: end,
    period_start: start,
    period_end: end,
    currency: 'INR',
    subtotal_minor: 14_000_00,
    tax_minor: 2_520_00,
    total_minor: 16_520_00,
    contract_id: 'ct_abc',
    payment_status: 'paid',
    sha256: `sha_abc_${n}`,
    critical_fields_confirmed: true,
    lines: [
      {
        line_id: `line_abc_${n}`,
        description: `Cloud hosting and managed services — ${month} 2026`,
        amount_minor: 14_000_00,
        tax_minor: 2_520_00,
        evidence: [ev(doc, `Cloud hosting and managed services | ${month} 2026 | 14,000.00`)],
      },
    ],
    evidence: [ev(doc, `Invoice Number: ${invoiceNo}`)],
  };
}

describe('reconciliation engine — S1 worked example', () => {
  const input = {
    contracts: [abcContract()],
    invoices: [
      abcInvoice(4, 'April', '2026-04-01', '2026-04-30'),
      abcInvoice(5, 'May', '2026-05-01', '2026-05-31'),
      abcInvoice(6, 'June', '2026-06-01', '2026-06-30'),
    ],
    settings: { as_of: '2026-12-17' },
    organization_id: 'org_acme',
  };

  it('produces 3 billing findings of ₹4,000 each; ₹12,000 Recoverable; ₹48,000 run-rate', () => {
    const { findings } = runReconciliation(input);
    const billing = findings.filter((f) => f.type === 'Billing discrepancy');
    expect(billing).toHaveLength(3);
    for (const f of billing) {
      expect(f.amount_minor).toBe(4_000_00);
      expect(f.risk_level).toBe('High');
      expect(f.verification_status).toBe('Verified difference');
      expect(f.impact_bucket).toBe('Recoverable');
      expect(f.run_rate_annual_minor).toBe(48_000_00);
      expect(f.calculation.inputs.expected_for_invoice_period_minor).toBe(10_000_00);
      expect(f.rule_version).toBe('2.0.0');
      expect(f.evidence_quotes.length).toBeGreaterThan(0);
    }
    const summary = summarizeImpact(findings);
    expect(summary.recoverable_minor).toBe(12_000_00);
    expect(summary.potential_savings_minor).toBe(12_000_00);
    expect(summary.run_rate_annual_minor).toBe(48_000_00);
    expect(summary.buckets['Run-rate']).toBe(48_000_00);
  });

  it('is idempotent: identical inputs → identical findings', () => {
    const first = runReconciliation(input);
    const second = runReconciliation(JSON.parse(JSON.stringify(input)));
    expect(second.findings).toEqual(first.findings);
    expect(second.findings.map((f) => f.finding_id)).toEqual(first.findings.map((f) => f.finding_id));
  });

  it('caps findings at Potential when critical fields are not confirmed', () => {
    const contract = { ...abcContract(), critical_fields_confirmed: false };
    const { findings } = runReconciliation({ ...input, contracts: [contract] });
    const billing = findings.filter((f) => f.type === 'Billing discrepancy');
    expect(billing).toHaveLength(3);
    expect(billing.every((f) => f.verification_status === 'Potential')).toBe(true);
    // Run-rate is only summed for verified recurring discrepancies
    expect(summarizeImpact(findings).run_rate_annual_minor).toBe(0);
    expect(summarizeImpact(findings).recoverable_minor).toBe(12_000_00);
  });
});

describe('reconciliation engine — clean controls', () => {
  it('GST-inclusive invoice yields no finding', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_gl',
      vendor_id: 'v_gl',
      document_id: 'doc_ct_gl',
      contract_reference: 'CT-GL-3001',
      effective_date: '2026-04-01',
      term_months: 12,
      expiration_date: '2027-03-31',
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_gl',
          name: 'Office supplies and stationery',
          type: 'recurring',
          amount_minor: 2_360_00,
          currency: 'INR',
          frequency: 'monthly',
          tax_treatment: 'inclusive',
        },
      ],
      auto_renewal: false,
      critical_fields_confirmed: true,
    };
    const invoice: ConfirmedInvoice = {
      invoice_id: 'inv_gl_1',
      vendor_id: 'v_gl',
      document_id: 'doc_inv_gl_1',
      invoice_number: 'INV-GL-4001',
      invoice_date: '2026-04-30',
      period_start: '2026-04-01',
      period_end: '2026-04-30',
      currency: 'INR',
      subtotal_minor: 2_360_00,
      tax_minor: 0,
      total_minor: 2_360_00,
      tax_treatment: 'inclusive',
      contract_id: 'ct_gl',
      payment_status: 'paid',
      critical_fields_confirmed: true,
      lines: [
        {
          line_id: 'line_gl_1',
          description: 'Office supplies and stationery — April 2026 (inclusive of GST)',
          amount_minor: 2_360_00,
          tax_minor: 0,
        },
      ],
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [invoice],
      settings: { as_of: '2026-12-17' },
    });
    expect(findings).toHaveLength(0);
  });

  it('annual contract billed monthly at ₹4,166.67 yields no finding', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_mh',
      vendor_id: 'v_mh',
      document_id: 'doc_ct_mh',
      contract_reference: 'CT-MH-1',
      effective_date: '2026-04-01',
      term_months: 24,
      expiration_date: '2028-03-31',
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_mh',
          name: 'Platform subscription',
          type: 'recurring',
          amount_minor: 50_000_00,
          currency: 'INR',
          frequency: 'annual',
          tax_treatment: 'exclusive',
        },
      ],
      auto_renewal: false,
      critical_fields_confirmed: true,
    };
    const invoice: ConfirmedInvoice = {
      invoice_id: 'inv_mh_1',
      vendor_id: 'v_mh',
      document_id: 'doc_inv_mh_1',
      invoice_number: 'INV-MH-1',
      invoice_date: '2026-04-30',
      period_start: '2026-04-01',
      period_end: '2026-04-30',
      currency: 'INR',
      subtotal_minor: 4_166_67,
      tax_minor: 75_000,
      total_minor: 4_916_67,
      contract_id: 'ct_mh',
      payment_status: 'paid',
      critical_fields_confirmed: true,
      lines: [
        {
          line_id: 'line_mh_1',
          description: 'Platform subscription — monthly instalment April 2026',
          amount_minor: 4_166_67,
          tax_minor: 75_000,
          frequency: 'monthly',
        },
      ],
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [invoice],
      settings: { as_of: '2026-12-17' },
    });
    expect(findings).toHaveLength(0);
  });
});

describe('reconciliation engine — usage-based, duplicates, deadlines, escalation, ambiguity', () => {
  it('routes usage-based invoice lines to Not comparable and excludes from savings', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_mh',
      vendor_id: 'v_mh',
      document_id: 'doc_ct_mh',
      contract_reference: 'CT-MH-2',
      effective_date: '2026-02-01',
      term_months: 12,
      expiration_date: '2027-01-31',
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_mh_platform',
          name: 'Platform subscription',
          type: 'recurring',
          amount_minor: 50_000_00,
          currency: 'INR',
          frequency: 'annual',
          tax_treatment: 'exclusive',
        },
        {
          component_id: 'comp_mh_overage',
          name: 'Event overage',
          type: 'usage-based',
          amount_minor: null,
          currency: 'INR',
          frequency: 'usage-based',
          tax_treatment: 'exclusive',
        },
      ],
      auto_renewal: false,
      critical_fields_confirmed: true,
    };
    const invoice: ConfirmedInvoice = {
      invoice_id: 'inv_mh_usage',
      vendor_id: 'v_mh',
      document_id: 'doc_inv_mh_usage',
      invoice_number: 'INV-MH-2001',
      invoice_date: '2026-11-30',
      period_start: '2026-11-01',
      period_end: '2026-11-30',
      currency: 'INR',
      subtotal_minor: 50_000_00,
      tax_minor: 9_000_00,
      total_minor: 59_000_00,
      contract_id: 'ct_mh',
      payment_status: 'unpaid',
      critical_fields_confirmed: true,
      lines: [
        {
          line_id: 'line_overage',
          description: 'Event overage (2,500 events × ₹20) — November 2026',
          amount_minor: 50_000_00,
          tax_minor: 9_000_00,
        },
      ],
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [invoice],
      settings: { as_of: '2026-12-17' },
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.type).toBe('Not comparable item');
    expect(findings[0]!.verification_status).toBe('Not comparable');
    expect(findings[0]!.risk_level).toBe('Needs review');
    expect(findings[0]!.amount_minor).toBeNull();
    expect(summarizeImpact(findings).potential_savings_minor).toBe(0);
  });

  it('flags a strong duplicate pair (different files, same number/period/total) as High Recoverable when paid', () => {
    const base = abcInvoice(9, 'July', '2026-07-01', '2026-07-31');
    // Keep the contract price clean for this test by making lines match: use OfficePro-style numbers.
    const inv1: ConfirmedInvoice = { ...base, invoice_id: 'inv_dup_a', document_id: 'doc_dup_a', sha256: 'hash_a', invoice_date: '2026-07-05' };
    const inv2: ConfirmedInvoice = { ...base, invoice_id: 'inv_dup_b', document_id: 'doc_dup_b', sha256: 'hash_b', invoice_date: '2026-07-06' };
    const { findings } = runReconciliation({
      contracts: [abcContract()],
      invoices: [inv1, inv2],
      settings: { as_of: '2026-12-17' },
    });
    const dups = findings.filter((f) => f.type === 'Potential duplicate invoice');
    expect(dups).toHaveLength(1);
    expect(dups[0]!.risk_level).toBe('High');
    expect(dups[0]!.verification_status).toBe('Potential');
    expect(dups[0]!.amount_minor).toBe(16_520_00);
    expect(dups[0]!.impact_bucket).toBe('Recoverable');
    expect(dups[0]!.related_invoice_ids).toEqual(['inv_dup_a', 'inv_dup_b']);
  });

  it('same SHA-256 is deduped (no duplicate finding)', () => {
    const base = abcInvoice(9, 'July', '2026-07-01', '2026-07-31');
    const inv1: ConfirmedInvoice = { ...base, invoice_id: 'inv_dup_a', document_id: 'doc_dup_a', sha256: 'same_hash' };
    const inv2: ConfirmedInvoice = { ...base, invoice_id: 'inv_dup_b', document_id: 'doc_dup_b', sha256: 'same_hash' };
    const { findings, meta } = runReconciliation({
      contracts: [abcContract()],
      invoices: [inv1, inv2],
      settings: { as_of: '2026-12-17' },
    });
    expect(findings.filter((f) => f.type === 'Potential duplicate invoice')).toHaveLength(0);
    expect(meta.reupload_document_ids.length).toBeGreaterThan(0);
  });

  it('S2 auto-renewal: deadline 1 Jan 2027, reminder 18 Dec 2026, ₹50,000 commitment', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_mh_renew',
      vendor_id: 'v_mh',
      document_id: 'doc_ct_mh_renew',
      contract_reference: 'CT-MKT-002',
      effective_date: '2026-02-01',
      term_months: 12,
      expiration_date: '2027-01-31',
      expiration_derived: true,
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_mh_sub',
          name: 'Platform subscription',
          type: 'recurring',
          amount_minor: 50_000_00,
          currency: 'INR',
          frequency: 'annual',
          tax_treatment: 'exclusive',
        },
      ],
      auto_renewal: true,
      renewal_term_months: 12,
      notice_period: { value: 30, unit: 'days', day_type: 'calendar', reference_point: 'expiry' },
      notice_method: 'written notice',
      critical_fields_confirmed: true,
      decision: 'undecided',
      evidence: [ev('doc_ct_mh_renew', 'This Agreement shall automatically renew for a further term of 12 months unless written notice is given at least 30 days prior to expiry.')],
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [],
      settings: { as_of: '2026-12-17' },
    });
    const dl = findings.filter((f) => f.type === 'Renewal / notice deadline');
    expect(dl).toHaveLength(1);
    expect(dl[0]!.notice_deadline).toBe('2027-01-01');
    expect(dl[0]!.reminder_date).toBe('2026-12-18');
    expect(dl[0]!.days_remaining).toBe(15);
    expect(dl[0]!.risk_level).toBe('Medium');
    expect(dl[0]!.verification_status).toBe('Verified difference');
    expect(dl[0]!.commitment_value_minor).toBe(50_000_00);
    expect(dl[0]!.notice_method).toBe('written notice');
    // Commitment is not part of Potential savings unless the user marks Cancel/Renegotiate.
    expect(summarizeImpact(findings, [{ contract_id: 'ct_mh_renew', decision: 'undecided', renewal_value_minor: 50_000_00 }]).potential_savings_minor).toBe(0);
    expect(summarizeImpact(findings, [{ contract_id: 'ct_mh_renew', decision: 'cancel', renewal_value_minor: 50_000_00 }]).potential_savings_minor).toBe(50_000_00);
  });

  it('S3 escalation variance: notice ₹1,20,000 vs expected ₹1,12,000 → ₹8,000 Avoidable', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_mnt',
      vendor_id: 'v_mnt',
      document_id: 'doc_ct_mnt',
      contract_reference: 'CT-MNT-003',
      effective_date: '2026-04-01',
      term_months: 12,
      expiration_date: '2027-03-31',
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_mnt',
          name: 'Annual maintenance retainer',
          type: 'recurring',
          amount_minor: 1_00_000_00,
          currency: 'INR',
          frequency: 'annual',
          tax_treatment: 'exclusive',
        },
      ],
      auto_renewal: false,
      escalation: { type: 'fixed_percent', rate_percent: '12', frequency: 'annual', compounding: true },
      critical_fields_confirmed: true,
      evidence: [ev('doc_ct_mnt', 'The annual fee shall increase by 12% each year on a compounding basis.')],
    };
    const notice: ConfirmedRenewalNotice = {
      notice_id: 'rn_mnt_1',
      document_id: 'doc_rn_mnt',
      vendor_id: 'v_mnt',
      contract_id: 'ct_mnt',
      referenced_contract: 'CT-MNT-003',
      renewal_date: '2027-04-01',
      new_term_months: 12,
      new_price_minor: 1_20_000_00,
      currency: 'INR',
      notice_date: '2026-12-01',
      response_deadline: '2027-01-30',
      evidence: [ev('doc_rn_mnt', 'Revised annual fee for the renewal term: Rs. 1,20,000')],
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [],
      renewal_notices: [notice],
      settings: { as_of: '2026-12-17' },
    });
    const esc = findings.filter((f) => f.type === 'Escalation variance');
    expect(esc).toHaveLength(1);
    expect(esc[0]!.amount_minor).toBe(8_000_00);
    expect(esc[0]!.verification_status).toBe('Potential');
    expect(esc[0]!.risk_level).toBe('Medium');
    expect(esc[0]!.impact_bucket).toBe('Avoidable');
    expect(esc[0]!.calculation.inputs.expected_price_minor).toBe(1_12_000_00);
    expect(esc[0]!.calculation.inputs.stated_new_price_minor).toBe(1_20_000_00);
    // Clause alone is an Informational insight, not a finding.
    const insight = findings.filter((f) => f.type === 'Escalation clause (forecast)');
    expect(insight).toHaveLength(1);
    expect(insight[0]!.verification_status).toBe('Informational');
    expect(insight[0]!.amount_minor).toBeNull();
  });

  it('ambiguous notice clause → Missing or conflicting terms (Needs review), no deadline', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_amb',
      vendor_id: 'v_sec',
      document_id: 'doc_ct_amb',
      contract_reference: 'CT-AMB-006',
      effective_date: '2026-10-01',
      term_months: 12,
      expiration_date: '2027-09-30',
      currency: 'INR',
      charge_components: [],
      auto_renewal: true,
      notice_period: { value: 30, unit: 'days', day_type: 'calendar', reference_point: 'expiry', ambiguous: true },
      critical_fields_confirmed: true,
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [],
      settings: { as_of: '2026-12-17' },
    });
    expect(findings.filter((f) => f.type === 'Renewal / notice deadline')).toHaveLength(0);
    const dq = findings.filter((f) => f.type === 'Missing or conflicting terms');
    expect(dq).toHaveLength(1);
    expect(dq[0]!.verification_status).toBe('Needs review');
    expect(dq[0]!.risk_level).toBe('Low');
  });

  it('exit-constraint insight is Informational with quoted fee terms', () => {
    const contract: ConfirmedContract = {
      contract_id: 'ct_sec',
      vendor_id: 'v_sec',
      document_id: 'doc_ct_sec',
      contract_reference: 'CT-SEC-005',
      effective_date: '2026-01-01',
      term_months: 36,
      expiration_date: '2028-12-31',
      currency: 'INR',
      charge_components: [
        {
          component_id: 'comp_sec',
          name: 'Dedicated internet leased line',
          type: 'recurring',
          amount_minor: 25_000_00,
          currency: 'INR',
          frequency: 'monthly',
          tax_treatment: 'exclusive',
        },
      ],
      auto_renewal: false,
      notice_period: { value: 60, unit: 'days', day_type: 'calendar', reference_point: 'expiry' },
      notice_method: 'written notice',
      termination: {
        termination_for_convenience: true,
        lock_in_months: 12,
        early_termination_fee_text: '50% of the remaining contract value plus outstanding dues',
      },
      critical_fields_confirmed: true,
    };
    const { findings } = runReconciliation({
      contracts: [contract],
      invoices: [],
      settings: { as_of: '2026-12-17' },
    });
    const exit = findings.filter((f) => f.type === 'Exit constraint');
    expect(exit).toHaveLength(1);
    expect(exit[0]!.verification_status).toBe('Informational');
    expect(exit[0]!.risk_level).toBe('Informational');
    expect(exit[0]!.exit_readiness?.lock_in_end_date).toBe('2026-12-31');
    expect(exit[0]!.description).toContain('50% of the remaining contract value');
    expect(summarizeImpact(findings).potential_savings_minor).toBe(0);
  });
});

// Type-level sanity: FindingRecord exports expected fields
const _typecheck: FindingRecord | null = null;
void _typecheck;
