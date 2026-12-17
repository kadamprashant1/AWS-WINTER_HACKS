/**
 * Invoice → contract matching (FR-05).
 * Auto-link only when vendor + billing period within term + currency agree AND
 * (contract/PO reference matches OR exactly one active contract exists for the vendor).
 * Otherwise ask the user — never silently assign.
 */

import type { IsoDate } from '../dates.js';

export interface MatchContract {
  contract_id: string;
  vendor_id: string;
  currency: string;
  effective_date?: IsoDate | null;
  expiration_date?: IsoDate | null;
  contract_reference?: string | null;
}

export interface MatchInvoice {
  vendor_id?: string | null;
  currency?: string | null;
  period_start?: IsoDate | null;
  period_end?: IsoDate | null;
  contract_reference?: string | null;
  po_reference?: string | null;
}

export type MatchResult =
  | { status: 'auto_linked'; contract_id: string; reason: string; candidates: string[] }
  | { status: 'needs_confirmation'; reason: string; candidates: string[] }
  | { status: 'no_match'; reason: string; candidates: [] };

function normRef(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function matchInvoiceToContract(
  invoice: MatchInvoice,
  contracts: MatchContract[],
  asOf?: IsoDate,
): MatchResult {
  if (!invoice.vendor_id) {
    return { status: 'no_match', reason: 'Vendor is not resolved yet.', candidates: [] };
  }
  if (!invoice.currency) {
    return { status: 'no_match', reason: 'Invoice currency is missing.', candidates: [] };
  }
  if (!invoice.period_start || !invoice.period_end) {
    return { status: 'no_match', reason: 'Invoice billing period is missing.', candidates: [] };
  }

  const vendorContracts = contracts.filter((c) => c.vendor_id === invoice.vendor_id);
  if (vendorContracts.length === 0) {
    return { status: 'no_match', reason: 'No contract found for this vendor.', candidates: [] };
  }

  const compatible = vendorContracts.filter((c) => {
    if (c.currency.toUpperCase() !== invoice.currency!.toUpperCase()) return false;
    if (c.effective_date && invoice.period_start! < c.effective_date) return false;
    if (c.expiration_date && invoice.period_end! > c.expiration_date) return false;
    return true;
  });

  if (compatible.length === 0) {
    const currencyMismatch = vendorContracts.some(
      (c) => c.currency.toUpperCase() !== invoice.currency!.toUpperCase(),
    );
    return {
      status: 'no_match',
      reason: currencyMismatch
        ? 'Currency does not match any contract for this vendor.'
        : 'Billing period falls outside the contract term.',
      candidates: [],
    };
  }

  const refs = new Set([normRef(invoice.contract_reference), normRef(invoice.po_reference)].filter(Boolean));
  const refMatches = compatible.filter(
    (c) => c.contract_reference && refs.has(normRef(c.contract_reference)),
  );

  if (refMatches.length === 1) {
    return {
      status: 'auto_linked',
      contract_id: refMatches[0]!.contract_id,
      reason: 'Contract/PO reference matches a single contract for this vendor.',
      candidates: refMatches.map((c) => c.contract_id),
    };
  }
  if (refMatches.length > 1) {
    return {
      status: 'needs_confirmation',
      reason: 'Multiple contracts share this reference — choose the right contract.',
      candidates: refMatches.map((c) => c.contract_id),
    };
  }

  // Exactly one active contract for this vendor and compatible on currency/period.
  const active = compatible.filter((c) => !c.expiration_date || !asOf || c.expiration_date >= asOf);
  const pool = active.length > 0 ? active : compatible;
  if (pool.length === 1) {
    return {
      status: 'auto_linked',
      contract_id: pool[0]!.contract_id,
      reason: 'Exactly one compatible contract exists for this vendor.',
      candidates: [pool[0]!.contract_id],
    };
  }
  return {
    status: 'needs_confirmation',
    reason: 'Multiple contracts are compatible — ask the user which one this invoice belongs to.',
    candidates: pool.map((c) => c.contract_id),
  };
}
