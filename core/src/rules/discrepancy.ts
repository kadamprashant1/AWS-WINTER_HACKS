/**
 * Billing-discrepancy rule (§8.1–8.3, FR-06).
 *
 * difference = invoiced amount − contractual amount normalised to the billing period.
 * Tax handling:
 *  - contract tax-exclusive: compare pre-tax; tax effect of the difference is
 *    shown separately at the invoice's effective tax rate.
 *  - contract tax-inclusive: compare inclusive (gross) amounts.
 *  - contract tax treatment unknown: pre-tax comparison, status stays Potential.
 */

import { roundDivide, toMinor } from '../money.js';
import {
  inferFrequencyFromPeriod,
  isRecurringFixedFrequency,
  normalizeToPeriod,
  PERIODS_PER_YEAR,
  type Frequency,
} from '../frequency.js';
import type { IsoDate } from '../dates.js';
import type { TaxTreatment } from '../schemas.js';

export type { TaxTreatment };

export interface ChargeComponentInput {
  component_id?: string;
  name: string;
  type: 'recurring' | 'one-time' | 'usage-based';
  amount_minor: number | bigint | null;
  currency: string;
  frequency: Frequency;
  tax_treatment: TaxTreatment;
}

export interface InvoiceLineInput {
  line_id?: string;
  description: string;
  amount_minor: number | bigint;
  tax_minor?: number | bigint | null;
  quantity?: number | null;
  unit_price_minor?: number | bigint | null;
  frequency?: Frequency | null;
  tax_treatment?: TaxTreatment | null;
}

export interface InvoiceInput {
  invoice_id?: string;
  invoice_number?: string;
  currency: string;
  subtotal_minor: number | bigint;
  tax_minor: number | bigint;
  total_minor: number | bigint;
  period_start?: IsoDate | null;
  period_end?: IsoDate | null;
  billing_frequency?: Frequency | null;
  tax_treatment?: TaxTreatment | null;
  lines?: InvoiceLineInput[];
}

export interface DiscrepancyOptions {
  /** Equality tolerance in minor units; default ₹1 = 100 paise (§8.1). */
  toleranceMinor?: bigint;
  /** Findings on unconfirmed critical fields are capped at Potential. */
  criticalFieldsConfirmed?: boolean;
}

export type DiscrepancyOutcome = 'discrepancy' | 'no_finding' | 'not_comparable';

export interface DiscrepancyResult {
  outcome: DiscrepancyOutcome;
  verification_status: 'Verified difference' | 'Potential' | 'Not comparable';
  direction: 'overbilled' | 'underbilled' | 'none';
  comparison_basis: 'pre-tax' | 'inclusive';
  expected_minor: bigint;
  actual_minor: bigint;
  /** Difference on the comparison basis. Positive = invoiced above contract. */
  difference_minor: bigint;
  /** Tax on the difference when contract is tax-exclusive (shown separately). */
  tax_effect_minor: bigint;
  /** Pre-tax difference + tax effect (or the gross difference when inclusive). */
  total_difference_minor: bigint;
  /** Annualised projection of a recurring difference; null for not comparable. */
  annual_run_rate_minor: bigint | null;
  invoice_frequency: Frequency | null;
  assumptions: string[];
  reason?: string;
}

function notComparable(reason: string, assumptions: string[] = []): DiscrepancyResult {
  return {
    outcome: 'not_comparable',
    verification_status: 'Not comparable',
    direction: 'none',
    comparison_basis: 'pre-tax',
    expected_minor: 0n,
    actual_minor: 0n,
    difference_minor: 0n,
    tax_effect_minor: 0n,
    total_difference_minor: 0n,
    annual_run_rate_minor: null,
    invoice_frequency: null,
    assumptions,
    reason,
  };
}

function invoiceTaxShare(line: InvoiceLineInput, invoice: InvoiceInput): bigint {
  if (line.tax_minor != null) return toMinor(line.tax_minor);
  const subtotal = toMinor(invoice.subtotal_minor);
  const tax = toMinor(invoice.tax_minor);
  const lineAmount = toMinor(line.amount_minor);
  if (subtotal <= 0n || tax === 0n) return 0n;
  return roundDivide(lineAmount * tax, subtotal);
}

/**
 * Compare one invoice line against a matched contract charge component.
 * Only recurring fixed-fee components with the same currency are auto-compared.
 */
export function detectBillingDiscrepancy(
  invoiceLine: InvoiceLineInput,
  component: ChargeComponentInput,
  invoice: InvoiceInput,
  options: DiscrepancyOptions = {},
): DiscrepancyResult {
  const tolerance = options.toleranceMinor ?? 100n;
  const confirmed = options.criticalFieldsConfirmed ?? false;
  const assumptions: string[] = [];

  // --- like-for-like gate (§8.3) -------------------------------------------
  if (component.type === 'usage-based') {
    return notComparable('Contract component is usage-based — not auto-comparable (routed to manual review).');
  }
  if (component.type === 'one-time') {
    return notComparable('Contract component is a one-time charge — not auto-comparable.');
  }
  if (!isRecurringFixedFrequency(component.frequency)) {
    return notComparable(`Contract component frequency "${component.frequency}" is not a fixed recurring cadence.`);
  }
  if (component.amount_minor == null) {
    return notComparable('Contract component has no fixed amount.');
  }
  if (invoice.currency.toUpperCase() !== component.currency.toUpperCase()) {
    return notComparable(
      `Currency mismatch: contract is ${component.currency}, invoice is ${invoice.currency}. Not comparable without an exchange rate.`,
    );
  }

  const invoiceFrequency: Frequency | null =
    invoiceLine.frequency ??
    invoice.billing_frequency ??
    inferFrequencyFromPeriod(invoice.period_start, invoice.period_end);

  if (!invoiceFrequency || !isRecurringFixedFrequency(invoiceFrequency)) {
    return notComparable(
      'Could not determine the invoice billing frequency from the line or billing period; cannot normalize like-for-like.',
    );
  }

  const contractAmount = toMinor(component.amount_minor);
  const expected = normalizeToPeriod(contractAmount, component.frequency, invoiceFrequency);
  if (expected === null) {
    return notComparable(
      `Cannot normalize contract frequency "${component.frequency}" to invoice frequency "${invoiceFrequency}".`,
    );
  }

  // If the invoice does not state a tax treatment explicitly, a separately
  // charged GST/tax amount implies a pre-tax (exclusive) presentation.
  const explicitInvoiceTax = invoiceLine.tax_treatment ?? invoice.tax_treatment ?? null;
  const invoiceTaxTreatment: TaxTreatment =
    explicitInvoiceTax ?? (toMinor(invoice.tax_minor) > 0n ? 'exclusive' : 'unknown');
  const contractTax = component.tax_treatment;

  // A tax-inclusive invoice against an exclusive contract cannot be compared
  // pre-tax without a separable tax rate.
  if (
    contractTax === 'exclusive' &&
    invoiceTaxTreatment === 'inclusive' &&
    toMinor(invoice.tax_minor) === 0n
  ) {
    return notComparable(
      'Invoice is tax-inclusive but the contract is tax-exclusive and no tax rate is separable.',
    );
  }

  const lineAmount = toMinor(invoiceLine.amount_minor);
  const subtotal = toMinor(invoice.subtotal_minor);
  const tax = toMinor(invoice.tax_minor);

  let basis: 'pre-tax' | 'inclusive';
  let actualComparable: bigint;
  let taxEffect = 0n;

  if (contractTax === 'inclusive') {
    basis = 'inclusive';
    actualComparable = lineAmount + invoiceTaxShare(invoiceLine, invoice);
    assumptions.push(
      'Contract price is tax-inclusive: invoice gross amount (line + apportioned tax) compared with the contract price.',
    );
  } else {
    basis = 'pre-tax';
    actualComparable = lineAmount;
    if (contractTax === 'unknown') {
      assumptions.push(
        'Contract tax treatment is unknown: pre-tax comparison assumed; verify whether the contract price includes GST.',
      );
    }
  }

  const difference = actualComparable - expected;

  let verification: 'Verified difference' | 'Potential' =
    confirmed && contractTax !== 'unknown' && invoiceTaxTreatment !== 'unknown'
      ? 'Verified difference'
      : 'Potential';

  if (!confirmed) {
    assumptions.push('Critical fields are not confirmed by a user yet: finding is capped at Potential.');
  }
  if (invoiceTaxTreatment === 'unknown' && contractTax !== 'inclusive') {
    verification = 'Potential';
    assumptions.push('Invoice tax treatment is unknown: pre-tax line amount assumed.');
  }
  if (contractTax === 'exclusive' && subtotal > 0n && tax > 0n) {
    taxEffect = roundDivide(difference * tax, subtotal);
    assumptions.push(
      'Tax effect of the difference is computed at the invoice effective tax rate (tax ÷ subtotal) and shown separately.',
    );
  }

  const totalDifference = contractTax === 'inclusive' ? difference : difference + taxEffect;

  const periodsPerYear = PERIODS_PER_YEAR[invoiceFrequency] ?? null;
  const annualRunRate = periodsPerYear != null ? difference * periodsPerYear : null;

  const direction = difference > 0n ? 'overbilled' : difference < 0n ? 'underbilled' : 'none';
  const absDiff = difference < 0n ? -difference : difference;

  if (absDiff <= tolerance) {
    return {
      outcome: 'no_finding',
      verification_status: verification,
      direction: 'none',
      comparison_basis: basis,
      expected_minor: expected,
      actual_minor: actualComparable,
      difference_minor: 0n,
      tax_effect_minor: 0n,
      total_difference_minor: 0n,
      annual_run_rate_minor: annualRunRate,
      invoice_frequency: invoiceFrequency,
      assumptions,
    };
  }

  return {
    outcome: 'discrepancy',
    verification_status: verification,
    direction,
    comparison_basis: basis,
    expected_minor: expected,
    actual_minor: actualComparable,
    difference_minor: difference,
    tax_effect_minor: taxEffect,
    total_difference_minor: totalDifference,
    annual_run_rate_minor: annualRunRate,
    invoice_frequency: invoiceFrequency,
    assumptions,
  };
}
