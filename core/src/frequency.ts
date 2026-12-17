import { roundDivide } from './money.js';
import { diffDays, type IsoDate } from './dates.js';

export type Frequency =
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'semi-annual'
  | 'annual'
  | 'one-time'
  | 'usage-based';

export const FREQUENCIES: readonly Frequency[] = [
  'weekly',
  'monthly',
  'quarterly',
  'semi-annual',
  'annual',
  'one-time',
  'usage-based',
];

/** Number of periods per year for fixed recurring frequencies. */
export const PERIODS_PER_YEAR: Partial<Record<Frequency, bigint>> = {
  weekly: 52n,
  monthly: 12n,
  quarterly: 4n,
  'semi-annual': 2n,
  annual: 1n,
};

export function isRecurringFixedFrequency(freq: Frequency | null | undefined): freq is Frequency {
  return freq != null && PERIODS_PER_YEAR[freq] != null;
}

/**
 * Convert an amount from one billing frequency to another.
 * e.g. normalizeToPeriod(50_000_00 paise, 'annual', 'monthly') = 4_166_67 paise.
 * Returns null when either frequency is not a fixed recurring cadence.
 */
export function normalizeToPeriod(
  amountMinor: bigint,
  from: Frequency,
  to: Frequency,
): bigint | null {
  if (from === to) return amountMinor;
  const f = PERIODS_PER_YEAR[from];
  const t = PERIODS_PER_YEAR[to];
  if (f == null || t == null) return null;
  return roundDivide(amountMinor * f, t);
}

/** Annualise a fixed recurring amount. Returns null for one-time/usage-based. */
export function annualize(amountMinor: bigint, frequency: Frequency): bigint | null {
  return normalizeToPeriod(amountMinor, frequency, 'annual');
}

/** Infer the billing cadence from an inclusive billing period. */
export function inferFrequencyFromPeriod(
  periodStart: IsoDate | null | undefined,
  periodEnd: IsoDate | null | undefined,
): Frequency | null {
  if (!periodStart || !periodEnd) return null;
  const days = diffDays(periodStart, periodEnd) + 1;
  if (days <= 0) return null;
  if (days >= 5 && days <= 10) return 'weekly';
  if (days >= 25 && days <= 35) return 'monthly';
  if (days >= 80 && days <= 100) return 'quarterly';
  if (days >= 165 && days <= 195) return 'semi-annual';
  if (days >= 350 && days <= 380) return 'annual';
  return null;
}

export function frequencyLabel(freq: Frequency): string {
  switch (freq) {
    case 'weekly':
      return 'weekly';
    case 'monthly':
      return 'monthly';
    case 'quarterly':
      return 'quarterly';
    case 'semi-annual':
      return 'semi-annual';
    case 'annual':
      return 'annual';
    case 'one-time':
      return 'one-time';
    case 'usage-based':
      return 'usage-based';
  }
}
