/**
 * Money: integer minor units (paise for INR, cents for USD) + ISO currency.
 * No floating point is ever used for a monetary calculation.
 */

export type CurrencyCode = string;

export interface Money {
  readonly minor: bigint;
  readonly currency: CurrencyCode;
}

export function money(minor: number | bigint | string, currency: CurrencyCode = 'INR'): Money {
  if (typeof minor === 'number' && !Number.isSafeInteger(minor)) {
    throw new Error(`Money minor units must be a safe integer, got ${minor}`);
  }
  return { minor: BigInt(minor), currency: currency.toUpperCase() };
}

export function toMinor(value: number | bigint | string): bigint {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw new Error(`Minor units must be an integer, got ${value}`);
  }
  return typeof value === 'bigint' ? value : BigInt(value);
}

export function toSafeNumber(minor: bigint): number {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error(`Minor units ${minor.toString()} exceed JS safe integer range`);
  }
  return Number(minor);
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor + b.minor, currency: a.currency };
}

export function subMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return { minor: a.minor - b.minor, currency: a.currency };
}

/** Integer division rounded half away from zero. */
export function roundDivide(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('Division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = n / d;
  const r = n % d;
  const rounded = r * 2n >= d ? q + 1n : q;
  return negative ? -rounded : rounded;
}

export function mulRatio(m: Money, numerator: bigint, denominator: bigint): Money {
  return { minor: roundDivide(m.minor * numerator, denominator), currency: m.currency };
}

/** Parses a decimal string/number into an exact fraction (num/den). */
export function parseDecimal(value: string | number): { num: bigint; den: bigint } {
  const raw = typeof value === 'number' ? value.toString() : value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal value: ${raw}`);
  }
  const negative = raw.startsWith('-');
  const [intPart = '0', fracPart = ''] = raw.replace('-', '').split('.');
  const den = 10n ** BigInt(fracPart.length);
  const num = BigInt(intPart + fracPart);
  return { num: negative ? -num : num, den };
}

/** Exact percentage of an amount (e.g. percentOf(₹4,000, 18) = ₹720). */
export function percentOf(m: Money, percent: string | number): Money {
  const { num, den } = parseDecimal(percent);
  return { minor: roundDivide(m.minor * num, den * 100n), currency: m.currency };
}

/** Indian digit grouping for the integer part: 1234567 -> "12,34,567". */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${grouped},${last3}`;
}

function groupWestern(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export interface FormatMoneyOptions {
  /** Show paise/cents even when zero. Default false. */
  alwaysShowFraction?: boolean;
  /** Include currency symbol/code. Default true. */
  withCurrency?: boolean;
}

/** Format integer minor units as a display string (₹1,00,000 or ₹4,166.67). */
export function formatMoney(m: Money | bigint, opts: FormatMoneyOptions & { currency?: string } = {}): string {
  const cur: string = m instanceof Object && 'currency' in m ? m.currency : (opts.currency ?? 'INR');
  const minor = typeof m === 'bigint' ? m : m.minor;
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const major = abs / 100n;
  const cents = abs % 100n;
  const digits = major.toString();
  const grouped = cur === 'INR' ? groupIndian(digits) : groupWestern(digits);
  const showFraction = opts.alwaysShowFraction === true || cents !== 0n;
  const frac = showFraction ? `.${cents.toString().padStart(2, '0')}` : '';
  const symbol =
    cur === 'INR' ? '₹' : cur === 'USD' ? '$' : `${cur} `;
  const prefix = opts.withCurrency === false ? '' : symbol;
  return `${negative ? '-' : ''}${prefix}${grouped}${frac}`;
}

export function formatINR(minor: bigint | number | string): string {
  return formatMoney(money(minor, 'INR'));
}

/** Parse a major-unit decimal string like "4,166.67" into integer minor units. */
export function parseMajorToMinor(value: string): bigint {
  const cleaned = value.replace(/[₹$,\s]/g, '');
  const { num, den } = parseDecimal(cleaned);
  // value major = num/den; minor = value * 100
  return roundDivide(num * 100n, den);
}
