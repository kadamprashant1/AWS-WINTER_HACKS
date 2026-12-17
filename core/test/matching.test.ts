import { describe, expect, it } from 'vitest';
import {
  normalizeVendorName,
  resolveVendor,
  type VendorRef,
} from '../src/vendors.js';
import { matchInvoiceToContract, type MatchContract } from '../src/rules/matching.js';

const vendors: VendorRef[] = [
  { vendor_id: 'v_abc', display_name: 'ABC Cloud Services Pvt Ltd', aliases: ['ABC Cloud'] },
  { vendor_id: 'v_office', display_name: 'OfficePro Solutions Private Limited', aliases: [] },
  { vendor_id: 'v_hub', display_name: 'MarketingHub Technologies LLP', aliases: [] },
  { vendor_id: 'v_secure', display_name: 'SecureNet Internet Services Pvt Ltd', aliases: [] },
  { vendor_id: 'v_maint', display_name: 'MaintenancePlus Facility Services Pvt Ltd', aliases: [] },
];

describe('vendor normalizer & resolver (FR-05)', () => {
  it('strips legal suffixes and punctuation', () => {
    expect(normalizeVendorName('OfficePro Solutions Private Limited')).toBe('officepro solutions');
    expect(normalizeVendorName('MarketingHub Technologies LLP')).toBe('marketinghub technologies');
    expect(normalizeVendorName('ABC Cloud Services Pvt. Ltd.')).toBe('abc cloud services');
    expect(normalizeVendorName('Acme & Co., Inc.')).toBe('acme and');
  });

  it('resolves via normalizer and stored aliases', () => {
    expect(resolveVendor('abc cloud services pvt ltd', vendors)).toMatchObject({
      status: 'matched',
      vendor_id: 'v_abc',
    });
    expect(resolveVendor('ABC Cloud', vendors)).toMatchObject({ status: 'matched', vendor_id: 'v_abc' });
    expect(resolveVendor('OfficePro Solutions Pvt Ltd', vendors)).toMatchObject({
      status: 'matched',
      vendor_id: 'v_office',
    });
  });

  it('returns unmatched / ambiguous rather than guessing', () => {
    expect(resolveVendor('Unknown Vendor', vendors).status).toBe('unmatched');
    const withDup: VendorRef[] = [...vendors, { vendor_id: 'v_abc2', display_name: 'ABC Cloud Services' }];
    const result = resolveVendor('ABC Cloud Services Pvt Ltd', withDup);
    expect(result.status).toBe('ambiguous');
  });
});

describe('invoice → contract matching (FR-05)', () => {
  const contracts: MatchContract[] = [
    {
      contract_id: 'ct_abc',
      vendor_id: 'v_abc',
      currency: 'INR',
      effective_date: '2026-04-01',
      expiration_date: '2027-03-31',
      contract_reference: 'CT-ABC-001',
    },
    {
      contract_id: 'ct_abc_old',
      vendor_id: 'v_abc',
      currency: 'INR',
      effective_date: '2025-04-01',
      expiration_date: '2026-03-31',
      contract_reference: 'CT-ABC-000',
    },
  ];

  it('auto-links on contract reference match even with multiple vendor contracts', () => {
    const r = matchInvoiceToContract(
      {
        vendor_id: 'v_abc',
        currency: 'INR',
        period_start: '2026-04-01',
        period_end: '2026-04-30',
        contract_reference: 'CT-ABC-001',
      },
      contracts,
      '2026-12-17',
    );
    expect(r.status).toBe('auto_linked');
    if (r.status !== 'auto_linked') throw new Error('expected auto link');
    expect(r.contract_id).toBe('ct_abc');
  });

  it('auto-links with no reference only when exactly one active compatible contract exists', () => {
    const r = matchInvoiceToContract(
      { vendor_id: 'v_abc', currency: 'INR', period_start: '2026-05-01', period_end: '2026-05-31' },
      contracts,
      '2026-12-17',
    );
    expect(r.status).toBe('auto_linked');
    if (r.status !== 'auto_linked') throw new Error('expected auto link');
    expect(r.contract_id).toBe('ct_abc');
  });

  it('asks the user when multiple contracts are compatible', () => {
    const twoActive: MatchContract[] = [
      contracts[0]!,
      { ...contracts[0]!, contract_id: 'ct_abc_2', contract_reference: 'CT-ABC-002' },
    ];
    const r = matchInvoiceToContract(
      { vendor_id: 'v_abc', currency: 'INR', period_start: '2026-05-01', period_end: '2026-05-31' },
      twoActive,
      '2026-12-17',
    );
    expect(r.status).toBe('needs_confirmation');
    expect(r.candidates).toHaveLength(2);
  });

  it('refuses to auto-link on currency mismatch or out-of-term period', () => {
    const usd = matchInvoiceToContract(
      {
        vendor_id: 'v_abc',
        currency: 'USD',
        period_start: '2026-04-01',
        period_end: '2026-04-30',
        contract_reference: 'CT-ABC-001',
      },
      contracts,
      '2026-12-17',
    );
    expect(usd.status).toBe('no_match');
    expect(usd.reason).toMatch(/Currency/i);

    const outside = matchInvoiceToContract(
      {
        vendor_id: 'v_abc',
        currency: 'INR',
        period_start: '2027-04-01',
        period_end: '2027-04-30',
        contract_reference: 'CT-ABC-001',
      },
      contracts,
      '2026-12-17',
    );
    expect(outside.status).toBe('no_match');
  });
});
