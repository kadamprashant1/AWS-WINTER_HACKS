/**
 * Duplicate-invoice rules (§8.6, FR-09).
 *
 * Re-upload (identical SHA-256) is never a finding.
 * Strong: same vendor + invoice number + total + billing period, different file → High.
 * Moderate: same vendor + total + period, different invoice number → Medium.
 * Weak (same amount only) → no finding.
 * Credit notes and revised invoices ("-R") are excluded from the Strong tier.
 */

import type { IsoDate } from '../dates.js';
import { toMinor } from '../money.js';

export interface DuplicateCandidate {
  document_id: string;
  invoice_id?: string;
  vendor_id: string;
  invoice_number: string;
  total_minor: number | bigint;
  currency: string;
  period_start: IsoDate;
  period_end: IsoDate;
  sha256?: string | null;
  payment_status?: 'paid' | 'unpaid' | 'unknown';
  invoice_date?: IsoDate | null;
  is_credit_note?: boolean;
}

export type DuplicateTier = 'reupload' | 'strong' | 'moderate' | 'excluded' | 'none';

export interface DuplicatePairResult {
  tier: DuplicateTier;
  reason: string;
  risk_level?: 'High' | 'Medium';
  verification_status?: 'Potential';
}

export function isAdjustmentInvoice(candidate: DuplicateCandidate): boolean {
  if (candidate.is_credit_note) return true;
  const num = candidate.invoice_number.trim();
  if (/-R\d*$/i.test(num)) return true;
  if (/credit\s*note/i.test(num)) return true;
  return false;
}

function samePeriod(a: DuplicateCandidate, b: DuplicateCandidate): boolean {
  return a.period_start === b.period_start && a.period_end === b.period_end;
}

export function classifyDuplicatePair(
  a: DuplicateCandidate,
  b: DuplicateCandidate,
): DuplicatePairResult {
  if (a.document_id === b.document_id) return { tier: 'none', reason: 'Same document' };

  // Identical bytes: dedupe at upload, never a finding.
  if (a.sha256 && b.sha256 && a.sha256.toLowerCase() === b.sha256.toLowerCase()) {
    return { tier: 'reupload', reason: 'Byte-identical re-upload (same SHA-256) — deduplicated, not a finding.' };
  }

  if (a.vendor_id !== b.vendor_id) return { tier: 'none', reason: 'Different vendors' };
  if (a.currency.toUpperCase() !== b.currency.toUpperCase()) {
    return { tier: 'none', reason: 'Different currencies' };
  }
  if (!samePeriod(a, b)) return { tier: 'none', reason: 'Different billing periods' };
  if (toMinor(a.total_minor) !== toMinor(b.total_minor)) {
    return { tier: 'none', reason: 'Different invoice totals' };
  }

  const sameNumber =
    a.invoice_number.trim().toLowerCase() === b.invoice_number.trim().toLowerCase();

  // Credit notes / revised invoices are recognised where labelled and excluded
  // from the Strong tier (the revision supersedes the original).
  if (isAdjustmentInvoice(a) || isAdjustmentInvoice(b)) {
    if (sameNumber || isAdjustmentInvoice(a) !== isAdjustmentInvoice(b)) {
      return {
        tier: 'excluded',
        reason: 'Credit note or revised invoice reference recognised — excluded from duplicate tiers.',
      };
    }
    return { tier: 'none', reason: 'Adjustment document — not compared' };
  }

  if (sameNumber) {
    return {
      tier: 'strong',
      risk_level: 'High',
      verification_status: 'Potential',
      reason:
        'Same vendor, invoice number, total and billing period on a different file — potential duplicate invoice.',
    };
  }

  return {
    tier: 'moderate',
    risk_level: 'Medium',
    verification_status: 'Potential',
    reason:
      'Same vendor, total and billing period with a different invoice number — possible re-billing; verify.',
  };
}

export interface DuplicateMatch {
  a: DuplicateCandidate;
  b: DuplicateCandidate;
  tier: Exclude<DuplicateTier, 'reupload' | 'excluded' | 'none'>;
  risk_level: 'High' | 'Medium';
  verification_status: 'Potential';
  reason: string;
}

export function detectDuplicatePairs(candidates: DuplicateCandidate[]): DuplicateMatch[] {
  const matches: DuplicateMatch[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i]!;
      const b = candidates[j]!;
      const result = classifyDuplicatePair(a, b);
      if (result.tier === 'strong' || result.tier === 'moderate') {
        matches.push({
          a,
          b,
          tier: result.tier,
          risk_level: result.risk_level!,
          verification_status: 'Potential',
          reason: result.reason,
        });
      }
    }
  }
  // Deterministic order
  matches.sort((x, y) => {
    const ka = [x.a.document_id, x.b.document_id].sort().join('|');
    const kb = [y.a.document_id, y.b.document_id].sort().join('|');
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return matches;
}
