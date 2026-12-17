/**
 * Replay builder: produces replay/demo.json from the real deterministic engine
 * over the golden dataset. The web app's demo mode and scripts/seed-sample.ts
 * both read this payload. Production replays should replace it with stored
 * real pipeline outputs (see docs/architecture.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { formatINR } from '@contractleak/core';
import { loadDataset, ROOT } from './lib/load-dataset.js';

const ds = loadDataset();
const now = new Date().toISOString();

const vendorName = new Map<string, string>(ds.vendors.map((v: any) => [v.vendor_id, v.display_name]));
const docById = new Map(ds.docs.map((d: any) => [d.document_id, d]));

const findingsWithUi = ds.findings.map((f) => ({
  ...f,
  vendor_name: vendorName.get(f.vendor_id) ?? f.vendor_id,
  amount_display: f.amount_minor != null ? formatINR(f.amount_minor) : null,
  documents: f.document_ids.map((id) => {
    const d = docById.get(id) as any;
    return {
      document_id: id,
      document_type: d?.gt?.document_type ?? null,
      filename: d?.file ? path.basename(d.file) : null,
      vendor_name: vendorName.get(d?.gt?.vendor_id) ?? null,
    };
  }),
}));

const contractExtractions: Record<string, unknown> = {};
for (const doc of ds.docs) {
  if ((doc.gt as any).document_type === 'contract') {
    contractExtractions[doc.document_id] = {
      document_id: doc.document_id,
      contract_reference: (doc.gt as any).contract_reference,
      fields: (doc.gt as any).fields,
      charge_components: (doc.gt as any).charge_components,
    };
  }
}

const deadlineFindings = ds.findings.filter((f) => f.type === 'Renewal / notice deadline');
const openFindings = ds.findings.filter((f) => !['Resolved', 'Dismissed'].includes(f.lifecycle_status));

const payload = {
  generated_at: now,
  source:
    'Deterministic replay built by scripts/replay.ts from dataset/ground_truth + @contractleak/core (synthetic). For staged demos this must be replaced with stored real pipeline outputs.',
  organization: {
    organization_id: ds.manifest.organization.organization_id,
    name: ds.manifest.organization.name,
  },
  as_of: ds.settings.as_of,
  vendors: ds.vendors,
  documents: ds.docs.map((d: any) => ({
    document_id: d.document_id,
    document_type: (d.gt as any).document_type,
    filename: path.basename(d.file),
    vendor_id: (d.gt as any).vendor_id,
    vendor_name: vendorName.get((d.gt as any).vendor_id) ?? null,
    entity_id: (d.gt as any).entity_id,
    processing_status: 'Needs review',
    review_status: 'Needs review',
    critical_fields_confirmed: (d.gt as any).document_type === 'contract' || (d.gt as any).document_type === 'invoice',
    page_count: 1,
    scenario: (d.gt as any).scenario ?? null,
    hard_case: (d.gt as any).hard_case ?? null,
  })),
  contracts: ds.contracts.map((c) => ({
    contract_id: c.contract_id,
    vendor_id: c.vendor_id,
    vendor_name: vendorName.get(c.vendor_id) ?? c.vendor_id,
    contract_reference: c.contract_reference,
    effective_date: c.effective_date,
    expiration_date: c.expiration_date,
    auto_renewal: c.auto_renewal,
    notice_period: c.notice_period,
    notice_method: c.notice_method,
    decision: c.decision ?? 'undecided',
    critical_fields_confirmed: c.critical_fields_confirmed,
    renewal_value_minor: ds.annualContractValue(c),
    charge_components: c.charge_components.map((comp) => ({
      component_id: comp.component_id,
      name: comp.name,
      type: comp.type,
      amount_minor: comp.amount_minor,
      currency: comp.currency,
      frequency: comp.frequency,
      tax_treatment: comp.tax_treatment,
    })),
    escalation: c.escalation ?? null,
    termination: c.termination ?? null,
  })),
  invoices: ds.invoices.map((i) => ({
    invoice_id: i.invoice_id,
    vendor_id: i.vendor_id,
    vendor_name: vendorName.get(i.vendor_id) ?? i.vendor_id,
    invoice_number: i.invoice_number,
    invoice_date: i.invoice_date,
    period_start: i.period_start,
    period_end: i.period_end,
    currency: i.currency,
    subtotal_minor: i.subtotal_minor,
    tax_minor: i.tax_minor,
    total_minor: i.total_minor,
    contract_id: i.contract_id ?? null,
    payment_status: i.payment_status,
  })),
  renewal_notices: ds.notices.map((n) => ({
    notice_id: n.notice_id,
    vendor_id: n.vendor_id,
    vendor_name: vendorName.get(n.vendor_id) ?? n.vendor_id,
    referenced_contract: n.referenced_contract,
    renewal_date: n.renewal_date,
    new_term_months: n.new_term_months,
    new_price_minor: n.new_price_minor,
    currency: n.currency,
  })),
  contract_extractions: contractExtractions,
  findings: findingsWithUi,
  dashboard: {
    as_of: ds.settings.as_of,
    headline: {
      potential_savings_minor: ds.impact.potential_savings_minor,
      buckets: ds.impact.buckets,
      renewal_commitments_90d_minor: ds.impact.renewal_commitments_90d_minor,
      notice_deadlines_next_30_days: deadlineFindings.filter(
        (f) => typeof f.days_remaining === 'number' && f.days_remaining >= 0 && f.days_remaining <= 30,
      ).length,
      open_findings_by_risk: {
        High: openFindings.filter((f) => f.risk_level === 'High').length,
        Medium: openFindings.filter((f) => f.risk_level === 'Medium').length,
        Low: openFindings.filter((f) => f.risk_level === 'Low').length,
        'Needs review': openFindings.filter((f) => f.risk_level === 'Needs review').length,
      },
    },
    impact: ds.impact,
    needs_attention: openFindings
      .filter((f) => ['High', 'Medium', 'Low'].includes(f.risk_level) && ['Verified difference', 'Potential'].includes(f.verification_status))
      .sort((a, b) => {
        const rw: Record<string, number> = { High: 3, Medium: 2, Low: 1 };
        return (rw[b.risk_level] ?? 0) * 1e12 + Math.abs(b.amount_minor ?? 0) - ((rw[a.risk_level] ?? 0) * 1e12 + Math.abs(a.amount_minor ?? 0));
      })
      .map((f) => ({
        finding_id: f.finding_id,
        type: f.type,
        risk_level: f.risk_level,
        verification_status: f.verification_status,
        amount_minor: f.amount_minor,
        amount_display: f.amount_minor != null ? formatINR(f.amount_minor) : null,
        vendor_name: vendorName.get(f.vendor_id) ?? f.vendor_id,
        notice_deadline: f.notice_deadline ?? null,
        days_remaining: f.days_remaining ?? null,
      })),
    renewal_timeline: deadlineFindings
      .slice()
      .sort((a, b) => String(a.notice_deadline ?? '').localeCompare(String(b.notice_deadline ?? '')))
      .map((f) => ({
        finding_id: f.finding_id,
        contract_id: f.contract_id,
        vendor_name: vendorName.get(f.vendor_id) ?? f.vendor_id,
        notice_deadline: f.notice_deadline,
        reminder_date: f.reminder_date,
        days_remaining: f.days_remaining,
        risk_level: f.risk_level,
        notice_method: f.notice_method ?? null,
        commitment_value_minor: f.commitment_value_minor ?? null,
      })),
    discrepancies_by_vendor: (() => {
      const map = new Map<string, { vendor_id: string; vendor_name: string; total_minor: number; findings: number }>();
      for (const f of openFindings) {
        if (f.category !== 'Billing') continue;
        if (!['Verified difference', 'Potential'].includes(f.verification_status)) continue;
        const e = map.get(f.vendor_id) ?? {
          vendor_id: f.vendor_id,
          vendor_name: vendorName.get(f.vendor_id) ?? f.vendor_id,
          total_minor: 0,
          findings: 0,
        };
        e.total_minor += Math.max(0, f.amount_minor ?? 0);
        e.findings += 1;
        map.set(f.vendor_id, e);
      }
      return [...map.values()].sort((a, b) => b.total_minor - a.total_minor);
    })(),
    coverage: {
      documents_processed: ds.docs.length,
      awaiting_review: 0,
      failed: 0,
      vendors_with_contracts_no_invoices: [...new Set(ds.contracts.map((c) => c.vendor_id))].filter(
        (v) => !ds.invoices.some((i) => i.vendor_id === v),
      ),
      vendors_with_invoices_no_contracts: [...new Set(ds.invoices.map((i) => i.vendor_id))].filter(
        (v) => !ds.contracts.some((c) => c.vendor_id === v),
      ),
    },
    recent_activity: [],
  },
};

const replayDir = path.join(ROOT, 'replay');
fs.mkdirSync(replayDir, { recursive: true });
const outFile = path.join(replayDir, 'demo.json');
fs.writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');

// Also publish into the Vite app's public folder for standalone demo mode.
const publicDir = path.join(ROOT, 'web', 'public');
fs.mkdirSync(publicDir, { recursive: true });
fs.writeFileSync(path.join(publicDir, 'demo-data.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');

console.log(
  `Replay written: ${path.relative(ROOT, outFile)} — ${payload.findings.length} findings, ` +
    `potential savings ${formatINR(ds.impact.potential_savings_minor)}, run-rate ${formatINR(ds.impact.run_rate_annual_minor)}`,
);
console.log('Copied to web/public/demo-data.json for standalone demo mode.');
