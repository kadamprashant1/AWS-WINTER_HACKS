import { describe, expect, it } from 'vitest';
import {
  computeNoticeDeadline,
  deriveExpirationDate,
} from '../src/rules/notice-deadline.js';

describe('§8.4 notice-deadline rule — worked example verbatim', () => {
  it('expiry 31 Jan 2027, 30 days notice → 1 Jan 2027; reminder → 18 Dec 2026', () => {
    const result = computeNoticeDeadline(
      {
        expiration_date: '2027-01-31',
        auto_renewal: true,
        notice_period_value: 30,
        notice_period_unit: 'days',
        notice_period_day_type: 'calendar',
        notice_period_reference_point: 'expiry',
        notice_method: 'written notice',
      },
      '2026-12-01',
    );
    expect(result.contractual_deadline).toBe('2027-01-01');
    expect(result.reminder_date).toBe('2026-12-18');
    expect(result.days_remaining).toBe(31); // as-of 2026-12-01 → 31 days
    expect(result.risk_level).toBe('Medium'); // 31 days → Medium (15–45)
    expect(result.status).toBe('Notice window open');
    expect(result.notice_method).toBe('written notice');
  });

  it('as-of 17 Dec 2026: 15 days remain → Medium per §8.8 (High is ≤ 14 days)', () => {
    const result = computeNoticeDeadline(
      {
        expiration_date: '2027-01-31',
        auto_renewal: true,
        notice_period_value: 30,
        notice_period_unit: 'days',
        notice_period_reference_point: 'expiry',
      },
      '2026-12-17',
    );
    expect(result.contractual_deadline).toBe('2027-01-01');
    expect(result.days_remaining).toBe(15);
    expect(result.risk_level).toBe('Medium');
  });

  it('risk thresholds: 14 days High, 45 Medium, 46 Low, 90 Low, 91 none', () => {
    const terms = {
      expiration_date: '2027-03-31',
      auto_renewal: true,
      notice_period_value: 30,
      notice_period_unit: 'days' as const,
      notice_period_reference_point: 'expiry' as const,
    };
    // deadline = 2027-03-01
    const at = (asOf: string) => computeNoticeDeadline(terms, asOf).risk_level;
    expect(at('2027-02-15')).toBe('High'); // 14 days
    expect(at('2027-02-14')).toBe('Medium'); // 15
    expect(at('2027-01-15')).toBe('Medium'); // 45
    expect(at('2027-01-14')).toBe('Low'); // 46
    expect(at('2026-12-01')).toBe('Low'); // 90
    expect(at('2026-11-30')).toBeNull(); // 91 → Active
    expect(computeNoticeDeadline(terms, '2026-11-30').status).toBe('Active');
  });

  it('deadline passed with renewal pending → High; past expiry → Expired (no risk)', () => {
    const terms = {
      expiration_date: '2027-01-31',
      auto_renewal: true,
      notice_period_value: 30,
      notice_period_unit: 'days' as const,
      notice_period_reference_point: 'expiry' as const,
    };
    const passed = computeNoticeDeadline(terms, '2027-01-10');
    expect(passed.status).toBe('Deadline passed');
    expect(passed.risk_level).toBe('High');
    const expired = computeNoticeDeadline(terms, '2027-02-01');
    expect(expired.status).toBe('Expired');
    expect(expired.risk_level).toBeNull();
  });

  it('derives expiry from "12 months from effective date" and labels it derived', () => {
    expect(deriveExpirationDate('2026-04-01', 12)).toBe('2027-03-31');
    const result = computeNoticeDeadline(
      {
        effective_date: '2026-04-01',
        term_months: 12,
        auto_renewal: true,
        notice_period_value: 30,
        notice_period_unit: 'days',
        notice_period_reference_point: 'expiry',
      },
      '2026-12-17',
    );
    expect(result.expiration_date).toBe('2027-03-31');
    expect(result.expiration_derived).toBe(true);
    expect(result.contractual_deadline).toBe('2027-03-01');
    expect(result.assumptions.join(' ')).toMatch(/derived/i);
  });

  it('supports business-day count', () => {
    const result = computeNoticeDeadline(
      {
        expiration_date: '2027-01-31',
        auto_renewal: true,
        notice_period_value: 30,
        notice_period_unit: 'days',
        notice_period_day_type: 'business',
        notice_period_reference_point: 'expiry',
      },
      '2026-12-01',
    );
    // 2027-01-31 is a Sunday. subtractBusinessDays normalises to Friday 29 Jan,
    // then counts 30 business days backwards.
    expect(result.contractual_deadline).not.toBe('2027-01-01');
    expect(result.assumptions.join(' ')).toMatch(/business days/i);
  });

  it('ambiguous wording → Unknown, verify manually, no definitive deadline', () => {
    const result = computeNoticeDeadline(
      {
        expiration_date: '2027-09-30',
        auto_renewal: true,
        notice_period_value: 30,
        notice_period_unit: 'days',
        notice_ambiguous: true,
      },
      '2026-12-17',
    );
    expect(result.status).toBe('Unknown');
    expect(result.verify_required).toBe(true);
    expect(result.contractual_deadline).toBeNull();
    expect(result.risk_level).toBeNull();
  });

  it('missing notice period → Unknown', () => {
    const result = computeNoticeDeadline(
      { expiration_date: '2027-09-30', auto_renewal: true },
      '2026-12-17',
    );
    expect(result.status).toBe('Unknown');
    expect(result.verify_required).toBe(true);
  });

  it('non-auto-renewal contracts get a deadline but no risk score', () => {
    const result = computeNoticeDeadline(
      {
        expiration_date: '2027-03-31',
        auto_renewal: false,
        notice_period_value: 30,
        notice_period_unit: 'days',
      },
      '2026-12-17',
    );
    expect(result.contractual_deadline).toBe('2027-03-01');
    expect(result.risk_level).toBeNull();
  });
});
