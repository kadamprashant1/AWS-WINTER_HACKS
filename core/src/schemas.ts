import { z } from 'zod';

/**
 * Shared data contracts for extraction and persistence (FR-03, §11.1).
 * Every extracted field is { value, status, confidence, evidence[] }.
 * Missing values are `unknown` — never invented, never null-guessed.
 */

export const FieldStatusSchema = z.enum(['extracted', 'derived', 'unknown']);
export type FieldStatus = z.infer<typeof FieldStatusSchema>;

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    return (
      dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d
    );
  }, 'Invalid calendar date');

export const CurrencySchema = z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 currency code');

export const BoundingBoxSchema = z.object({
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
export type BoundingBox = z.infer<typeof BoundingBoxSchema>;

export const EvidenceSchema = z.object({
  evidence_id: z.string().optional(),
  document_id: z.string().optional(),
  page: z.number().int().positive(),
  quote: z.string().min(1),
  bounding_box: BoundingBoxSchema.optional(),
  verified: z.boolean().optional(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

/** Build a Zod schema for an extracted field wrapping a value schema. */
export function extractedField<T extends z.ZodTypeAny>(valueSchema: T) {
  const schema = z
    .object({
      value: valueSchema.nullable(),
      status: FieldStatusSchema,
      confidence: z.number().min(0).max(1),
      evidence: z.array(EvidenceSchema).default([]),
    })
    .superRefine((field, ctx) => {
      if (field.status === 'unknown' && field.value !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'An unknown field must carry a null value',
          path: ['value'],
        });
      }
      if (field.status !== 'unknown' && field.value === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'An extracted/derived field must carry a value',
          path: ['value'],
        });
      }
      if (field.status === 'extracted' && field.evidence.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'An extracted field requires at least one evidence quote',
          path: ['evidence'],
        });
      }
    });
  return schema as unknown as z.ZodType<ExtractedField<z.infer<T>>>;
}

export interface ExtractedField<T> {
  value: T | null;
  status: FieldStatus;
  confidence: number;
  evidence: Evidence[];
}

// ---- enums -----------------------------------------------------------------

export const FrequencySchema = z.enum([
  'weekly',
  'monthly',
  'quarterly',
  'semi-annual',
  'annual',
  'one-time',
  'usage-based',
]);

export const TaxTreatmentSchema = z.enum(['inclusive', 'exclusive', 'unknown']);
export type TaxTreatment = z.infer<typeof TaxTreatmentSchema>;

export const ComponentTypeSchema = z.enum(['recurring', 'one-time', 'usage-based']);

export const NoticePeriodSchema = z.object({
  value: z.number().int().positive(),
  unit: z.enum(['days', 'months']),
  day_type: z.enum(['calendar', 'business']),
  reference_point: z.enum(['expiry', 'renewal_date']),
  method: z.string().nullable().optional(),
  ambiguous: z.boolean().optional(),
});
export type NoticePeriod = z.infer<typeof NoticePeriodSchema>;

export const EscalationTermsSchema = z.object({
  type: z.enum(['fixed_percent', 'index', 'cap']),
  rate_percent: z.string().regex(/^\d+(\.\d+)?$/).nullable(),
  frequency: z.enum(['annual', 'other']).nullable(),
  compounding: z.boolean().nullable(),
  cap_percent: z.string().regex(/^\d+(\.\d+)?$/).nullable().optional(),
  floor_percent: z.string().regex(/^\d+(\.\d+)?$/).nullable().optional(),
  trigger: z.string().nullable().optional(),
  clause_text: z.string().nullable().optional(),
});
export type EscalationTerms = z.infer<typeof EscalationTermsSchema>;

export const TerminationTermsSchema = z.object({
  termination_for_convenience: z.boolean().nullable(),
  lock_in_months: z.number().int().nonnegative().nullable(),
  early_termination_fee_text: z.string().nullable(),
  earliest_exit_date: IsoDateSchema.nullable(),
  minimum_commitment_text: z.string().nullable().optional(),
});
export type TerminationTerms = z.infer<typeof TerminationTermsSchema>;

export const ChargeComponentSchema = z.object({
  component_id: z.string().optional(),
  name: z.string().min(1),
  type: ComponentTypeSchema,
  amount_minor: z.number().int().nullable(),
  currency: CurrencySchema,
  frequency: FrequencySchema,
  tax_treatment: TaxTreatmentSchema,
  unit: z.string().nullable().optional(),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.array(EvidenceSchema).default([]),
});
export type ChargeComponentRecord = z.infer<typeof ChargeComponentSchema>;

export const InvoiceLineSchema = z.object({
  line_id: z.string().optional(),
  description: z.string().min(1),
  quantity: z.number().nullable().optional(),
  unit_price_minor: z.number().int().nullable().optional(),
  amount_minor: z.number().int(),
  tax_minor: z.number().int().nullable().optional(),
  frequency: FrequencySchema.nullable().optional(),
  tax_treatment: TaxTreatmentSchema.nullable().optional(),
  matched_component_id: z.string().nullable().optional(),
  evidence: z.array(EvidenceSchema).default([]),
});
export type InvoiceLineDto = z.infer<typeof InvoiceLineSchema>;

// ---- document extractions ---------------------------------------------------

export const ContractExtractionSchema = z.object({
  document_id: z.string(),
  document_type: z.literal('contract'),
  vendor: extractedField(z.string()),
  contract_reference: extractedField(z.string()),
  effective_date: extractedField(IsoDateSchema),
  term_months: extractedField(z.number().int().positive()),
  expiration_date: extractedField(IsoDateSchema),
  billing_frequency: extractedField(FrequencySchema),
  tax_treatment: extractedField(TaxTreatmentSchema),
  charge_components: z.array(ChargeComponentSchema),
  payment_terms: extractedField(z.string()),
  auto_renewal: extractedField(z.boolean()),
  renewal_term_months: extractedField(z.number().int().positive()),
  notice_period: extractedField(NoticePeriodSchema),
  notice_method: extractedField(z.string()),
  escalation: extractedField(EscalationTermsSchema),
  termination: extractedField(TerminationTermsSchema),
});
export type ContractExtraction = z.infer<typeof ContractExtractionSchema>;

export const InvoiceExtractionSchema = z.object({
  document_id: z.string(),
  document_type: z.literal('invoice'),
  invoice_number: extractedField(z.string()),
  vendor: extractedField(z.string()),
  invoice_date: extractedField(IsoDateSchema),
  billing_period_start: extractedField(IsoDateSchema),
  billing_period_end: extractedField(IsoDateSchema),
  due_date: extractedField(IsoDateSchema),
  contract_reference: extractedField(z.string()),
  currency: extractedField(CurrencySchema),
  tax_treatment: extractedField(TaxTreatmentSchema),
  line_items: z.array(InvoiceLineSchema),
  subtotal: extractedField(z.number().int()),
  tax: extractedField(z.number().int()),
  total: extractedField(z.number().int()),
});
export type InvoiceExtraction = z.infer<typeof InvoiceExtractionSchema>;

export const RenewalNoticeExtractionSchema = z.object({
  document_id: z.string(),
  document_type: z.literal('renewal_notice'),
  vendor: extractedField(z.string()),
  referenced_contract: extractedField(z.string()),
  renewal_date: extractedField(IsoDateSchema),
  new_term_months: extractedField(z.number().int().positive()),
  new_price_minor: extractedField(z.number().int()),
  currency: extractedField(CurrencySchema),
  notice_date: extractedField(IsoDateSchema),
  response_deadline: extractedField(IsoDateSchema),
  cancellation_instructions: extractedField(z.string()),
});
export type RenewalNoticeExtraction = z.infer<typeof RenewalNoticeExtractionSchema>;

export const AnyExtractionSchema = z.discriminatedUnion('document_type', [
  ContractExtractionSchema,
  InvoiceExtractionSchema,
  RenewalNoticeExtractionSchema,
]);
export type AnyExtraction = z.infer<typeof AnyExtractionSchema>;

// ---- findings ---------------------------------------------------------------

export const RiskLevelSchema = z.enum(['High', 'Medium', 'Low', 'Needs review', 'Informational']);
export type RiskLevelSchemaT = z.infer<typeof RiskLevelSchema>;

export const VerificationStatusSchema = z.enum([
  'Verified difference',
  'Potential',
  'Not comparable',
  'Informational',
  'Needs review',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const FindingTypeSchema = z.enum([
  'Billing discrepancy',
  'Unverified additional charge',
  'Escalation variance',
  'Potential duplicate invoice',
  'Renewal / notice deadline',
  'Escalation clause (forecast)',
  'Exit constraint',
  'Missing or conflicting terms',
  'Not comparable item',
]);
export type FindingType = z.infer<typeof FindingTypeSchema>;

export const ImpactBucketSchema = z.enum(['Recoverable', 'Avoidable', 'Commitment at risk']);
export type ImpactBucket = z.infer<typeof ImpactBucketSchema>;

export const LifecycleStatusSchema = z.enum([
  'New',
  'In review',
  'Confirmed',
  'Raised with vendor',
  'Resolved',
  'Dismissed',
]);
export type LifecycleStatus = z.infer<typeof LifecycleStatusSchema>;

export const FindingCategorySchema = z.enum(['Billing', 'Deadline', 'Insight', 'Data quality']);

export const CalculationSchema = z.object({
  inputs: z.record(z.union([z.string(), z.number()])),
  formula: z.string(),
  result_minor: z.number().int().nullable(),
  assumptions: z.array(z.string()),
});
export type Calculation = z.infer<typeof CalculationSchema>;

export const FindingSchema = z.object({
  finding_id: z.string(),
  organization_id: z.string().optional(),
  vendor_id: z.string(),
  category: FindingCategorySchema,
  type: FindingTypeSchema,
  risk_level: RiskLevelSchema,
  verification_status: VerificationStatusSchema,
  description: z.string(),
  contract_id: z.string().optional(),
  invoice_id: z.string().optional(),
  notice_id: z.string().optional(),
  document_ids: z.array(z.string()).default([]),
  evidence_ids: z.array(z.string()).default([]),
  evidence_quotes: z.array(EvidenceSchema).optional(),
  calculation: CalculationSchema,
  amount_minor: z.number().int().nullable(),
  currency: CurrencySchema,
  impact_bucket: ImpactBucketSchema.nullable(),
  run_rate_annual_minor: z.number().int().nullable().optional(),
  run_rate_key: z.string().nullable().optional(),
  rule_version: z.string(),
  lifecycle_status: LifecycleStatusSchema,
  dismissal_reason: z.string().nullable().optional(),
  recovered_amount_minor: z.number().int().nullable().optional(),
  notice_deadline: IsoDateSchema.nullable().optional(),
  reminder_date: IsoDateSchema.nullable().optional(),
  days_remaining: z.number().int().nullable().optional(),
  notice_method: z.string().nullable().optional(),
  commitment_value_minor: z.number().int().nullable().optional(),
  related_invoice_ids: z.array(z.string()).optional(),
});
export type FindingSchemaT = z.infer<typeof FindingSchema>;
