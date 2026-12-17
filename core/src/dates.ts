/**
 * Calendar-date helpers. All dates are ISO 8601 "YYYY-MM-DD" strings,
 * computed in UTC so local machine timezones never shift a deadline.
 */

export type IsoDate = string;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseIsoDate(value: IsoDate): Date {
  const m = ISO_DATE_RE.exec(value);
  if (!m) throw new Error(`Invalid ISO date: ${value}`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return dt;
}

export function formatIsoDate(date: Date): IsoDate {
  const y = date.getUTCFullYear().toString().padStart(4, '0');
  const m = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = date.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const dt = parseIsoDate(date);
  return formatIsoDate(new Date(dt.getTime() + days * MS_PER_DAY));
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function diffDays(from: IsoDate, to: IsoDate): number {
  const a = parseIsoDate(from).getTime();
  const b = parseIsoDate(to).getTime();
  return Math.round((b - a) / MS_PER_DAY);
}

export function addMonths(date: IsoDate, months: number): IsoDate {
  const dt = parseIsoDate(date);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth();
  const d = dt.getUTCDate();
  // Last day of the target month
  const lastDay = new Date(Date.UTC(y, m + months + 1, 0)).getUTCDate();
  const target = new Date(Date.UTC(y, m + months, Math.min(d, lastDay)));
  return formatIsoDate(target);
}

export function subtractMonths(date: IsoDate, months: number): IsoDate {
  return addMonths(date, -months);
}

export function isWeekend(date: IsoDate): boolean {
  const day = parseIsoDate(date).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Move `count` business days (Mon–Fri, no holiday calendar in the MVP).
 * Negative counts move backwards. Starting on a weekend moves to the next
 * business day in the direction of travel before counting.
 */
export function addBusinessDays(date: IsoDate, count: number): IsoDate {
  if (!Number.isInteger(count)) throw new Error('Business-day count must be an integer');
  let current = date;
  let remaining = Math.abs(count);
  const step = count >= 0 ? 1 : -1;
  // Normalise the start onto a business day in the direction of travel.
  while (isWeekend(current)) current = addDays(current, step);
  while (remaining > 0) {
    current = addDays(current, step);
    if (!isWeekend(current)) remaining -= 1;
  }
  return current;
}

export function subtractBusinessDays(date: IsoDate, count: number): IsoDate {
  return addBusinessDays(date, -Math.abs(count));
}

export function compareDates(a: IsoDate, b: IsoDate): -1 | 0 | 1 {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function minDate(a: IsoDate, b: IsoDate): IsoDate {
  return a <= b ? a : b;
}

export function maxDate(a: IsoDate, b: IsoDate): IsoDate {
  return a >= b ? a : b;
}

/** Full months between two dates (negative if `to` is earlier). */
export function monthsBetween(from: IsoDate, to: IsoDate): number {
  const a = parseIsoDate(from);
  const b = parseIsoDate(to);
  let months =
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) months -= 1;
  return months;
}

/**
 * Parse common Indian DD/MM/YYYY along with YYYY-MM-DD.
 * Returns `ambiguous: true` when both day and month are <= 12 in DD/MM/YYYY.
 */
export function parseFlexibleDate(
  raw: string,
): { iso: IsoDate; ambiguous: boolean } | { iso: null; ambiguous: true; error: string } {
  const value = raw.trim();
  if (isValidIsoDate(value)) return { iso: value, ambiguous: false };
  const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
  if (!m) return { iso: null, ambiguous: true, error: `Unrecognised date format: ${raw}` };
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (mo > 12 && d <= 12) {
    const swapped = `${m[3]}-${String(d).padStart(2, '0')}-${String(mo).padStart(2, '0')}`;
    return isValidIsoDate(swapped)
      ? { iso: swapped, ambiguous: false }
      : { iso: null, ambiguous: true, error: `Invalid date: ${raw}` };
  }
  const iso = `${y.toString().padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isValidIsoDate(iso)) return { iso: null, ambiguous: true, error: `Invalid date: ${raw}` };
  return { iso, ambiguous: d <= 12 && mo <= 12 };
}
