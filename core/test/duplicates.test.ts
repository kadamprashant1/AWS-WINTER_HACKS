import { describe, expect, it } from 'vitest';
import {
  classifyDuplicatePair,
  detectDuplicatePairs,
  type DuplicateCandidate,
} from '../src/rules/duplicates.js';

const base: DuplicateCandidate = {
  document_id: 'doc_a',
  invoice_id: 'inv_a',
  vendor_id: 'v_officepro',
  invoice_number: 'INV-1001',
  total_minor: 9_440_00,
  currency: 'INR',
  period_start: '2026-04-01',
  period_end: '2026-04-30',
  sha256: 'aaa',
  payment_status: 'paid',
  invoice_date: '2026-04-05',
};

describe('§8.6 duplicate rules', () => {
  it('identical SHA-256 is a re-upload, never a finding', () => {
    const r = classifyDuplicatePair(base, { ...base, document_id: 'doc_b', sha256: 'aaa' });
    expect(r.tier).toBe('reupload');
  });

  it('same vendor + number + total + period on a different file → Strong (High, Potential)', () => {
    const r = classifyDuplicatePair(base, {
      ...base,
      document_id: 'doc_b',
      invoice_id: 'inv_b',
      sha256: 'bbb',
      invoice_date: '2026-04-06',
    });
    expect(r.tier).toBe('strong');
    expect(r.risk_level).toBe('High');
    expect(r.verification_status).toBe('Potential');
  });

  it('same vendor + total + period, different invoice number → Moderate (Medium)', () => {
    const r = classifyDuplicatePair(base, {
      ...base,
      document_id: 'doc_b',
      invoice_id: 'inv_b',
      invoice_number: 'INV-1002',
      sha256: 'bbb',
    });
    expect(r.tier).toBe('moderate');
    expect(r.risk_level).toBe('Medium');
  });

  it('same amount only → no finding (weak)', () => {
    const r = classifyDuplicatePair(base, {
      ...base,
      document_id: 'doc_b',
      invoice_number: 'INV-2001',
      period_start: '2026-05-01',
      period_end: '2026-05-31',
      sha256: 'bbb',
    });
    expect(r.tier).toBe('none');
  });

  it('different vendor or currency → no finding', () => {
    expect(
      classifyDuplicatePair(base, { ...base, document_id: 'doc_b', vendor_id: 'v_other', sha256: 'bbb' })
        .tier,
    ).toBe('none');
    expect(
      classifyDuplicatePair(base, { ...base, document_id: 'doc_b', currency: 'USD', sha256: 'bbb' }).tier,
    ).toBe('none');
  });

  it('credit notes and -R revised invoices are excluded from the Strong tier', () => {
    const revised = classifyDuplicatePair(base, {
      ...base,
      document_id: 'doc_b',
      invoice_number: 'INV-1001-R',
      sha256: 'bbb',
    });
    expect(revised.tier).toBe('excluded');
    const credit = classifyDuplicatePair(
      { ...base, document_id: 'doc_c', invoice_number: 'CN-01', sha256: 'ccc' },
      { ...base, document_id: 'doc_d', invoice_number: 'CN-01', sha256: 'ddd', is_credit_note: true },
    );
    expect(credit.tier).toBe('excluded');
  });

  it('detects exactly one strong pair among a list and sorts deterministically', () => {
    const candidates: DuplicateCandidate[] = [
      base,
      { ...base, document_id: 'doc_b', invoice_id: 'inv_b', sha256: 'bbb' },
      { ...base, document_id: 'doc_c', invoice_id: 'inv_c', invoice_number: 'INV-9999', sha256: 'ccc', period_start: '2026-07-01', period_end: '2026-07-31' },
    ];
    const matches = detectDuplicatePairs(candidates);
    expect(matches).toHaveLength(1);
    expect(matches[0]!.tier).toBe('strong');
  });
});
