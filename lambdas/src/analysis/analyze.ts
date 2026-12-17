/**
 * Analysis workflow — pure reconciliation over confirmed data, then persist
 * findings (deterministic ids, idempotent) + evidence rows. Optionally adds
 * Bedrock explanations constrained to computed numbers.
 */
import {
  runReconciliation,
  summarizeImpact,
  type ConfirmedContract,
  type ConfirmedInvoice,
  type ConfirmedRenewalNotice,
  type EvidenceRef,
  type FindingRecord,
} from '@contractleak/core';
import { deleteItem, getItem, keys, putItem, queryByPk } from '../shared/ddb.js';

type Item = Record<string, any>;

function toConfirmedContract(org: string, c: Item): ConfirmedContract {
  return {
    contract_id: c.contract_id,
    organization_id: org,
    vendor_id: c.vendor_id,
    document_id: c.document_id,
    contract_reference: c.contract_reference ?? null,
    effective_date: c.effective_date ?? null,
    term_months: c.term_months ?? null,
    expiration_date: c.expiration_date ?? null,
    expiration_derived: c.expiration_derived === true,
    renewal_date: c.renewal_date ?? null,
    currency: c.currency ?? 'INR',
    charge_components: (c.charge_components ?? []).map((comp: Item) => ({
      component_id: comp.component_id,
      name: comp.name,
      type: comp.type,
      amount_minor: comp.amount_minor ?? null,
      currency: comp.currency ?? 'INR',
      frequency: comp.frequency,
      tax_treatment: comp.tax_treatment ?? 'unknown',
      unit: comp.unit ?? null,
      evidence: comp.evidence ?? [],
    })),
    auto_renewal: c.auto_renewal ?? null,
    renewal_term_months: c.renewal_term_months ?? null,
    notice_period: c.notice_period ?? null,
    notice_method: c.notice_method ?? null,
    notice_ambiguous: c.notice_ambiguous === true,
    escalation: c.escalation ?? null,
    termination: c.termination ?? null,
    critical_fields_confirmed: c.critical_fields_confirmed === true,
    decision: c.decision ?? 'undecided',
    renewal_value_minor: c.renewal_value_minor ?? null,
    payment_terms: c.payment_terms ?? null,
    evidence: (c.evidence ?? []) as EvidenceRef[],
  };
}

function toConfirmedInvoice(org: string, i: Item): ConfirmedInvoice {
  return {
    invoice_id: i.invoice_id,
    organization_id: org,
    vendor_id: i.vendor_id,
    document_id: i.document_id,
    invoice_number: i.invoice_number ?? '',
    invoice_date: i.invoice_date ?? '',
    period_start: i.period_start ?? '',
    period_end: i.period_end ?? '',
    currency: i.currency ?? 'INR',
    subtotal_minor: i.subtotal_minor ?? 0,
    tax_minor: i.tax_minor ?? 0,
    total_minor: i.total_minor ?? 0,
    tax_treatment: i.tax_treatment ?? null,
    billing_frequency: i.billing_frequency ?? null,
    lines: (i.lines ?? []).map((line: Item) => ({
      line_id: line.line_id,
      description: line.description ?? '',
      amount_minor: line.amount_minor ?? 0,
      tax_minor: line.tax_minor ?? null,
      quantity: line.quantity ?? null,
      unit_price_minor: line.unit_price_minor ?? null,
      frequency: line.frequency ?? null,
      tax_treatment: line.tax_treatment ?? null,
      matched_component_id: line.matched_component_id ?? null,
      evidence: (line.evidence ?? []) as EvidenceRef[],
    })),
    contract_id: i.contract_id ?? null,
    contract_reference: i.contract_reference ?? null,
    po_reference: i.po_reference ?? null,
    payment_status: i.payment_status ?? 'unknown',
    sha256: i.sha256 ?? null,
    critical_fields_confirmed: i.critical_fields_confirmed === true,
    evidence: (i.evidence ?? []) as EvidenceRef[],
  };
}

function toConfirmedNotice(org: string, n: Item): ConfirmedRenewalNotice {
  return {
    notice_id: n.notice_id,
    document_id: n.document_id,
    vendor_id: n.vendor_id,
    contract_id: n.contract_id ?? null,
    referenced_contract: n.referenced_contract ?? null,
    renewal_date: n.renewal_date ?? '',
    new_term_months: n.new_term_months ?? null,
    new_price_minor: n.new_price_minor ?? 0,
    currency: n.currency ?? 'INR',
    notice_date: n.notice_date ?? null,
    response_deadline: n.response_deadline ?? null,
    critical_fields_confirmed: n.critical_fields_confirmed !== false,
    evidence: (n.evidence ?? []) as EvidenceRef[],
  };
}

async function replaceFindingEvidence(org: string, finding: FindingRecord): Promise<void> {
  const existing = await queryByPk<Item>(keys.evidencePk(finding.finding_id), 'EVIDENCE#');
  for (const ev of existing) await deleteItem(ev.PK, ev.SK);
  for (const ev of finding.evidence_quotes ?? []) {
    await putItem({
      PK: keys.evidencePk(finding.finding_id),
      SK: keys.evidenceSk(ev.evidence_id),
      entity_type: 'Evidence',
      organization_id: org,
      finding_id: finding.finding_id,
      evidence_id: ev.evidence_id,
      document_id: ev.document_id,
      page: ev.page,
      quote: ev.quote,
      verified: true,
    });
  }
}

export const handler = async (event: { organizationId?: string; trigger?: string }) => {
  const org = event.organizationId;
  if (!org) throw new Error('analyze: organizationId is required');

  const [contractItems, invoiceItems, noticeItems, existingFindings, documentItems, settingsItem] =
    await Promise.all([
      queryByPk<Item>(keys.orgPk(org), 'CONTRACT#'),
      queryByPk<Item>(keys.orgPk(org), 'INVOICE#'),
      queryByPk<Item>(keys.orgPk(org), 'RENEWAL_NOTICE#'),
      queryByPk<Item>(keys.orgPk(org), keys.findingPrefix),
      queryByPk<Item>(keys.orgPk(org), keys.docPrefix),
      getItem<Item>(keys.orgPk(org), 'SETTINGS'),
    ]);

  const contracts = contractItems.filter((c) => c.vendor_id).map((c) => toConfirmedContract(org, c));
  const invoices = invoiceItems.filter((i) => i.vendor_id).map((i) => toConfirmedInvoice(org, i));
  const notices = noticeItems.filter((n) => n.vendor_id).map((n) => toConfirmedNotice(org, n));
  const asOf =
    settingsItem?.as_of ?? process.env.DEMO_AS_OF ?? new Date().toISOString().slice(0, 10);

  const result = runReconciliation({
    contracts,
    invoices,
    renewal_notices: notices,
    settings: {
      as_of: asOf,
      ...(settingsItem?.thresholds ? { thresholds: settingsItem.thresholds } : {}),
      ...(settingsItem?.reminder_offset_days ? { reminder_offset_days: settingsItem.reminder_offset_days } : {}),
    },
    organization_id: org,
  });

  const existingById = new Map(existingFindings.map((f) => [String(f.finding_id), f]));
  const now = new Date().toISOString();
  const newIds = new Set<string>();

  for (const finding of result.findings) {
    newIds.add(finding.finding_id);
    const existing = existingById.get(finding.finding_id);
    const lifecycle = String(existing?.lifecycle_status ?? 'New');
    const { evidence_quotes, ...plain } = finding;
    const item: Item = {
      ...plain,
      ...keys.finding(org, finding.risk_level, lifecycle, finding.finding_id),
      entity_type: 'Finding',
      organization_id: org,
      lifecycle_status: lifecycle,
      dismissal_reason: existing?.dismissal_reason ?? null,
      recovered_amount_minor: existing?.recovered_amount_minor ?? null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    await putItem(item);
    await replaceFindingEvidence(org, finding);
  }

  // Remove obsolete findings that were never acted on (lifecycle New).
  for (const old of existingFindings) {
    if (newIds.has(String(old.finding_id))) continue;
    if (String(old.lifecycle_status) !== 'New') continue;
    if (old.verification_status === 'Informational' && old.type === 'Exit constraint') {
      // still stale if absent from new outputs; delete
    }
    await deleteItem(old.PK, old.SK);
    const ev = await queryByPk<Item>(keys.evidencePk(String(old.finding_id)), 'EVIDENCE#');
    for (const e of ev) await deleteItem(e.PK, e.SK);
  }

  // Mark confirmed documents as Analyzed.
  for (const doc of documentItems) {
    if (doc.entity_type === 'Document' && doc.processing_status === 'Confirmed') {
      await putItem({ ...doc, processing_status: 'Analyzed', updated_at: now });
    }
  }

  const deadlineContractIds = new Set(
    result.findings.filter((f) => f.type === 'Renewal / notice deadline').map((f) => f.contract_id),
  );
  const commitmentInputs = contracts.map((c) => ({
    contract_id: c.contract_id,
    decision: c.decision ?? 'undecided',
    renewal_value_minor: deadlineContractIds.has(c.contract_id)
      ? (c.renewal_value_minor as number | null) ?? null
      : null,
  }));
  const impact = summarizeImpact(result.findings, commitmentInputs);

  return {
    organizationId: org,
    as_of: asOf,
    trigger: event.trigger ?? 'manual',
    findings_count: result.findings.length,
    meta: result.meta,
    impact,
  };
};
