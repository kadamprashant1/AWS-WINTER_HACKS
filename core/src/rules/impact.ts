/**
 * Impact buckets and "Potential savings" (§5.3, §8.7).
 *
 * Potential savings = Recoverable + Avoidable
 *                     (+ Commitment at risk ONLY for contracts marked Cancel/Renegotiate)
 * Run-rate is an annualised projection and is never silently added to savings.
 * Not comparable / Informational items are never counted.
 */

import type { ImpactBucket, VerificationStatus } from '../schemas.js';

export interface ImpactFinding {
  finding_id?: string;
  type: string;
  verification_status: VerificationStatus;
  impact_bucket: ImpactBucket | null;
  amount_minor: number | null;
  run_rate_annual_minor?: number | null;
  run_rate_key?: string | null;
  currency?: string;
}

export interface CommitmentContract {
  contract_id: string;
  decision: 'keep' | 'renegotiate' | 'cancel' | 'undecided';
  /** Value of the upcoming renewal term (current contract value if unknown). */
  renewal_value_minor: number | null;
}

export interface ImpactSummary {
  currency: string;
  recoverable_minor: number;
  avoidable_minor: number;
  commitment_at_risk_minor: number;
  /** Recoverable + Avoidable (+ commitments marked Cancel/Renegotiate). */
  potential_savings_minor: number;
  /** Annualised projection of verified recurring discrepancies; separate. */
  run_rate_annual_minor: number;
  /** All upcoming renewal commitments in the next 90 days, regardless of decision. */
  renewal_commitments_90d_minor: number;
  buckets: {
    Recoverable: number;
    Avoidable: number;
    'Run-rate': number;
    'Commitment at risk': number;
  };
  counts: {
    findings_counted: number;
    excluded_not_comparable: number;
    excluded_informational: number;
  };
}

const COUNTABLE_VERIFICATIONS: ReadonlySet<VerificationStatus> = new Set([
  'Verified difference',
  'Potential',
]);

/**
 * Assign the bucket for a finding amount.
 * - billing discrepancy (invoiced) → Recoverable
 * - escalation variance on an invoice → Recoverable; on a renewal notice (not yet billed) → Avoidable
 * - duplicate → Recoverable if marked paid, Avoidable if unpaid, null if unknown
 */
export function assignImpactBucket(input: {
  type: string;
  amount_minor: number | null;
  payment_status?: 'paid' | 'unpaid' | 'unknown' | null;
  source?: 'invoice' | 'renewal_notice' | null;
}): ImpactBucket | null {
  if (input.amount_minor == null || input.amount_minor <= 0) return null;
  switch (input.type) {
    case 'Billing discrepancy':
    case 'Unverified additional charge':
      return 'Recoverable';
    case 'Escalation variance':
      return input.source === 'renewal_notice' ? 'Avoidable' : 'Recoverable';
    case 'Potential duplicate invoice':
      if (input.payment_status === 'paid') return 'Recoverable';
      if (input.payment_status === 'unpaid') return 'Avoidable';
      return null;
    default:
      return null;
  }
}

export function summarizeImpact(
  findings: ImpactFinding[],
  contracts: CommitmentContract[] = [],
  currency = 'INR',
): ImpactSummary {
  let recoverable = 0;
  let avoidable = 0;
  let runRate = 0;
  let findingsCounted = 0;
  let notComparable = 0;
  let informational = 0;
  const seenRunRateKeys = new Set<string>();

  for (const finding of findings) {
    if (finding.verification_status === 'Not comparable') {
      notComparable += 1;
      continue;
    }
    if (finding.verification_status === 'Informational') {
      informational += 1;
      continue;
    }
    if (!COUNTABLE_VERIFICATIONS.has(finding.verification_status)) {
      continue;
    }
    if (finding.impact_bucket === 'Recoverable' && finding.amount_minor != null && finding.amount_minor > 0) {
      recoverable += finding.amount_minor;
      findingsCounted += 1;
    } else if (finding.impact_bucket === 'Avoidable' && finding.amount_minor != null && finding.amount_minor > 0) {
      avoidable += finding.amount_minor;
      findingsCounted += 1;
    }
    // Run-rate is an annualised projection of a *verified* recurring discrepancy.
    // Multiple invoices for the same contract component share one run-rate.
    if (
      finding.verification_status === 'Verified difference' &&
      finding.run_rate_annual_minor != null &&
      finding.run_rate_annual_minor > 0
    ) {
      const key = finding.run_rate_key ?? `finding::${finding.finding_id ?? finding.type}`;
      if (!seenRunRateKeys.has(key)) {
        seenRunRateKeys.add(key);
        runRate += finding.run_rate_annual_minor;
      }
    }
  }

  let commitmentAtRisk = 0;
  let renewalCommitments = 0;
  for (const contract of contracts) {
    if (contract.renewal_value_minor == null || contract.renewal_value_minor <= 0) continue;
    renewalCommitments += contract.renewal_value_minor;
    if (contract.decision === 'cancel' || contract.decision === 'renegotiate') {
      commitmentAtRisk += contract.renewal_value_minor;
    }
  }

  const potentialSavings = recoverable + avoidable + commitmentAtRisk;

  return {
    currency,
    recoverable_minor: recoverable,
    avoidable_minor: avoidable,
    commitment_at_risk_minor: commitmentAtRisk,
    potential_savings_minor: potentialSavings,
    run_rate_annual_minor: runRate,
    renewal_commitments_90d_minor: renewalCommitments,
    buckets: {
      Recoverable: recoverable,
      Avoidable: avoidable,
      'Run-rate': runRate,
      'Commitment at risk': commitmentAtRisk,
    },
    counts: {
      findings_counted: findingsCounted,
      excluded_not_comparable: notComparable,
      excluded_informational: informational,
    },
  };
}
