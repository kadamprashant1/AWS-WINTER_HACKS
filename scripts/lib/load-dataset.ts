/**
 * Loads the deterministic synthetic golden dataset (ground truth = confirmed
 * inputs) and runs the real @contractleak/core reconciliation engine over it.
 * Shared by scripts/replay.ts (demo/replay payload) and seed-sample.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  annualize,
  runReconciliation,
  summarizeImpact,
  toMinor,
  type ConfirmedContract,
  type ConfirmedInvoice,
  type ConfirmedRenewalNotice,
  type EvidenceRef,
  type FindingRecord,
  type ReconcileSettings,
} from '@contractleak/core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const DATASET = path.join(ROOT, 'dataset');
export const GT_DIR = path.join(DATASET, 'ground_truth');

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;
const val = (field: any): any =>
  field && typeof field === 'object' && 'value' in field ? field.value : (field ?? null);

function refs(docId: string, quotes: any[] | undefined, prefix: string): EvidenceRef[] {
  return (quotes ?? [])
    .filter((q) => q && q.quote)
    .map((q, i) => ({
      evidence_id: `ev_${docId}_p${q.page ?? 1}_${prefix}_${i}`,
      document_id: docId,
      page: Number(q.page ?? 1),
      quote: String(q.quote),
    }));
}

function fieldRefs(doc: any): EvidenceRef[] {
  const out: EvidenceRef[] = [];
  for (const [key, field] of Object.entries(doc.fields ?? {})) {
    if (field && typeof field === 'object' && Array.isArray((field as any).evidence)) {
      out.push(...refs(doc.document_id, (field as any).evidence, key));
    }
  }
  return out;
}

export interface LoadedDataset {
  manifest: any;
  expected: any;
  docs: any[];
  vendors: any[];
  contracts: ConfirmedContract[];
  invoices: ConfirmedInvoice[];
  notices: ConfirmedRenewalNotice[];
  settings: ReconcileSettings;
  findings: FindingRecord[];
  impact: ReturnType<typeof summarizeImpact>;
  meta: ReturnType<typeof runReconciliation>['meta'];
  annualContractValue: (c: ConfirmedContract) => number | null;
}

export function loadDataset(): LoadedDataset {
  const manifest = readJson<any>(path.join(GT_DIR, 'manifest.json'));
  const expected = readJson<any>(path.join(GT_DIR, 'expected_findings.json'));
  const docs = manifest.documents.map((d: any) => ({
    ...d,
    gt: readJson<any>(path.join(GT_DIR, `${d.document_id}.json`)),
  }));

  const contracts: ConfirmedContract[] = docs
    .filter((d: any) => d.gt.document_type === 'contract')
    .map(({ gt }: any) => {
      const f = gt.fields;
      const np = val(f.notice_period);
      const esc = val(f.escalation);
      const term = val(f.termination);
      const comps = (gt.charge_components ?? []).map((c: any) => ({
        component_id: c.component_id,
        name: c.name,
        type: c.type,
        amount_minor: c.amount_minor,
        currency: c.currency,
        frequency: c.frequency,
        tax_treatment: c.tax_treatment,
        unit: c.unit ?? null,
        evidence: refs(gt.document_id, c.evidence, c.component_id),
      }));
      return {
        contract_id: gt.entity_id,
        organization_id: manifest.organization.organization_id,
        vendor_id: gt.vendor_id,
        document_id: gt.document_id,
        contract_reference: gt.contract_reference ?? val(f.contract_reference),
        effective_date: val(f.effective_date),
        term_months: val(f.term_months),
        expiration_date: val(f.expiration_date),
        expiration_derived: f.expiration_date?.status === 'derived',
        currency: comps[0]?.currency ?? 'INR',
        charge_components: comps,
        auto_renewal: val(f.auto_renewal),
        renewal_term_months: val(f.renewal_term_months),
        notice_period: np
          ? {
              value: np.value,
              unit: np.unit,
              day_type: np.day_type,
              reference_point: np.reference_point,
              ambiguous: np.ambiguous === true,
              method: np.method ?? null,
            }
          : null,
        notice_method: val(f.notice_method),
        notice_ambiguous: val(f.notice_clause_ambiguous) === true,
        escalation: esc
          ? {
              type: esc.type,
              rate_percent: esc.rate_percent ?? null,
              frequency: esc.frequency ?? null,
              compounding: esc.compounding ?? null,
              cap_percent: esc.cap_percent ?? null,
              floor_percent: esc.floor_percent ?? null,
              trigger: esc.trigger ?? null,
            }
          : null,
        termination: term
          ? {
              termination_for_convenience: term.termination_for_convenience ?? null,
              lock_in_months: term.lock_in_months ?? null,
              early_termination_fee_text: term.early_termination_fee_text ?? null,
              earliest_exit_date: term.earliest_exit_date ?? null,
              minimum_commitment_text: term.minimum_commitment_text ?? null,
            }
          : null,
        critical_fields_confirmed: gt.review?.critical_fields_confirmed !== false,
        decision: gt.decision ?? 'undecided',
        evidence: [...fieldRefs(gt), ...comps.flatMap((c: any) => c.evidence ?? [])],
      } as ConfirmedContract;
    });

  const invoices: ConfirmedInvoice[] = docs
    .filter((d: any) => d.gt.document_type === 'invoice')
    .map(({ gt }: any) => {
      const f = gt.fields;
      const lines = (Array.isArray(f.line_items) ? f.line_items : []).map((line: any, idx: number) => ({
        line_id: String(line.line_id ?? `line_${idx}`),
        description: String(line.description ?? ''),
        amount_minor: Number(line.amount_minor ?? 0),
        tax_minor: line.tax_minor == null ? null : Number(line.tax_minor),
        quantity: line.quantity == null ? null : Number(line.quantity),
        unit_price_minor: line.unit_price_minor == null ? null : Number(line.unit_price_minor),
        frequency: line.frequency ?? null,
        tax_treatment: line.tax_treatment ?? null,
        evidence: refs(gt.document_id, line.evidence, String(line.line_id ?? idx)),
      }));
      return {
        invoice_id: gt.entity_id,
        organization_id: manifest.organization.organization_id,
        vendor_id: gt.vendor_id,
        document_id: gt.document_id,
        invoice_number: String(val(f.invoice_number) ?? ''),
        invoice_date: String(val(f.invoice_date) ?? ''),
        period_start: String(val(f.billing_period_start) ?? ''),
        period_end: String(val(f.billing_period_end) ?? ''),
        currency: String(val(f.currency) ?? 'INR'),
        subtotal_minor: Number(val(f.subtotal) ?? 0),
        tax_minor: Number(val(f.tax) ?? 0),
        total_minor: Number(val(f.total) ?? 0),
        tax_treatment: val(f.tax_treatment) ?? null,
        lines,
        contract_id: gt.linked_contract_id ?? null,
        contract_reference: val(f.contract_reference),
        payment_status: gt.payment_status ?? 'unknown',
        sha256: gt.sha256,
        critical_fields_confirmed: true,
        evidence: [...fieldRefs(gt), ...lines.flatMap((l: any) => l.evidence ?? [])],
      } as ConfirmedInvoice;
    });

  const notices: ConfirmedRenewalNotice[] = docs
    .filter((d: any) => d.gt.document_type === 'renewal_notice')
    .map(({ gt }: any) => {
      const f = gt.fields;
      return {
        notice_id: gt.entity_id,
        document_id: gt.document_id,
        vendor_id: gt.vendor_id,
        contract_id: gt.linked_contract_id ?? null,
        referenced_contract: val(f.referenced_contract),
        renewal_date: String(val(f.renewal_date) ?? ''),
        new_term_months: val(f.new_term_months),
        new_price_minor: Number(val(f.new_price_minor) ?? 0),
        currency: String(val(f.currency) ?? 'INR'),
        notice_date: val(f.notice_date),
        response_deadline: val(f.response_deadline),
        critical_fields_confirmed: true,
        evidence: fieldRefs(gt),
      } as ConfirmedRenewalNotice;
    });

  const settings: ReconcileSettings = {
    as_of: manifest.organization.settings.as_of,
    thresholds: manifest.organization.settings.thresholds,
    reminder_offset_days: manifest.organization.settings.reminder_offset_days,
  };

  const result = runReconciliation({
    contracts,
    invoices,
    renewal_notices: notices,
    settings,
    organization_id: manifest.organization.organization_id,
  });

  const annualContractValue = (c: ConfirmedContract): number | null => {
    let total = 0;
    let found = false;
    for (const comp of c.charge_components) {
      if (comp.type !== 'recurring' || comp.amount_minor == null) continue;
      const annual = annualize(toMinor(comp.amount_minor), comp.frequency);
      if (annual == null) continue;
      total += Number(annual);
      found = true;
    }
    return found ? total : null;
  };
  const deadlineContractIds = new Set(
    result.findings.filter((f) => f.type === 'Renewal / notice deadline').map((f) => f.contract_id),
  );
  const impact = summarizeImpact(
    result.findings,
    contracts.map((c) => ({
      contract_id: c.contract_id,
      decision: c.decision ?? 'undecided',
      renewal_value_minor: deadlineContractIds.has(c.contract_id) ? annualContractValue(c) : null,
    })),
  );

  return {
    manifest,
    expected,
    docs,
    vendors: manifest.vendors,
    contracts,
    invoices,
    notices,
    settings,
    findings: result.findings,
    impact,
    meta: result.meta,
    annualContractValue,
  };
}
