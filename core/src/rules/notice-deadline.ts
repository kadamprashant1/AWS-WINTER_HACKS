/**
 * Renewal and notice-deadline engine (§8.4, FR-07).
 *
 * notice deadline = reference date − notice period
 * Status is always evaluated against an injected as-of date.
 */

import {
  addDays,
  addMonths,
  diffDays,
  isValidIsoDate,
  subtractBusinessDays,
  subtractMonths,
  type IsoDate,
} from '../dates.js';
import {
  classifyNoticeRisk,
  DEFAULT_RISK_THRESHOLDS,
  type RiskThresholds,
} from './risk.js';

export interface NoticeTermsInput {
  expiration_date?: IsoDate | null;
  effective_date?: IsoDate | null;
  term_months?: number | null;
  /** True when expiration date is computed from effective date + term. */
  expiration_derived?: boolean;
  auto_renewal?: boolean | null;
  renewal_term_months?: number | null;
  /** Explicit renewal date when the clause names one; defaults to expiry. */
  renewal_date?: IsoDate | null;
  notice_period_value?: number | null;
  notice_period_unit?: 'days' | 'months' | null;
  notice_period_day_type?: 'calendar' | 'business' | null;
  notice_period_reference_point?: 'expiry' | 'renewal_date' | null;
  notice_method?: string | null;
  /** Clause wording is ambiguous ("reasonable notice", "prior to renewal"). */
  notice_ambiguous?: boolean;
}

export interface NoticeSettings extends RiskThresholds {
  reminder_offset_days: number;
}

export const DEFAULT_NOTICE_SETTINGS: NoticeSettings = {
  ...DEFAULT_RISK_THRESHOLDS,
  reminder_offset_days: 14,
};

export type NoticeStatus =
  | 'Active'
  | 'Notice window open'
  | 'Deadline passed'
  | 'Expired'
  | 'Unknown';

export interface NoticeDeadlineResult {
  status: NoticeStatus;
  expiration_date: IsoDate | null;
  expiration_derived: boolean;
  reference_date: IsoDate | null;
  reference_point: 'expiry' | 'renewal_date';
  contractual_deadline: IsoDate | null;
  /** Internal reminder date (contractual deadline − reminder offset). */
  reminder_date: IsoDate | null;
  days_remaining: number | null;
  notice_method: string | null;
  auto_renewal: boolean | null;
  verify_required: boolean;
  risk_level: 'High' | 'Medium' | 'Low' | null;
  assumptions: string[];
}

export function deriveExpirationDate(
  effectiveDate: IsoDate | null | undefined,
  termMonths: number | null | undefined,
): IsoDate | null {
  if (!effectiveDate || !isValidIsoDate(effectiveDate)) return null;
  if (!termMonths || termMonths <= 0) return null;
  // "12 months from effective date" starting 2026-04-01 ends 2027-03-31.
  return addDays(addMonths(effectiveDate, termMonths), -1);
}

export function computeNoticeDeadline(
  terms: NoticeTermsInput,
  asOf: IsoDate,
  settings: Partial<NoticeSettings> = {},
): NoticeDeadlineResult {
  const s: NoticeSettings = { ...DEFAULT_NOTICE_SETTINGS, ...settings };
  const assumptions: string[] = [];
  const referencePoint = terms.notice_period_reference_point ?? 'expiry';

  // Expiration: explicit, or derived from effective date + term length.
  let expiration: IsoDate | null = null;
  let expirationDerived = false;
  if (terms.expiration_date && isValidIsoDate(terms.expiration_date)) {
    expiration = terms.expiration_date;
    expirationDerived = terms.expiration_derived === true;
    if (expirationDerived) {
      assumptions.push('Expiration date was derived from the term length; confirm it.');
    }
  } else if (terms.effective_date && terms.term_months) {
    expiration = deriveExpirationDate(terms.effective_date, terms.term_months);
    expirationDerived = true;
    if (expiration) {
      assumptions.push(
        `Expiration date derived from effective date ${terms.effective_date} + ${terms.term_months} months = ${expiration}.`,
      );
    }
  }

  const base: NoticeDeadlineResult = {
    status: 'Unknown',
    expiration_date: expiration,
    expiration_derived: expirationDerived,
    reference_date: null,
    reference_point: referencePoint,
    contractual_deadline: null,
    reminder_date: null,
    days_remaining: null,
    notice_method: terms.notice_method ?? null,
    auto_renewal: terms.auto_renewal ?? null,
    verify_required: false,
    risk_level: null,
    assumptions,
  };

  // Ambiguous or missing clause → Unknown, verify manually; no definitive date.
  if (terms.notice_ambiguous === true) {
    return {
      ...base,
      status: 'Unknown',
      verify_required: true,
      assumptions: [
        ...assumptions,
        'Notice wording is ambiguous — verify the required notice period manually before relying on any date.',
      ],
    };
  }
  if (
    terms.notice_period_value == null ||
    terms.notice_period_value <= 0 ||
    !terms.notice_period_unit
  ) {
    return {
      ...base,
      status: 'Unknown',
      verify_required: true,
      assumptions: [...assumptions, 'Notice period is missing — verify manually.'],
    };
  }
  if (!expiration) {
    return {
      ...base,
      status: 'Unknown',
      verify_required: true,
      assumptions: [...assumptions, 'Expiration/renewal date is missing — verify manually.'],
    };
  }

  // Reference date: expiry, or the stated renewal date (defaults to expiry).
  let referenceDate: IsoDate = expiration;
  if (referencePoint === 'renewal_date') {
    if (terms.renewal_date && isValidIsoDate(terms.renewal_date)) {
      referenceDate = terms.renewal_date;
    } else {
      assumptions.push('Reference point is the renewal date; using expiration date (no separate renewal date stated).');
    }
  }

  // Deadline = reference date − notice period.
  const unit = terms.notice_period_unit;
  const dayType = terms.notice_period_day_type ?? 'calendar';
  let deadline: IsoDate;
  if (unit === 'months') {
    deadline = subtractMonths(referenceDate, terms.notice_period_value);
    assumptions.push(`Notice period of ${terms.notice_period_value} months subtracted from ${referenceDate}.`);
  } else if (dayType === 'business') {
    deadline = subtractBusinessDays(referenceDate, terms.notice_period_value);
    assumptions.push(
      `Notice period of ${terms.notice_period_value} business days (Mon–Fri, no holiday calendar) subtracted from ${referenceDate}.`,
    );
  } else {
    deadline = addDays(referenceDate, -terms.notice_period_value);
    assumptions.push(`Notice period of ${terms.notice_period_value} calendar days subtracted from ${referenceDate}.`);
  }

  const reminderDate = addDays(deadline, -s.reminder_offset_days);
  assumptions.push(
    `Internal reminder is ${s.reminder_offset_days} days before the contractual deadline (not the contractual date itself).`,
  );

  const daysRemaining = diffDays(asOf, deadline);
  let status: NoticeStatus;
  if (asOf > expiration) {
    status = 'Expired';
  } else if (asOf > deadline) {
    status = 'Deadline passed';
  } else if (daysRemaining <= s.notice_low_days) {
    status = 'Notice window open';
  } else {
    status = 'Active';
  }

  const riskLevel =
    status === 'Expired'
      ? null
      : classifyNoticeRisk({
          daysRemaining,
          status,
          autoRenewal: terms.auto_renewal ?? null,
          thresholds: s,
        });

  return {
    ...base,
    status,
    reference_date: referenceDate,
    contractual_deadline: deadline,
    reminder_date: reminderDate,
    days_remaining: daysRemaining,
    risk_level: riskLevel,
    assumptions,
  };
}
