/**
 * Risk classification defaults (§8.8). Thresholds are configuration, not
 * hard-coded constants — stored per organization and injected here.
 */

import type { RiskLevelSchemaT, VerificationStatus } from '../schemas.js';

export interface RiskThresholds {
  /** Notice deadline within X days (or passed with renewal pending) → High. */
  notice_high_days: number;
  /** Notice deadline in high+1 .. notice_medium_days → Medium. */
  notice_medium_days: number;
  /** Notice deadline in medium+1 .. notice_low_days → Low. */
  notice_low_days: number;
  /** Billing discrepancy ≥ this % of the component → High. */
  billing_high_pct_of_component: number;
  /** Or cumulative discrepancy ≥ this amount (minor units) → High. */
  billing_high_cumulative_minor: number;
  /** Equality tolerance in minor units; default ₹1 = 100 paise. */
  tolerance_minor: number;
}

export const DEFAULT_RISK_THRESHOLDS: RiskThresholds = {
  notice_high_days: 14,
  notice_medium_days: 45,
  notice_low_days: 90,
  billing_high_pct_of_component: 10,
  billing_high_cumulative_minor: 1_000_000, // ₹10,000 in paise
  tolerance_minor: 100, // ₹1
};

export interface BillingRiskInput {
  differenceMinor: bigint;
  componentAmountMinor: bigint;
  cumulativeMinor: bigint;
  thresholds?: RiskThresholds;
}

/** §8.8: ≥ 10% of component OR ≥ ₹10,000 cumulative → High, else Medium. */
export function classifyBillingRisk(input: BillingRiskInput): 'High' | 'Medium' {
  const t = input.thresholds ?? DEFAULT_RISK_THRESHOLDS;
  const diff = input.differenceMinor < 0n ? -input.differenceMinor : input.differenceMinor;
  const pctThreshold = BigInt(t.billing_high_pct_of_component);
  const pctExceeded =
    input.componentAmountMinor > 0n && diff * 100n >= input.componentAmountMinor * pctThreshold;
  const cumulativeExceeded = input.cumulativeMinor >= BigInt(t.billing_high_cumulative_minor);
  return pctExceeded || cumulativeExceeded ? 'High' : 'Medium';
}

export interface NoticeRiskInput {
  daysRemaining: number;
  status: 'Active' | 'Notice window open' | 'Deadline passed' | 'Expired' | 'Unknown';
  autoRenewal: boolean | null;
  thresholds?: RiskThresholds;
}

export function classifyNoticeRisk(input: NoticeRiskInput): 'High' | 'Medium' | 'Low' | null {
  if (input.autoRenewal !== true) return null;
  const t = input.thresholds ?? DEFAULT_RISK_THRESHOLDS;
  if (input.status === 'Deadline passed') return 'High';
  if (input.status === 'Expired' || input.status === 'Unknown') return null;
  const days = input.daysRemaining;
  if (days <= t.notice_high_days) return 'High';
  if (days <= t.notice_medium_days) return 'Medium';
  if (days <= t.notice_low_days) return 'Low';
  return null;
}

export function classifyDuplicateRisk(tier: 'strong' | 'moderate'): 'High' | 'Medium' {
  return tier === 'strong' ? 'High' : 'Medium';
}

/** Verification statuses that may carry a monetary exposure bucket. */
export function isCountableVerification(status: VerificationStatus): boolean {
  return status === 'Verified difference' || status === 'Potential';
}

export type RiskLevel = RiskLevelSchemaT;
