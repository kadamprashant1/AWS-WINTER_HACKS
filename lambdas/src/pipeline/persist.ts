/**
 * Processing step 5 — Persist (FR-03): writes ExtractionRun, domain entity
 * (Contract / Invoice / RenewalNotice), evidence-bearing fields and sets the
 * document status to Needs review. Idempotent (deterministic entity ids).
 */
import {
  annualize,
  computeNoticeDeadline,
  inferFrequencyFromPeriod,
  resolveVendor,
  stableId,
  toMinor,
  toSafeNumber,
  type EvidenceRef,
} from '@contractleak/core';
import { getItem, keys, putItem, queryByPk } from '../shared/ddb.js';
import type { VerifyOutput } from './verify-evidence.js';

type Item = Record<string, any>;

function fv(field: any): any {
  return field && typeof field === 'object' && 'value' in field ? field.value : null;
}

function evidenceRefs(docId: string, evidence: any[] | undefined, prefix: string): EvidenceRef[] {
  return (evidence ?? []).map((ev, i) => ({
    evidence_id: `ev_${docId}_p${ev?.page ?? 1}_${prefix}_${i}`,
    document_id: docId,
    page: Number(ev?.page ?? 1),
    quote: String(ev?.quote ?? ''),
    ...(ev?.verified === false ? { verified: false } : {}),
  })) as EvidenceRef[];
}

function collectAllEvidence(extraction: Item, docId: string): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  const seen = new Set<string>();
  function visit(value: unknown, path: string): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => visit(item, `${path}[${i}]`));
      return;
    }
    const obj = value as Item;
    if (Array.isArray(obj.evidence)) {
      for (const ref of evidenceRefs(docId, obj.evidence, path || 'ev')) {
        if (ref.quote && !seen.has(ref.evidence_id)) {
          seen.add(ref.evidence_id);
          refs.push(ref);
        }
      }
    }
    for (const [key, child] of Object.entries(obj)) {
      if (key === 'evidence' || key === 'value') continue;
      visit(child, path ? `${path}.${key}` : key);
    }
  }
  for (const [key, value] of Object.entries(extraction)) {
    if (key === 'document_id' || key === 'document_type') continue;
    visit(value, key);
  }
  return refs;
}

async function resolveVendorId(orgId: string, docVendorId: string | null, extractedName: string | null): Promise<string | null> {
  if (docVendorId) return docVendorId;
  if (!extractedName) return null;
  const vendors = await queryByPk<Item>(keys.orgPk(orgId), 'VENDOR#');
  const resolution = resolveVendor(
    extractedName,
    vendors.map((v) => ({
      vendor_id: String(v.vendor_id),
      display_name: String(v.display_name ?? v.name ?? ''),
      aliases: Array.isArray(v.aliases) ? (v.aliases as string[]) : [],
    })),
  );
  return resolution.status === 'matched' ? resolution.vendor_id : null;
}

function annualContractValueMinor(components: Item[]): number | null {
  let total = 0;
  let found = false;
  for (const c of components) {
    if (c.type !== 'recurring' || c.amount_minor == null) continue;
    const annual = annualize(toMinor(c.amount_minor), c.frequency);
    if (annual == null) continue;
    total += toSafeNumber(annual);
    found = true;
  }
  return found ? total : null;
}

export const handler = async (event: VerifyOutput) => {
  const { organizationId, documentId, documentType, extraction } = event;
  const now = new Date().toISOString();
  const docKey = keys.doc(organizationId, documentId);
  const doc = (await getItem<Item>(docKey.PK, docKey.SK)) ?? {};

  let entityType = 'Contract';
  let entityId = '';
  let entityItem: Item | null = null;

  if (documentType === 'contract') {
    entityType = 'Contract';
    entityId = stableId('ct', organizationId, documentId);
    const comps: Item[] = (Array.isArray(extraction.charge_components) ? extraction.charge_components : []).map(
      (c: Item, i: number) => ({
        component_id: c.component_id ?? `comp_${i + 1}`,
        name: String(c.name ?? ''),
        type: c.type ?? 'recurring',
        amount_minor: c.amount_minor ?? null,
        currency: c.currency ?? 'INR',
        frequency: c.frequency ?? 'monthly',
        tax_treatment: c.tax_treatment ?? 'unknown',
        unit: c.unit ?? null,
        evidence: evidenceRefs(documentId, c.evidence, `comp${i}`),
      }),
    );
    const np = fv(extraction.notice_period);
    const vendorId = await resolveVendorId(organizationId, doc.vendor_id ?? null, fv(extraction.vendor));
    const expiration = fv(extraction.expiration_date);
    const noticeAmbiguous = np?.ambiguous === true || fv(extraction.notice_clause_ambiguous) === true;
    let deadline: string | null = null;
    try {
      deadline = computeNoticeDeadline(
        {
          expiration_date: expiration,
          effective_date: fv(extraction.effective_date),
          term_months: fv(extraction.term_months),
          expiration_derived: (extraction.expiration_date as any)?.status === 'derived',
          auto_renewal: fv(extraction.auto_renewal),
          renewal_term_months: fv(extraction.renewal_term_months),
          notice_period_value: np?.value ?? null,
          notice_period_unit: np?.unit ?? null,
          notice_period_day_type: np?.day_type ?? null,
          notice_period_reference_point: np?.reference_point ?? null,
          notice_method: fv(extraction.notice_method),
          notice_ambiguous: noticeAmbiguous,
        },
        '2000-01-01',
      ).contractual_deadline;
    } catch {
      deadline = null;
    }
    entityItem = {
      ...keys.entity(organizationId, 'CONTRACT', entityId),
      entity_type: 'Contract',
      entity_id: entityId,
      contract_id: entityId,
      organization_id: organizationId,
      vendor_id: vendorId,
      document_id: documentId,
      contract_reference: fv(extraction.contract_reference),
      effective_date: fv(extraction.effective_date),
      term_months: fv(extraction.term_months),
      expiration_date: expiration,
      expiration_derived: (extraction.expiration_date as any)?.status === 'derived',
      renewal_date: null,
      currency: comps[0]?.currency ?? 'INR',
      charge_components: comps,
      billing_frequency: fv(extraction.billing_frequency),
      tax_treatment: fv(extraction.tax_treatment) ?? 'unknown',
      payment_terms: fv(extraction.payment_terms),
      auto_renewal: fv(extraction.auto_renewal) ?? null,
      renewal_term_months: fv(extraction.renewal_term_months),
      notice_period: np,
      notice_method: fv(extraction.notice_method),
      notice_ambiguous: noticeAmbiguous,
      escalation: fv(extraction.escalation),
      termination: fv(extraction.termination),
      critical_fields_confirmed: false,
      review_status: 'Needs review',
      decision: 'undecided',
      renewal_value_minor: annualContractValueMinor(comps),
      gsi3pk: `CONTRACT_DEADLINE#${deadline ?? expiration ?? 'UNKNOWN'}`,
      gsi3sk: entityId,
      evidence: collectAllEvidence(extraction, documentId),
      created_at: now,
      updated_at: now,
    };
  } else if (documentType === 'invoice') {
    entityType = 'Invoice';
    entityId = stableId('inv', organizationId, documentId);
    const lineItems: Item[] = Array.isArray(extraction.line_items) ? extraction.line_items : [];
    const periodStart = fv(extraction.billing_period_start);
    const periodEnd = fv(extraction.billing_period_end);
    const inferredFrequency = inferFrequencyFromPeriod(periodStart, periodEnd);
    const lines = lineItems.map((li: Item, i: number) => ({
      line_id: li.line_id ?? stableId('line', entityId, i),
      description: String(li.description ?? ''),
      quantity: li.quantity ?? null,
      unit_price_minor: li.unit_price_minor ?? null,
      amount_minor: li.amount_minor ?? 0,
      tax_minor: li.tax_minor ?? null,
      frequency: li.frequency ?? inferredFrequency ?? null,
      tax_treatment: li.tax_treatment ?? fv(extraction.tax_treatment) ?? null,
      evidence: evidenceRefs(documentId, li.evidence, `line${i}`),
    }));
    const vendorId = await resolveVendorId(organizationId, doc.vendor_id ?? null, fv(extraction.vendor));
    const taxMinor = fv(extraction.tax) ?? 0;
    entityItem = {
      ...keys.entity(organizationId, 'INVOICE', entityId),
      entity_type: 'Invoice',
      entity_id: entityId,
      invoice_id: entityId,
      organization_id: organizationId,
      vendor_id: vendorId,
      document_id: documentId,
      invoice_number: fv(extraction.invoice_number),
      invoice_date: fv(extraction.invoice_date),
      period_start: periodStart,
      period_end: periodEnd,
      due_date: fv(extraction.due_date),
      currency: fv(extraction.currency) ?? 'INR',
      subtotal_minor: fv(extraction.subtotal) ?? 0,
      tax_minor: taxMinor,
      total_minor: fv(extraction.total) ?? 0,
      tax_treatment: fv(extraction.tax_treatment) ?? (Number(taxMinor) > 0 ? 'exclusive' : 'unknown'),
      billing_frequency: inferredFrequency,
      lines,
      contract_reference: fv(extraction.contract_reference),
      contract_id: null,
      payment_status: 'unknown',
      sha256: doc.sha256 ?? documentId,
      critical_fields_confirmed: false,
      review_status: 'Needs review',
      gsi4pk: `INV#${vendorId ?? 'unassigned'}`,
      gsi4sk: `${periodStart ?? 'UNKNOWN'}#${entityId}`,
      evidence: collectAllEvidence(extraction, documentId),
      created_at: now,
      updated_at: now,
    };
  } else {
    entityType = 'RenewalNotice';
    entityId = stableId('rn', organizationId, documentId);
    const vendorId = await resolveVendorId(organizationId, doc.vendor_id ?? null, fv(extraction.vendor));
    entityItem = {
      ...keys.entity(organizationId, 'RENEWAL_NOTICE', entityId),
      entity_type: 'RenewalNotice',
      entity_id: entityId,
      notice_id: entityId,
      organization_id: organizationId,
      vendor_id: vendorId,
      document_id: documentId,
      referenced_contract: fv(extraction.referenced_contract),
      contract_id: null,
      renewal_date: fv(extraction.renewal_date),
      new_term_months: fv(extraction.new_term_months),
      new_price_minor: fv(extraction.new_price_minor),
      currency: fv(extraction.currency) ?? 'INR',
      notice_date: fv(extraction.notice_date),
      response_deadline: fv(extraction.response_deadline),
      cancellation_instructions: fv(extraction.cancellation_instructions),
      critical_fields_confirmed: false,
      review_status: 'Needs review',
      evidence: collectAllEvidence(extraction, documentId),
      created_at: now,
      updated_at: now,
    };
  }

  if (entityItem) await putItem(entityItem);

  await putItem({
    ...keys.extractionRun(organizationId, event.runId),
    entity_type: 'ExtractionRun',
    run_id: event.runId,
    document_id: documentId,
    organization_id: organizationId,
    model_id: event.modelId,
    prompt_version: event.promptVersion,
    raw_output_s3_key: event.rawOutputS3Key,
    verification: event.verification,
    created_at: now,
  });

  await putItem({
    ...doc,
    organization_id: organizationId,
    document_id: documentId,
    entity_type: 'Document',
    processing_status: 'Needs review',
    review_status: 'Needs review',
    critical_fields_confirmed: false,
    domain_entity_type: entityType,
    entity_id: entityId,
    extraction,
    verification: event.verification,
    extraction_run_id: event.runId,
    page_count: event.pageCount,
    updated_at: now,
  });

  return {
    documentId,
    organizationId,
    documentType,
    entityType,
    entityId,
    processingStatus: 'Needs review',
    verification: event.verification,
  };
};
