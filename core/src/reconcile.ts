/**
 * Pure reconciliation engine: confirmed contract/invoice/renewal-notice data in,
 * deterministic findings out. Orchestrates all detectors; zero AWS or LLM imports.
 */

import { addDays, addMonths, monthsBetween, type IsoDate } from './dates.js';
import { annualize, isRecurringFixedFrequency, type Frequency } from './frequency.js';
import { stableId } from './ids.js';
import { formatINR, toMinor, toSafeNumber } from './money.js';
import {
  detectBillingDiscrepancy,
  type ChargeComponentInput,
  type DiscrepancyResult,
  type InvoiceInput,
  type InvoiceLineInput,
  type TaxTreatment,
} from './rules/discrepancy.js';
import {
  detectDuplicatePairs,
  type DuplicateCandidate,
} from './rules/duplicates.js';
import {
  checkEscalationVariance,
  expectedPriceSchedule,
  type EscalationTermsInput,
} from './rules/escalation.js';
import { assignImpactBucket } from './rules/impact.js';
import { matchInvoiceToContract } from './rules/matching.js';
import { computeNoticeDeadline } from './rules/notice-deadline.js';
import {
  classifyBillingRisk,
  DEFAULT_RISK_THRESHOLDS,
  type RiskLevel,
  type RiskThresholds,
} from './rules/risk.js';
import type {
  Calculation,
  FindingType,
  ImpactBucket,
  VerificationStatus,
} from './schemas.js';

export const CORE_RULE_VERSION = '2.0.0';

export interface EvidenceRef {
  evidence_id: string;
  document_id: string;
  page: number;
  quote: string;
}

export interface ContractComponentRecord {
  component_id: string;
  name: string;
  type: 'recurring' | 'one-time' | 'usage-based';
  amount_minor: number | null;
  currency: string;
  frequency: Frequency;
  tax_treatment: TaxTreatment;
  unit?: string | null;
  evidence?: EvidenceRef[];
}

export interface ConfirmedContract {
  contract_id: string;
  organization_id?: string;
  vendor_id: string;
  document_id: string;
  contract_reference?: string | null;
  effective_date?: IsoDate | null;
  term_months?: number | null;
  expiration_date?: IsoDate | null;
  expiration_derived?: boolean;
  renewal_date?: IsoDate | null;
  currency: string;
  charge_components: ContractComponentRecord[];
  auto_renewal?: boolean | null;
  renewal_term_months?: number | null;
  notice_period?: {
    value: number;
    unit: 'days' | 'months';
    day_type: 'calendar' | 'business';
    reference_point: 'expiry' | 'renewal_date';
    ambiguous?: boolean;
    method?: string | null;
  } | null;
  notice_method?: string | null;
  notice_ambiguous?: boolean;
  escalation?: EscalationTermsInput | null;
  termination?: {
    termination_for_convenience: boolean | null;
    lock_in_months: number | null;
    early_termination_fee_text: string | null;
    earliest_exit_date?: IsoDate | null;
    minimum_commitment_text?: string | null;
  } | null;
  critical_fields_confirmed: boolean;
  decision?: 'keep' | 'renegotiate' | 'cancel' | 'undecided';
  renewal_value_minor?: number | null;
  payment_terms?: string | null;
  evidence?: EvidenceRef[];
}

export interface InvoiceLineRecord {
  line_id: string;
  description: string;
  amount_minor: number;
  tax_minor?: number | null;
  quantity?: number | null;
  unit_price_minor?: number | null;
  frequency?: Frequency | null;
  tax_treatment?: TaxTreatment | null;
  matched_component_id?: string | null;
  evidence?: EvidenceRef[];
}

export interface ConfirmedInvoice {
  invoice_id: string;
  organization_id?: string;
  vendor_id: string;
  document_id: string;
  invoice_number: string;
  invoice_date: IsoDate;
  period_start: IsoDate;
  period_end: IsoDate;
  currency: string;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  tax_treatment?: TaxTreatment | null;
  billing_frequency?: Frequency | null;
  lines: InvoiceLineRecord[];
  contract_id?: string | null;
  contract_reference?: string | null;
  po_reference?: string | null;
  payment_status: 'paid' | 'unpaid' | 'unknown';
  sha256?: string | null;
  is_credit_note?: boolean;
  critical_fields_confirmed: boolean;
  evidence?: EvidenceRef[];
}

export interface ConfirmedRenewalNotice {
  notice_id: string;
  document_id: string;
  vendor_id: string;
  contract_id?: string | null;
  referenced_contract?: string | null;
  renewal_date: IsoDate;
  new_term_months?: number | null;
  new_price_minor: number;
  currency: string;
  notice_date?: IsoDate | null;
  response_deadline?: IsoDate | null;
  critical_fields_confirmed?: boolean;
  evidence?: EvidenceRef[];
}

export interface ReconcileSettings {
  as_of: IsoDate;
  thresholds?: Partial<RiskThresholds>;
  reminder_offset_days?: number;
}

export interface ReconcileInput {
  contracts: ConfirmedContract[];
  invoices: ConfirmedInvoice[];
  renewal_notices?: ConfirmedRenewalNotice[];
  settings: ReconcileSettings;
  rule_version?: string;
  organization_id?: string;
}

export interface FindingRecord {
  finding_id: string;
  organization_id?: string;
  vendor_id: string;
  category: 'Billing' | 'Deadline' | 'Insight' | 'Data quality';
  type: FindingType;
  risk_level: RiskLevel;
  verification_status: VerificationStatus;
  description: string;
  contract_id?: string;
  invoice_id?: string;
  notice_id?: string;
  document_ids: string[];
  evidence_ids: string[];
  evidence_quotes: EvidenceRef[];
  calculation: Calculation;
  amount_minor: number | null;
  currency: string;
  impact_bucket: ImpactBucket | null;
  run_rate_annual_minor?: number | null;
  /** Dedupes annual run-rate across multiple invoices for the same component. */
  run_rate_key?: string | null;
  rule_version: string;
  lifecycle_status: 'New';
  notice_deadline?: IsoDate | null;
  reminder_date?: IsoDate | null;
  days_remaining?: number | null;
  notice_method?: string | null;
  commitment_value_minor?: number | null;
  related_invoice_ids?: string[];
  exit_readiness?: {
    termination_for_convenience: boolean | null;
    lock_in_months: number | null;
    early_termination_fee_text: string | null;
    lock_in_end_date: string | null;
    earliest_exit_date: string | null;
  };
}

export interface ReconciliationMeta {
  unmatched_invoice_ids: string[];
  unmatched_contracts: string[];
  unmatched_lines: Array<{ invoice_id: string; description: string }>;
  reupload_document_ids: string[];
  duplicates_detected: number;
  finding_count: number;
}

export interface ReconciliationResult {
  findings: FindingRecord[];
  meta: ReconciliationMeta;
}

// ---- helpers ----------------------------------------------------------------

const STOPWORDS = new Set([
  'the', 'and', 'of', 'for', 'to', 'a', 'an', 'in', 'on', 'per', 'with', 'fee', 'charges', 'charge',
  'month', 'monthly', 'annual', 'year', 'yearly', 'quarterly', 'instalment', 'installment', 'payment',
]);

function normText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function contentTokens(value: string): string[] {
  return normText(value)
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Deterministic line → component matching:
 *  1. explicit matched_component_id
 *  2. full component name contained in the line description
 *  3. strongest token overlap (≥ 0.6 of component tokens)
 *  4. fallback only when there is a single line and a single recurring component
 */
export function matchLineToComponent(
  line: Pick<InvoiceLineRecord, 'description' | 'matched_component_id'>,
  components: ContractComponentRecord[],
  invoiceLineCount = 2,
): ContractComponentRecord | null {
  if (line.matched_component_id) {
    const explicit = components.find((c) => c.component_id === line.matched_component_id);
    if (explicit) return explicit;
  }
  const lineNorm = normText(line.description);
  const contained = components
    .filter((c) => {
      const nameNorm = normText(c.name);
      return nameNorm.length >= 3 && lineNorm.includes(nameNorm);
    })
    .sort((a, b) => b.name.length - a.name.length);
  if (contained.length > 0) return contained[0]!;

  const lineTokens = new Set(contentTokens(line.description));
  let best: { component: ContractComponentRecord; score: number } | null = null;
  for (const component of components) {
    const compTokens = contentTokens(component.name);
    if (compTokens.length === 0) continue;
    const overlap = compTokens.filter((t) => lineTokens.has(t)).length;
    const score = overlap / compTokens.length;
    if (score >= 0.6 && (!best || score > best.score)) best = { component, score };
  }
  if (best) return best.component;

  const recurring = components.filter(
    (c) => c.type === 'recurring' && isRecurringFixedFrequency(c.frequency),
  );
  if (invoiceLineCount === 1 && recurring.length === 1) return recurring[0]!;
  return null;
}

function uniqueEvidence(list: Array<EvidenceRef | undefined>): EvidenceRef[] {
  const seen = new Map<string, EvidenceRef>();
  for (const item of list) {
    if (!item) continue;
    const key = item.evidence_id || `${item.document_id}:${item.page}:${item.quote}`;
    if (!seen.has(key)) {
      seen.set(key, { ...item, evidence_id: item.evidence_id || stableId('ev', key) });
    }
  }
  return [...seen.values()];
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.filter((v): v is string => !!v))];
}

function annualContractValue(contract: ConfirmedContract): number | null {
  let total = 0;
  let found = false;
  for (const component of contract.charge_components) {
    if (component.type !== 'recurring' || component.amount_minor == null) continue;
    const annual = annualize(toMinor(component.amount_minor), component.frequency);
    if (annual == null) continue;
    total += toSafeNumber(annual);
    found = true;
  }
  return found ? total : null;
}

type FindingDraft = Omit<
  FindingRecord,
  'finding_id' | 'lifecycle_status' | 'evidence_ids' | 'evidence_quotes' | 'document_ids'
> & {
  idParts: Array<string | number | null | undefined>;
  document_ids: Array<string | null | undefined>;
  evidence: Array<EvidenceRef | undefined>;
  evidence_ids?: string[];
  evidence_quotes?: EvidenceRef[];
};

function makeFinding(base: FindingDraft): FindingRecord {
  const evidence = uniqueEvidence(base.evidence);
  const { idParts, evidence: _ignored, document_ids, evidence_ids: _ids, evidence_quotes: _quotes, ...rest } = base;
  return {
    ...rest,
    finding_id: stableId('fnd', ...idParts, base.rule_version),
    lifecycle_status: 'New',
    document_ids: uniqueStrings(document_ids),
    evidence_ids: evidence.map((e) => e.evidence_id),
    evidence_quotes: evidence,
  };
}

const INR = 'INR';

// ---- main engine ------------------------------------------------------------

export function runReconciliation(input: ReconcileInput): ReconciliationResult {
  const ruleVersion = input.rule_version ?? CORE_RULE_VERSION;
  const thresholds: RiskThresholds = { ...DEFAULT_RISK_THRESHOLDS, ...(input.settings.thresholds ?? {}) };
  const reminderOffset = input.settings.reminder_offset_days ?? 14;
  const asOf = input.settings.as_of;
  const orgId = input.organization_id;

  const findings: FindingRecord[] = [];
  const meta: ReconciliationMeta = {
    unmatched_invoice_ids: [],
    unmatched_contracts: [],
    unmatched_lines: [],
    reupload_document_ids: [],
    duplicates_detected: 0,
    finding_count: 0,
  };

  const contractById = new Map(input.contracts.map((c) => [c.contract_id, c]));

  // ---- 1. Billing discrepancies & not-comparable items ----------------------
  interface RawBilling {
    contract: ConfirmedContract;
    invoice: ConfirmedInvoice;
    component: ContractComponentRecord;
    line: InvoiceLineRecord;
    result: DiscrepancyResult;
  }
  const rawBilling: RawBilling[] = [];

  for (const invoice of input.invoices) {
    let contract: ConfirmedContract | undefined = invoice.contract_id
      ? contractById.get(invoice.contract_id)
      : undefined;

    if (!contract) {
      const match = matchInvoiceToContract(
        {
          vendor_id: invoice.vendor_id,
          currency: invoice.currency,
          period_start: invoice.period_start,
          period_end: invoice.period_end,
          contract_reference: invoice.contract_reference,
          po_reference: invoice.po_reference,
        },
        input.contracts.map((c) => ({
          contract_id: c.contract_id,
          vendor_id: c.vendor_id,
          currency: c.currency,
          effective_date: c.effective_date,
          expiration_date: c.expiration_date,
          contract_reference: c.contract_reference,
        })),
        asOf,
      );
      if (match.status === 'auto_linked') {
        contract = contractById.get(match.contract_id);
      } else {
        meta.unmatched_invoice_ids.push(invoice.invoice_id);
        continue;
      }
    }
    if (!contract) {
      meta.unmatched_invoice_ids.push(invoice.invoice_id);
      continue;
    }

    for (const line of invoice.lines) {
      const component = matchLineToComponent(line, contract.charge_components, invoice.lines.length);
      if (!component) {
        if (line.amount_minor > 0) {
          const bucket = assignImpactBucket({
            type: 'Unverified additional charge',
            amount_minor: line.amount_minor,
          });
          findings.push(
            makeFinding({
              idParts: [orgId, 'Unverified additional charge', contract.contract_id, invoice.invoice_id, line.line_id],
              organization_id: orgId,
              vendor_id: invoice.vendor_id,
              category: 'Billing',
              type: 'Unverified additional charge',
              risk_level: 'Medium',
              verification_status: 'Potential',
              description: `Potential discrepancy: invoice ${invoice.invoice_number} line "${line.description}" (${formatINR(line.amount_minor)}) has no matching component in contract ${contract.contract_reference ?? contract.contract_id}. Needs verification.`,
              contract_id: contract.contract_id,
              invoice_id: invoice.invoice_id,
              document_ids: [contract.document_id, invoice.document_id],
              evidence: [...(line.evidence ?? []), ...(invoice.evidence ?? [])],
              calculation: {
                inputs: {
                  invoice_line_amount_minor: line.amount_minor,
                  invoice_currency: invoice.currency,
                  contract_reference: contract.contract_reference ?? contract.contract_id,
                },
                formula: 'invoice line amount with no matching contract component',
                result_minor: line.amount_minor,
                assumptions: ['No contract charge component matched this invoice line description.'],
              },
              amount_minor: line.amount_minor,
              currency: invoice.currency,
              impact_bucket: bucket,
              rule_version: ruleVersion,
              evidence_ids: [],
              evidence_quotes: [],
            }),
          );
        }
        continue;
      }

      const componentInput: ChargeComponentInput = {
        component_id: component.component_id,
        name: component.name,
        type: component.type,
        amount_minor: component.amount_minor,
        currency: component.currency,
        frequency: component.frequency,
        tax_treatment: component.tax_treatment,
      };
      const lineInput: InvoiceLineInput = {
        line_id: line.line_id,
        description: line.description,
        amount_minor: line.amount_minor,
        tax_minor: line.tax_minor ?? null,
        quantity: line.quantity ?? null,
        unit_price_minor: line.unit_price_minor ?? null,
        frequency: line.frequency ?? null,
        tax_treatment: line.tax_treatment ?? null,
      };
      const invoiceInput: InvoiceInput = {
        invoice_id: invoice.invoice_id,
        invoice_number: invoice.invoice_number,
        currency: invoice.currency,
        subtotal_minor: invoice.subtotal_minor,
        tax_minor: invoice.tax_minor,
        total_minor: invoice.total_minor,
        period_start: invoice.period_start,
        period_end: invoice.period_end,
        billing_frequency: invoice.billing_frequency ?? null,
        tax_treatment: invoice.tax_treatment ?? null,
        lines: [],
      };

      const result = detectBillingDiscrepancy(lineInput, componentInput, invoiceInput, {
        toleranceMinor: BigInt(thresholds.tolerance_minor),
        criticalFieldsConfirmed: contract.critical_fields_confirmed && invoice.critical_fields_confirmed,
      });

      const evidence = uniqueEvidence([
        ...(line.evidence ?? []),
        ...(component.evidence ?? []),
        ...(invoice.evidence ?? []),
        ...(contract.evidence ?? []),
      ]);

      if (result.outcome === 'not_comparable') {
        findings.push(
          makeFinding({
            idParts: [orgId, 'Not comparable item', contract.contract_id, invoice.invoice_id, line.line_id],
            organization_id: orgId,
            vendor_id: invoice.vendor_id,
            category: 'Billing',
            type: 'Not comparable item',
            risk_level: 'Needs review',
            verification_status: 'Not comparable',
            description: `Not comparable — manual review needed: invoice ${invoice.invoice_number} line "${line.description}" could not be compared with contract ${contract.contract_reference ?? contract.contract_id}. ${result.reason ?? ''}`.trim(),
            contract_id: contract.contract_id,
            invoice_id: invoice.invoice_id,
            document_ids: [contract.document_id, invoice.document_id],
            evidence,
            calculation: {
              inputs: {
                contract_component_amount_minor: component.amount_minor ?? '',
                contract_component_frequency: component.frequency,
                invoice_line_amount_minor: line.amount_minor,
                invoice_currency: invoice.currency,
                contract_currency: component.currency,
              },
              formula: 'not comparable — excluded from exposure and savings',
              result_minor: null,
              assumptions: result.assumptions,
            },
            amount_minor: null,
            currency: invoice.currency,
            impact_bucket: null,
            rule_version: ruleVersion,
            evidence_ids: [],
            evidence_quotes: [],
          }),
        );
        continue;
      }

      if (result.outcome === 'discrepancy') {
        rawBilling.push({ contract, invoice, component, line, result });
      }
    }
  }

  // Cumulative overbilled amount per contract component → risk threshold.
  const cumulativeByComponent = new Map<string, bigint>();
  for (const raw of rawBilling) {
    const key = `${raw.contract.contract_id}::${raw.component.component_id}`;
    const prev = cumulativeByComponent.get(key) ?? 0n;
    cumulativeByComponent.set(
      key,
      prev + (raw.result.difference_minor > 0n ? raw.result.difference_minor : 0n),
    );
  }

  for (const raw of rawBilling) {
    const { contract, invoice, component, line, result } = raw;
    const key = `${contract.contract_id}::${component.component_id}`;
    const cumulative = cumulativeByComponent.get(key) ?? 0n;
    const componentAmount = toMinor(component.amount_minor ?? 0);
    const risk = classifyBillingRisk({
      differenceMinor: result.difference_minor,
      componentAmountMinor: componentAmount,
      cumulativeMinor: cumulative,
      thresholds,
    });
    const overbilled = result.difference_minor > 0n;
    const absDiff = overbilled ? result.difference_minor : -result.difference_minor;
    const bucket: ImpactBucket | null = overbilled
      ? assignImpactBucket({
          type: 'Billing discrepancy',
          amount_minor: toSafeNumber(result.difference_minor),
        })
      : null;

    const freq = result.invoice_frequency ?? component.frequency;
    const taxNote =
      result.comparison_basis === 'pre-tax' && result.tax_effect_minor !== 0n
        ? ` Tax effect at the invoice rate: ${formatINR(result.tax_effect_minor)}; total difference including tax: ${formatINR(result.total_difference_minor)}.`
        : '';
    const directionWord = overbilled ? 'above' : 'below';

    findings.push(
      makeFinding({
        idParts: [
          orgId,
          'Billing discrepancy',
          contract.contract_id,
          invoice.invoice_id,
          component.component_id,
          line.line_id,
        ],
        organization_id: orgId,
        vendor_id: invoice.vendor_id,
        category: 'Billing',
        type: 'Billing discrepancy',
        risk_level: risk,
        verification_status: result.verification_status,
        description: `Potential discrepancy: invoice ${invoice.invoice_number} bills ${formatINR(result.actual_minor)} for "${component.name}", ${formatINR(absDiff)} ${directionWord} the contract text we extracted (${formatINR(result.expected_minor)} per ${freq}). Needs verification.${taxNote}`,
        contract_id: contract.contract_id,
        invoice_id: invoice.invoice_id,
        document_ids: [contract.document_id, invoice.document_id],
        evidence: [
          ...(line.evidence ?? []),
          ...(component.evidence ?? []),
          ...(invoice.evidence ?? []),
          ...(contract.evidence ?? []),
        ],
        calculation: {
          inputs: {
            contract_amount_minor: component.amount_minor ?? '',
            contract_frequency: component.frequency,
            expected_for_invoice_period_minor: toSafeNumber(result.expected_minor),
            invoice_line_amount_minor: line.amount_minor,
            invoice_frequency: freq,
            invoice_subtotal_minor: invoice.subtotal_minor,
            invoice_tax_minor: invoice.tax_minor,
            comparison_basis: result.comparison_basis,
            cumulative_overbilled_minor: toSafeNumber(cumulative),
          },
          formula:
            result.comparison_basis === 'inclusive'
              ? 'invoiced gross amount − contractual (tax-inclusive) amount normalized to billing period'
              : 'invoiced pre-tax amount − contractual amount normalized to billing period',
          result_minor: toSafeNumber(result.difference_minor),
          assumptions: result.assumptions,
        },
        amount_minor: toSafeNumber(result.difference_minor),
        currency: invoice.currency,
        impact_bucket: bucket,
        run_rate_annual_minor:
          result.annual_run_rate_minor != null
            ? toSafeNumber(result.annual_run_rate_minor)
            : null,
        run_rate_key: `${contract.contract_id}::${component.component_id}`,
        rule_version: ruleVersion,
        evidence_ids: [],
        evidence_quotes: [],
      }),
    );
  }

  // ---- 2. Duplicates ---------------------------------------------------------
  const duplicateCandidates: DuplicateCandidate[] = input.invoices.map((invoice) => ({
    document_id: invoice.document_id,
    invoice_id: invoice.invoice_id,
    vendor_id: invoice.vendor_id,
    invoice_number: invoice.invoice_number,
    total_minor: invoice.total_minor,
    currency: invoice.currency,
    period_start: invoice.period_start,
    period_end: invoice.period_end,
    sha256: invoice.sha256 ?? null,
    payment_status: invoice.payment_status,
    invoice_date: invoice.invoice_date,
    is_credit_note: invoice.is_credit_note ?? false,
  }));

  // Re-uploads (identical SHA-256) are deduped, never findings.
  const bySha = new Map<string, string[]>();
  for (const c of duplicateCandidates) {
    if (!c.sha256) continue;
    const list = bySha.get(c.sha256.toLowerCase()) ?? [];
    list.push(c.document_id);
    bySha.set(c.sha256.toLowerCase(), list);
  }
  for (const docs of bySha.values()) {
    if (docs.length > 1) meta.reupload_document_ids.push(...docs.slice(1));
  }

  const invoiceByDocument = new Map(input.invoices.map((i) => [i.document_id, i]));
  const duplicateMatches = detectDuplicatePairs(duplicateCandidates);
  meta.duplicates_detected = duplicateMatches.length;

  for (const match of duplicateMatches) {
    const invoiceA = invoiceByDocument.get(match.a.document_id)!;
    const invoiceB = invoiceByDocument.get(match.b.document_id)!;
    // Suspected duplicate = later invoice date, tie-break on document id.
    const suspected =
      invoiceA.invoice_date === invoiceB.invoice_date
        ? match.a.document_id > match.b.document_id
          ? invoiceA
          : invoiceB
        : invoiceA.invoice_date > invoiceB.invoice_date
          ? invoiceA
          : invoiceB;
    const paymentStatus = suspected.payment_status ?? 'unknown';
    const amount = toSafeNumber(toMinor(match.a.total_minor));
    const bucket = assignImpactBucket({
      type: 'Potential duplicate invoice',
      amount_minor: amount,
      payment_status: paymentStatus,
    });
    const pairKey = [match.a.document_id, match.b.document_id].sort().join('::');
    const assumptions: string[] = [
      'Potential — both documents must be shown to the user for verification.',
      'A byte-identical re-upload (same SHA-256) is deduplicated at upload and never reaches this rule.',
    ];
    if (paymentStatus === 'paid') {
      assumptions.push('Invoice is marked paid → duplicate total counted as Recoverable.');
    } else if (paymentStatus === 'unpaid') {
      assumptions.push('Invoice is marked unpaid → duplicate total counted as Avoidable.');
    } else {
      assumptions.push('Payment status is unknown → duplicate total is not counted in savings until set.');
    }

    const isStrong = match.tier === 'strong';
    findings.push(
      makeFinding({
        idParts: [orgId, 'Potential duplicate invoice', pairKey],
        organization_id: orgId,
        vendor_id: invoiceA.vendor_id,
        category: 'Billing',
        type: 'Potential duplicate invoice',
        risk_level: match.risk_level,
        verification_status: match.verification_status,
        description: isStrong
          ? `Potential duplicate invoice: ${invoiceA.invoice_number} appears twice on different files with the same vendor, billing period and total of ${formatINR(amount)}. Needs verification before payment.`
          : `Possible re-billing: two invoices from the same vendor share billing period and total of ${formatINR(amount)} but have different invoice numbers (${invoiceA.invoice_number}, ${invoiceB.invoice_number}). Verify before payment.`,
        invoice_id: suspected.invoice_id,
        document_ids: [invoiceA.document_id, invoiceB.document_id],
        related_invoice_ids: [invoiceA.invoice_id, invoiceB.invoice_id],
        evidence: [...(invoiceA.evidence ?? []), ...(invoiceB.evidence ?? [])],
        calculation: {
          inputs: {
            invoice_number_a: invoiceA.invoice_number,
            invoice_number_b: invoiceB.invoice_number,
            total_minor: amount,
            period_start: invoiceA.period_start,
            period_end: invoiceA.period_end,
            payment_status: paymentStatus,
          },
          formula: isStrong
            ? 'same vendor + same invoice number + same total + same billing period, different file'
            : 'same vendor + same total + same billing period, different invoice number',
          result_minor: amount,
          assumptions,
        },
        amount_minor: amount,
        currency: invoiceA.currency,
        impact_bucket: bucket,
        rule_version: ruleVersion,
        evidence_ids: [],
        evidence_quotes: [],
      }),
    );
  }

  // ---- 3. Escalation variance on renewal notices + forecast insights ---------
  for (const contract of input.contracts) {
    const escalation = contract.escalation;
    if (!escalation || escalation.type !== 'fixed_percent' || escalation.rate_percent == null) continue;
    const base = annualContractValue(contract);
    if (base == null || base <= 0) continue;

    // Forecast insight (never leakage by itself).
    const nextYear = 2;
    const forecast = expectedPriceSchedule(toMinor(base), escalation.rate_percent, nextYear + 1);
    const row = forecast.find((r) => r.year === nextYear)!;
    findings.push(
      makeFinding({
        idParts: [orgId, 'Escalation clause (forecast)', contract.contract_id],
        organization_id: orgId,
        vendor_id: contract.vendor_id,
        category: 'Insight',
        type: 'Escalation clause (forecast)',
        risk_level: 'Informational',
        verification_status: 'Informational',
        description: `Escalation clause insight: contract ${contract.contract_reference ?? contract.contract_id} allows a fixed ${escalation.rate_percent}% annual increase. Expected year-${nextYear} price: ${formatINR(row.compounding_minor)} if compounding${escalation.compounding === false ? '' : ''}; a clause alone is not leakage and becomes a finding only if an invoice or renewal notice deviates.`,
        contract_id: contract.contract_id,
        document_ids: [contract.document_id],
        evidence: [...(contract.evidence ?? [])],
        calculation: {
          inputs: {
            base_annual_amount_minor: base,
            rate_percent: String(escalation.rate_percent),
            contract_year: nextYear,
            expected_compounding_minor: toSafeNumber(row.compounding_minor),
            expected_linear_minor: toSafeNumber(row.linear_minor),
          },
          formula: 'base × (1 + rate)^(n−1) [compounding] / base × (1 + rate × (n−1)) [linear]',
          result_minor: null,
          assumptions: [
            escalation.compounding === true
              ? 'Clause specifies compounding annually.'
              : escalation.compounding === false
                ? 'Clause specifies a linear increase on the base price.'
                : 'Clause does not state compounding vs linear — both schedules shown.',
          ],
        },
        amount_minor: null,
        currency: contract.currency,
        impact_bucket: null,
        rule_version: ruleVersion,
        evidence_ids: [],
        evidence_quotes: [],
      }),
    );
  }

  for (const notice of input.renewal_notices ?? []) {
    let contract: ConfirmedContract | undefined = notice.contract_id
      ? contractById.get(notice.contract_id)
      : undefined;
    if (!contract && notice.referenced_contract) {
      contract = input.contracts.find(
        (c) =>
          c.vendor_id === notice.vendor_id &&
          (c.contract_reference ?? '').toLowerCase() === notice.referenced_contract!.toLowerCase(),
      );
    }
    if (!contract) {
      const vendorContracts = input.contracts.filter((c) => c.vendor_id === notice.vendor_id);
      if (vendorContracts.length === 1) contract = vendorContracts[0];
    }
    if (!contract) continue;

    const escalation = contract.escalation;
    if (
      !escalation ||
      escalation.type !== 'fixed_percent' ||
      escalation.rate_percent == null
    ) {
      continue;
    }
    const base = annualContractValue(contract);
    if (base == null || base <= 0) continue;

    let contractYear = 2;
    if (contract.effective_date) {
      const months = monthsBetween(contract.effective_date, notice.renewal_date);
      contractYear = Math.max(1, Math.floor(months / 12) + 1);
    }
    const mode =
      escalation.compounding === true
        ? 'compounding'
        : escalation.compounding === false
          ? 'linear'
          : 'unspecified';

    const check = checkEscalationVariance({
      base_minor: toMinor(base),
      rate_percent: escalation.rate_percent,
      contract_year: contractYear,
      mode,
      actual_price_minor: toMinor(notice.new_price_minor),
      cap_percent: escalation.cap_percent ?? null,
      floor_percent: escalation.floor_percent ?? null,
      tolerance_minor: BigInt(thresholds.tolerance_minor),
      source: 'renewal_notice',
    });

    if (check.outcome !== 'finding') continue;

    const variance = toSafeNumber(check.variance_minor);
    const assumptions = [
      ...check.assumptions,
      'Renewal-notice price is not yet invoiced → variance counted as Avoidable until billed.',
      contract.effective_date
        ? `Contract year ${contractYear} derived from effective date ${contract.effective_date} to renewal date ${notice.renewal_date}.`
        : `Contract year ${contractYear} assumed for the renewal notice.`,
    ];

    findings.push(
      makeFinding({
        idParts: [orgId, 'Escalation variance', contract.contract_id, notice.notice_id],
        organization_id: orgId,
        vendor_id: contract.vendor_id,
        category: 'Billing',
        type: 'Escalation variance',
        risk_level: 'Medium',
        verification_status: 'Potential',
        description: `Escalation variance: renewal notice ${notice.notice_id} states a new price of ${formatINR(check.actual_minor)} for contract year ${contractYear}, ${formatINR(variance)} above the expected ${formatINR(check.expected_minor)} under the ${mode} escalation clause (${escalation.rate_percent}% on ${formatINR(base)}). Needs verification.`,
        contract_id: contract.contract_id,
        notice_id: notice.notice_id,
        document_ids: [contract.document_id, notice.document_id],
        evidence: [...(contract.evidence ?? []), ...(notice.evidence ?? [])],
        calculation: {
          inputs: {
            base_annual_amount_minor: base,
            rate_percent: String(escalation.rate_percent),
            contract_year: contractYear,
            escalation_mode: mode,
            expected_price_minor: toSafeNumber(check.expected_minor),
            expected_compounding_minor: toSafeNumber(check.expected_compounding_minor),
            expected_linear_minor: toSafeNumber(check.expected_linear_minor),
            stated_new_price_minor: notice.new_price_minor,
          },
          formula:
            mode === 'linear'
              ? 'base × (1 + rate × (n − 1))'
              : 'base × (1 + rate)^(n − 1)',
          result_minor: variance,
          assumptions,
        },
        amount_minor: variance,
        currency: contract.currency,
        impact_bucket: assignImpactBucket({
          type: 'Escalation variance',
          amount_minor: variance,
          source: 'renewal_notice',
        }),
        rule_version: ruleVersion,
        evidence_ids: [],
        evidence_quotes: [],
      }),
    );
  }

  // ---- 4. Renewal / notice-deadline findings and ambiguous clauses -----------
  for (const contract of input.contracts) {
    const autoRenewal = contract.auto_renewal ?? null;
    const hasNoticeTerms =
      contract.notice_period != null ||
      contract.auto_renewal === true;
    if (!hasNoticeTerms) continue;

    const result = computeNoticeDeadline(
      {
        expiration_date: contract.expiration_date ?? null,
        effective_date: contract.effective_date ?? null,
        term_months: contract.term_months ?? null,
        expiration_derived: contract.expiration_derived === true,
        auto_renewal: autoRenewal,
        renewal_term_months: contract.renewal_term_months ?? null,
        renewal_date: contract.renewal_date ?? null,
        notice_period_value: contract.notice_period?.value ?? null,
        notice_period_unit: contract.notice_period?.unit ?? null,
        notice_period_day_type: contract.notice_period?.day_type ?? null,
        notice_period_reference_point: contract.notice_period?.reference_point ?? null,
        notice_method: contract.notice_method ?? contract.notice_period?.method ?? null,
        notice_ambiguous:
          contract.notice_ambiguous === true || contract.notice_period?.ambiguous === true,
      },
      asOf,
      { ...thresholds, reminder_offset_days: reminderOffset },
    );

    if (result.status === 'Unknown') {
      // Ambiguous / missing notice terms: data-quality item, never a definitive deadline.
      if (autoRenewal === true) {
        findings.push(
          makeFinding({
            idParts: [orgId, 'Missing or conflicting terms', contract.contract_id, 'notice'],
            organization_id: orgId,
            vendor_id: contract.vendor_id,
            category: 'Data quality',
            type: 'Missing or conflicting terms',
            risk_level: 'Low',
            verification_status: 'Needs review',
            description: `Notice terms for contract ${contract.contract_reference ?? contract.contract_id} cannot be determined reliably (${result.verify_required ? 'ambiguous or missing notice clause' : 'missing dates'}). Verify manually — no definitive deadline is shown.`,
            contract_id: contract.contract_id,
            document_ids: [contract.document_id],
            evidence: [...(contract.evidence ?? [])],
            calculation: {
              inputs: {
                expiration_date: contract.expiration_date ?? '',
                notice_period_value: contract.notice_period?.value ?? '',
                notice_period_unit: contract.notice_period?.unit ?? '',
              },
              formula: 'notice deadline not computed — clause ambiguous or incomplete',
              result_minor: null,
              assumptions: result.assumptions,
            },
            amount_minor: null,
            currency: contract.currency,
            impact_bucket: null,
            rule_version: ruleVersion,
            evidence_ids: [],
            evidence_quotes: [],
          }),
        );
      }
      continue;
    }

    if (autoRenewal !== true) continue;
    if (!result.risk_level || !result.contractual_deadline || result.days_remaining == null) continue;

    const commitment = contract.renewal_value_minor ?? annualContractValue(contract);
    const method = result.notice_method ?? 'the method stated in the contract';
    findings.push(
      makeFinding({
        idParts: [orgId, 'Renewal / notice deadline', contract.contract_id, result.contractual_deadline],
        organization_id: orgId,
        vendor_id: contract.vendor_id,
        category: 'Deadline',
        type: 'Renewal / notice deadline',
        risk_level: result.risk_level,
        verification_status: contract.critical_fields_confirmed ? 'Verified difference' : 'Potential',
        description: `Renewal deadline: contract ${contract.contract_reference ?? contract.contract_id} auto-renews. The contractual notice deadline is ${result.contractual_deadline} (${result.days_remaining} days from ${asOf}). Send notice by ${result.contractual_deadline} via ${method}. ${result.days_remaining <= 0 ? 'The deadline has passed with renewal pending — verify immediately.' : ''}`.trim(),
        contract_id: contract.contract_id,
        document_ids: [contract.document_id],
        evidence: [...(contract.evidence ?? [])],
        calculation: {
          inputs: {
            reference_date: result.reference_date ?? '',
            reference_point: result.reference_point,
            notice_period_value: contract.notice_period?.value ?? '',
            notice_period_unit: contract.notice_period?.unit ?? '',
            notice_period_day_type: contract.notice_period?.day_type ?? 'calendar',
            as_of_date: asOf,
            days_remaining: result.days_remaining,
            reminder_offset_days: reminderOffset,
          },
          formula: 'notice deadline = reference date − notice period',
          result_minor: null,
          assumptions: result.assumptions,
        },
        amount_minor: null,
        currency: contract.currency,
        impact_bucket: null,
        rule_version: ruleVersion,
        notice_deadline: result.contractual_deadline,
        reminder_date: result.reminder_date,
        days_remaining: result.days_remaining,
        notice_method: method,
        commitment_value_minor: commitment,
        evidence_ids: [],
        evidence_quotes: [],
      }),
    );
  }

  // ---- 5. Exit-constraint insight (FR-10 / Situation 4) ----------------------
  for (const contract of input.contracts) {
    const t = contract.termination;
    if (!t) continue;
    // Only surface an Insight when there is a real constraint to flag
    // (lock-in, termination fee, or convenience termination not allowed).
    const notable =
      (t.lock_in_months != null && t.lock_in_months > 0) ||
      (t.early_termination_fee_text != null && t.early_termination_fee_text.trim() !== '') ||
      t.termination_for_convenience === false;
    if (!notable) continue;

    let lockInEnd: IsoDate | null = null;
    if (contract.effective_date && t.lock_in_months != null && t.lock_in_months > 0) {
      // Lock-in of N months from effective date ends the day before the anniversary.
      lockInEnd = addDays(addMonths(contract.effective_date, t.lock_in_months), -1);
    }
    const earliestExit = t.earliest_exit_date ?? (lockInEnd ? addDays(lockInEnd, 1) : null);
    const noticeText = contract.notice_period
      ? `${contract.notice_period.value} ${contract.notice_period.day_type} ${contract.notice_period.unit} notice${contract.notice_method ? ` via ${contract.notice_method}` : ''}`
      : 'notice period not stated';

    findings.push(
      makeFinding({
        idParts: [orgId, 'Exit constraint', contract.contract_id],
        organization_id: orgId,
        vendor_id: contract.vendor_id,
        category: 'Insight',
        type: 'Exit constraint',
        risk_level: 'Informational',
        verification_status: 'Informational',
        description: `Exit readiness for contract ${contract.contract_reference ?? contract.contract_id}: termination for convenience ${t.termination_for_convenience === true ? 'allowed' : t.termination_for_convenience === false ? 'not allowed' : 'unknown'}; ${noticeText}; lock-in ${t.lock_in_months != null ? `${t.lock_in_months} months` : 'not stated'}; early-termination terms: ${t.early_termination_fee_text ? `"${t.early_termination_fee_text}"` : 'not stated'}. ${lockInEnd ? `Lock-in ends ${lockInEnd}.` : ''} ${earliestExit ? `Earliest exit date ${earliestExit} (verify notice timing).` : ''} This is a summary of the document, not legal advice.`.trim(),
        contract_id: contract.contract_id,
        document_ids: [contract.document_id],
        evidence: [...(contract.evidence ?? [])],
        calculation: {
          inputs: {
            termination_for_convenience:
              t.termination_for_convenience === null ? 'unknown' : String(t.termination_for_convenience),
            lock_in_months: t.lock_in_months ?? '',
            lock_in_end_date: lockInEnd ?? '',
            earliest_exit_date: earliestExit ?? '',
            early_termination_fee_text: t.early_termination_fee_text ?? '',
          },
          formula: 'summary of extracted termination terms — not legal advice',
          result_minor: null,
          assumptions: [
            'Lock-in end derived from effective date + lock-in months (ends the day before the anniversary).',
            'Earliest exit date does not model postal delivery time; fees that are not formulaic are quoted as text.',
          ],
        },
        amount_minor: null,
        currency: contract.currency,
        impact_bucket: null,
        rule_version: ruleVersion,
        evidence_ids: [],
        evidence_quotes: [],
        exit_readiness: {
          termination_for_convenience: t.termination_for_convenience,
          lock_in_months: t.lock_in_months,
          early_termination_fee_text: t.early_termination_fee_text,
          lock_in_end_date: lockInEnd,
          earliest_exit_date: earliestExit,
        },
      }),
    );
  }

  // Deterministic ordering for idempotency tests.
  findings.sort((a, b) => (a.finding_id < b.finding_id ? -1 : a.finding_id > b.finding_id ? 1 : 0));
  meta.finding_count = findings.length;

  return { findings, meta };
}

export { INR };
