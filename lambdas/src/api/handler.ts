/**
 * ContractLeak API Lambda (single right-sized handler, routed by routeKey).
 * organization_id always comes from the JWT (auth.ts) — never from the body.
 */
import crypto from 'node:crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { z } from 'zod';
import {
  DEFAULT_RISK_THRESHOLDS,
  formatINR,
  summarizeImpact,
  type FindingRecord,
  type VerificationStatus,
} from '@contractleak/core';
import { assertOrgAccess, getOrganizationId, getUserId, HttpError } from '../shared/auth.js';
import {
  deleteItem,
  getItem,
  keys,
  putItem,
  queryByPk,
} from '../shared/ddb.js';
import { errorToResponse, jsonResponse, parseJsonBody, routeOf } from '../shared/http.js';
import { envOr, type ApiEvent } from '../shared/types.js';

const s3 = new S3Client({});
const sfn = new SFNClient({});

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);

type Item = Record<string, any>;

function stripKeys<T extends Item>(item: T): Omit<T, 'PK' | 'SK'> {
  const { PK: _pk, SK: _sk, ...rest } = item;
  return rest;
}

function nowIso(): string {
  return new Date().toISOString();
}

function audit(orgId: string, userId: string, action: string, entity: string, entityId: string): Promise<void> {
  return putItem({
    ...keys.audit(orgId, `${nowIso()}#${crypto.randomUUID().slice(0, 8)}`),
    entity_type: 'AuditLog',
    organization_id: orgId,
    user_id: userId,
    action,
    entity,
    entity_id: entityId,
    timestamp: nowIso(),
  });
}

async function startExecution(stateMachineArn: string | undefined, namePrefix: string, input: unknown): Promise<string | null> {
  if (!stateMachineArn) return null;
  try {
    const out = await sfn.send(
      new StartExecutionCommand({
        stateMachineArn,
        name: `${namePrefix}-${crypto.randomUUID().slice(0, 12)}`,
        input: JSON.stringify(input),
      }),
    );
    return out.executionArn ?? null;
  } catch (err) {
    console.error('Failed to start state machine execution', err);
    return null;
  }
}

async function findFinding(orgId: string, findingId: string): Promise<Item | null> {
  const items = await queryByPk<Item>(keys.orgPk(orgId), keys.findingPrefix);
  return items.find((i) => i.finding_id === findingId) ?? null;
}

// ---- critical-field confirmation helpers (FR-04) ----------------------------

const CONFIDENCE_THRESHOLD_DEFAULT = 0.9;

interface FieldLike {
  value: unknown;
  status: string;
  confidence: number;
  evidence?: Array<{ verified?: boolean }>;
}

function isFieldLike(v: unknown): v is FieldLike {
  return !!v && typeof v === 'object' && 'value' in (v as object) && 'status' in (v as object);
}

function criticalEntries(docType: string, extraction: Item): Array<{ name: string; field: FieldLike }> {
  const fields: Item = extraction?.fields ?? extraction ?? {};
  const entries: Array<{ name: string; field: FieldLike }> = [];
  const add = (name: string, v: unknown) => {
    if (isFieldLike(v)) entries.push({ name, field: v });
  };
  if (docType === 'contract') {
    for (const key of [
      'billing_frequency',
      'tax_treatment',
      'effective_date',
      'expiration_date',
      'auto_renewal',
      'notice_period',
    ]) {
      add(key, fields[key]);
    }
    for (const comp of (extraction.charge_components ?? extraction.components ?? []) as Item[]) {
      entries.push({
        name: `charge_component:${comp.component_id ?? comp.name}`,
        field: {
          value: comp,
          status: 'extracted',
          confidence: comp.confidence ?? 1,
          evidence: comp.evidence ?? [],
        },
      });
    }
  } else if (docType === 'invoice') {
    for (const key of [
      'invoice_number',
      'invoice_date',
      'billing_period_start',
      'billing_period_end',
      'subtotal',
      'tax',
      'total',
      'currency',
    ]) {
      add(key, fields[key]);
    }
    for (const line of (fields.line_items ?? []) as Item[]) {
      entries.push({
        name: `line_item:${line.line_id ?? line.description}`,
        field: { value: line, status: 'extracted', confidence: 1, evidence: line.evidence ?? [] },
      });
    }
  } else {
    for (const key of ['referenced_contract', 'renewal_date', 'new_term_months', 'new_price_minor', 'currency']) {
      add(key, fields[key]);
    }
  }
  return entries;
}

function fieldNeedsResolution(field: FieldLike, threshold: number): string | null {
  if (field.status === 'unknown') return null; // explicitly left unknown is allowed
  if (field.confidence < threshold) return 'low confidence';
  const ev = field.evidence ?? [];
  if (field.status === 'extracted' && (ev.length === 0 || ev.some((e) => e.verified === false))) {
    return 'evidence not verified';
  }
  return null;
}

// ---- route handlers ---------------------------------------------------------

async function presign(orgId: string, event: ApiEvent) {
  const Body = z.object({
    filename: z.string().min(1).max(255),
    size: z.number().int().positive(),
    contentType: z.string().min(3),
    sha256: z.string().regex(/^[a-fA-F0-9]{64}$/, 'sha256 must be 64 hex characters'),
    documentType: z.enum(['contract', 'invoice', 'renewal_notice']),
    vendorId: z.string().nullable().optional(),
  });
  const parsed = Body.safeParse(parseJsonBody(event));
  if (!parsed.success) {
    throw new HttpError(400, `Invalid upload request: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  const body = parsed.data;
  if (body.size > MAX_UPLOAD_BYTES) throw new HttpError(400, 'File exceeds the 10 MB limit.');
  const contentType = body.contentType.toLowerCase();
  if (!ALLOWED_TYPES.has(contentType)) {
    throw new HttpError(400, 'Only PDF, PNG and JPEG documents are accepted.');
  }
  const sha = body.sha256.toLowerCase();
  const existing = await getItem<Item>(`ORG#${orgId}`, `DOC#${sha}`);
  if (existing) {
    return jsonResponse(200, {
      duplicate: true,
      documentId: existing.document_id,
      processingStatus: existing.processing_status,
      message: 'This file is already uploaded — it was not reprocessed.',
    });
  }
  const safeName = body.filename.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  const bucket = envOr('DOCUMENTS_BUCKET', '');
  if (!bucket) throw new HttpError(500, 'Documents bucket is not configured.');
  const s3Key = `orgs/${orgId}/documents/${body.documentType}/${sha}/${safeName}`;
  const uploadUrl = await getSignedUrl(
    s3,
    new PutObjectCommand({ Bucket: bucket, Key: s3Key, ContentType: contentType }),
    { expiresIn: 300 },
  );
  const userId = getUserId(event);
  await putItem({
    ...keys.doc(orgId, sha),
    entity_type: 'Document',
    organization_id: orgId,
    document_id: sha,
    sha256: sha,
    gsi2pk: sha,
    gsi2sk: orgId,
    vendor_id: body.vendorId ?? null,
    document_type: body.documentType,
    filename: body.filename,
    content_type: contentType,
    size_bytes: body.size,
    s3_key: s3Key,
    processing_status: 'Uploaded',
    review_status: 'Pending',
    uploaded_by: userId,
    created_at: nowIso(),
  });
  return jsonResponse(201, { duplicate: false, documentId: sha, uploadUrl, s3Key, expiresIn: 300 });
}

async function completeDocument(orgId: string, documentId: string, event: ApiEvent) {
  const userId = getUserId(event);
  const doc = await getItem<Item>(`ORG#${orgId}`, `DOC#${documentId.toLowerCase()}`);
  // Document PK uses toLowerCase; guard against alternate casing
  const document = doc ?? (await getItem<Item>(`ORG#${orgId}`, `DOC#${documentId}`));
  if (!document) throw new HttpError(404, 'Document not found.');
  assertOrgAccess(document.organization_id, orgId, 'completeDocument');
  if (document.processing_status !== 'Uploaded') {
    return jsonResponse(200, {
      documentId: document.document_id,
      processingStatus: document.processing_status,
      message: 'Document was already submitted for processing.',
    });
  }
  await putItem({ ...document, processing_status: 'Extracting', updated_at: nowIso() });
  const executionArn = await startExecution(process.env.STATE_MACHINE_ARN, 'process', {
    documentId: document.document_id,
    organizationId: orgId,
    s3Key: document.s3_key,
    documentType: document.document_type,
    filename: document.filename,
    requestedBy: userId,
  });
  await audit(orgId, userId, 'document.complete', 'Document', document.document_id);
  return jsonResponse(202, {
    documentId: document.document_id,
    processingStatus: 'Extracting',
    executionArn,
  });
}

async function listDocuments(orgId: string) {
  const items = await queryByPk<Item>(keys.orgPk(orgId), keys.docPrefix);
  const documents = items
    .filter((d) => d.entity_type === 'Document')
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((d) => ({
      document_id: d.document_id,
      document_type: d.document_type,
      filename: d.filename,
      vendor_id: d.vendor_id,
      page_count: d.page_count ?? null,
      processing_status: d.processing_status,
      review_status: d.review_status ?? null,
      critical_fields_confirmed: d.critical_fields_confirmed ?? false,
      error_info: d.error_info ?? null,
      created_at: d.created_at,
    }));
  return jsonResponse(200, { documents });
}

async function getDocument(orgId: string, documentId: string) {
  const doc = await getItem<Item>(keys.orgPk(orgId), `DOC#${documentId.toLowerCase()}`) ??
    (await getItem<Item>(keys.orgPk(orgId), `DOC#${documentId}`));
  if (!doc) throw new HttpError(404, 'Document not found.');
  assertOrgAccess(doc.organization_id, orgId, 'getDocument');
  return jsonResponse(200, { document: stripKeys(doc) });
}

async function confirmDocument(orgId: string, documentId: string, event: ApiEvent) {
  const userId = getUserId(event);
  const doc = (await getItem<Item>(keys.orgPk(orgId), `DOC#${documentId.toLowerCase()}`)) ??
    (await getItem<Item>(keys.orgPk(orgId), `DOC#${documentId}`));
  if (!doc) throw new HttpError(404, 'Document not found.');
  assertOrgAccess(doc.organization_id, orgId, 'confirmDocument');

  const Body = z.object({
    acceptAll: z.boolean().optional(),
    leaveUnknown: z.array(z.string()).optional(),
    corrections: z
      .array(
        z.object({
          entity: z.literal('contract').or(z.literal('invoice')).or(z.literal('renewal_notice')),
          field: z.string(),
          oldValue: z.unknown().optional(),
          newValue: z.unknown(),
        }),
      )
      .optional(),
  });
  const parsed = Body.safeParse(parseJsonBody(event));
  if (!parsed.success) throw new HttpError(400, 'Invalid confirmation payload.');
  const body = parsed.data;

  const extraction = doc.extraction as Item | undefined;
  if (!extraction) throw new HttpError(409, 'Document has not been extracted yet.');

  const threshold = Number(process.env.CONFIRM_CONFIDENCE_THRESHOLD ?? CONFIDENCE_THRESHOLD_DEFAULT);
  const corrections = body.corrections ?? [];

  // Apply user corrections (versioned rows) to the extraction fields.
  for (const c of corrections) {
    const target = (extraction.fields ?? extraction) as Item;
    const existing = target[c.field];
    if (existing !== undefined) {
      const oldValue = isFieldLike(existing) ? existing.value : existing;
      target[c.field] = {
        value: c.newValue,
        status: 'extracted',
        confidence: 1,
        evidence: isFieldLike(existing) ? existing.evidence ?? [] : [],
        corrected_by_user: true,
      };
      await putItem({
        ...keys.fieldCorrection(orgId, crypto.randomUUID()),
        entity_type: 'FieldCorrection',
        organization_id: orgId,
        correction_id: crypto.randomUUID(),
        entity: c.entity,
        entity_id: doc.entity_id ?? doc.document_id,
        field: c.field,
        old_value: oldValue ?? null,
        new_value: c.newValue,
        user_id: userId,
        timestamp: nowIso(),
      });
    }
  }

  const unresolved: string[] = [];
  if (body.acceptAll) {
    for (const entry of criticalEntries(doc.document_type, extraction)) {
      if (body.leaveUnknown?.includes(entry.name)) continue;
      const issue = fieldNeedsResolution(entry.field, threshold);
      if (issue) unresolved.push(`${entry.name} (${issue})`);
    }
    if (unresolved.length > 0) {
      return jsonResponse(409, {
        error: 'Some critical fields need review or corrections before Accept all.',
        unresolved,
      });
    }
  }

  const confirmed = body.acceptAll === true || corrections.length > 0;
  if (!confirmed) throw new HttpError(400, 'Nothing to confirm: provide acceptAll or corrections.');

  const updatedDoc: Item = {
    ...doc,
    extraction,
    review_status: 'Confirmed',
    critical_fields_confirmed: true,
    processing_status: 'Confirmed',
    confirmed_by: userId,
    confirmed_at: nowIso(),
    updated_at: nowIso(),
  };
  await putItem(updatedDoc);

  // Mirror confirmation flags on the domain entity written by persist.
  const domainType = doc.domain_entity_type as string | undefined;
  if (doc.entity_id && domainType) {
    const entity = await getItem<Item>(keys.orgPk(orgId), `${domainType}#${doc.entity_id}`);
    if (entity) {
      assertOrgAccess(entity.organization_id, orgId, 'confirmDocument.entity');
      await putItem({
        ...entity,
        critical_fields_confirmed: true,
        review_status: 'Confirmed',
        updated_at: nowIso(),
      });
    }
  }

  await audit(orgId, userId, 'document.confirm', 'Document', doc.document_id);
  const analysisArn = await startExecution(process.env.ANALYSIS_STATE_MACHINE_ARN, 'analyze', {
    organizationId: orgId,
    trigger: 'document_confirmed',
    documentId: doc.document_id,
  });
  return jsonResponse(200, {
    documentId: doc.document_id,
    review_status: 'Confirmed',
    critical_fields_confirmed: true,
    analysisExecutionArn: analysisArn,
  });
}

async function matchInvoice(orgId: string, invoiceId: string, event: ApiEvent) {
  const userId = getUserId(event);
  const invoice = await getItem<Item>(keys.orgPk(orgId), `INVOICE#${invoiceId}`);
  if (!invoice) throw new HttpError(404, 'Invoice not found.');
  assertOrgAccess(invoice.organization_id, orgId, 'matchInvoice');
  const Body = z.object({ contractId: z.string().min(1) });
  const parsed = Body.safeParse(parseJsonBody(event));
  if (!parsed.success) throw new HttpError(400, 'contractId is required.');
  const contract = await getItem<Item>(keys.orgPk(orgId), `CONTRACT#${parsed.data.contractId}`);
  if (!contract) throw new HttpError(404, 'Contract not found.');
  assertOrgAccess(contract.organization_id, orgId, 'matchInvoice.contract');
  if (contract.vendor_id !== invoice.vendor_id) {
    throw new HttpError(400, 'Invoice vendor does not match the selected contract vendor.');
  }
  const updated: Item = {
    ...invoice,
    contract_id: contract.contract_id,
    confirmed_by: userId,
    confirmed_at: nowIso(),
    updated_at: nowIso(),
  };
  await putItem(updated);
  await audit(orgId, userId, 'invoice.match', 'Invoice', invoiceId);
  const analysisArn = await startExecution(process.env.ANALYSIS_STATE_MACHINE_ARN, 'analyze', {
    organizationId: orgId,
    trigger: 'invoice_matched',
    invoiceId,
  });
  return jsonResponse(200, {
    invoice_id: invoiceId,
    contract_id: contract.contract_id,
    confirmed_by: userId,
    analysisExecutionArn: analysisArn,
  });
}

async function listFindings(orgId: string, event: ApiEvent) {
  const q = event.queryStringParameters ?? {};
  const items = await queryByPk<Item>(keys.orgPk(orgId), keys.findingPrefix);
  let findings = items.map(stripKeys);
  if (q.risk) findings = findings.filter((f) => f.risk_level === q.risk);
  if (q.status) findings = findings.filter((f) => f.lifecycle_status === q.status);
  if (q.vendor) findings = findings.filter((f) => f.vendor_id === q.vendor);
  if (q.type) findings = findings.filter((f) => f.type === q.type);
  const riskOrder: Record<string, number> = { High: 0, Medium: 1, Low: 2, 'Needs review': 3, Informational: 4 };
  findings.sort((a, b) => {
    const r = (riskOrder[a.risk_level] ?? 9) - (riskOrder[b.risk_level] ?? 9);
    if (r !== 0) return r;
    return Math.abs(b.amount_minor ?? 0) - Math.abs(a.amount_minor ?? 0);
  });
  return jsonResponse(200, { findings });
}

async function getFinding(orgId: string, findingId: string) {
  const item = await findFinding(orgId, findingId);
  if (!item) throw new HttpError(404, 'Finding not found.');
  assertOrgAccess(item.organization_id, orgId, 'getFinding');
  const evidence = await queryByPk<Item>(keys.evidencePk(findingId), 'EVIDENCE#');
  return jsonResponse(200, {
    finding: stripKeys(item),
    evidence: evidence.map((e) => ({
      evidence_id: e.evidence_id,
      document_id: e.document_id,
      page: e.page,
      quote: e.quote,
      verified: e.verified ?? true,
      bounding_box: e.bounding_box ?? null,
    })),
  });
}

const ACTION_TO_STATUS = {
  start_review: 'In review',
  confirm: 'Confirmed',
  raise: 'Raised with vendor',
  resolve: 'Resolved',
  dismiss: 'Dismissed',
} as const;

const ALLOWED_FROM: Record<string, string[]> = {
  'In review': ['New', 'In review', 'Confirmed'],
  Confirmed: ['New', 'In review', 'Confirmed'],
  'Raised with vendor': ['Confirmed'],
  Resolved: ['Confirmed', 'Raised with vendor'],
  Dismissed: ['New', 'In review', 'Confirmed', 'Raised with vendor'],
};

async function lifecycleFinding(orgId: string, findingId: string, event: ApiEvent) {
  const userId = getUserId(event);
  const item = await findFinding(orgId, findingId);
  if (!item) throw new HttpError(404, 'Finding not found.');
  assertOrgAccess(item.organization_id, orgId, 'lifecycleFinding');
  const Body = z.object({
    action: z.enum(['start_review', 'confirm', 'raise', 'resolve', 'dismiss']),
    reason: z.string().max(500).optional(),
    recoveredAmountMinor: z.number().int().nonnegative().optional(),
  });
  const parsed = Body.safeParse(parseJsonBody(event));
  if (!parsed.success) throw new HttpError(400, 'Invalid lifecycle action.');
  const { action, reason, recoveredAmountMinor } = parsed.data;
  const newStatus = ACTION_TO_STATUS[action];
  const currentStatus = String(item.lifecycle_status ?? 'New');
  if (!ALLOWED_FROM[newStatus]?.includes(currentStatus)) {
    throw new HttpError(409, `Cannot move finding from "${currentStatus}" to "${newStatus}".`);
  }
  if (newStatus === 'Dismissed' && (!reason || reason.trim() === '')) {
    throw new HttpError(400, 'A dismissal reason is required.');
  }
  const updated: Item = {
    ...item,
    lifecycle_status: newStatus,
    dismissal_reason: newStatus === 'Dismissed' ? reason : item.dismissal_reason ?? null,
    recovered_amount_minor:
      newStatus === 'Resolved' ? recoveredAmountMinor ?? item.recovered_amount_minor ?? null : item.recovered_amount_minor ?? null,
    updated_at: nowIso(),
  };
  // Move item to the new SK (risk#status#id) and delete the old key.
  const oldPk = item.PK as string;
  const oldSk = item.SK as string;
  const { PK: _p, SK: _s, ...plain } = updated;
  const newKey = keys.finding(orgId, String(item.risk_level), newStatus, findingId);
  await putItem({ ...plain, ...newKey });
  if (oldPk !== newKey.PK || oldSk !== newKey.SK) await deleteItem(oldPk, oldSk);

  const eventId = crypto.randomUUID();
  await putItem({
    ...keys.findingEvent(findingId, `${nowIso()}#${eventId}`),
    entity_type: 'FindingEvent',
    finding_id: findingId,
    organization_id: orgId,
    status_change: { from: currentStatus, to: newStatus },
    reason: reason ?? null,
    recovered_amount_minor: recoveredAmountMinor ?? null,
    user_id: userId,
    timestamp: nowIso(),
  });
  await audit(orgId, userId, `finding.${action}`, 'Finding', findingId);
  return jsonResponse(200, { finding: stripKeys({ ...plain, ...newKey }) });
}

async function dashboard(orgId: string) {
  const [findingItems, contractItems, documentItems, invoiceItems, auditItems] = await Promise.all([
    queryByPk<Item>(keys.orgPk(orgId), keys.findingPrefix),
    queryByPk<Item>(keys.orgPk(orgId), 'CONTRACT#'),
    queryByPk<Item>(keys.orgPk(orgId), keys.docPrefix),
    queryByPk<Item>(keys.orgPk(orgId), 'INVOICE#'),
    queryByPk<Item>(keys.orgPk(orgId), 'AUDIT#'),
  ]);
  const findings = findingItems.map(stripKeys);
  const contracts = contractItems;
  const documents = documentItems.filter((d) => d.entity_type === 'Document');
  const invoices = invoiceItems;

  const openFindings = findings.filter((f) => !['Resolved', 'Dismissed'].includes(f.lifecycle_status));
  const actionable = openFindings.filter(
    (f) =>
      ['Verified difference', 'Potential'].includes(f.verification_status) &&
      ['High', 'Medium', 'Low'].includes(f.risk_level) &&
      !['Escalation clause (forecast)', 'Exit constraint', 'Missing or conflicting terms'].includes(f.type),
  );

  const deadlineFindings = findings.filter((f) => f.type === 'Renewal / notice deadline');
  const deadlineContractIds = new Set(deadlineFindings.map((f) => f.contract_id));
  const commitmentInputs = contracts.map((c) => ({
    contract_id: String(c.contract_id),
    decision: (c.decision ?? 'undecided') as 'keep' | 'renegotiate' | 'cancel' | 'undecided',
    renewal_value_minor: deadlineContractIds.has(c.contract_id)
      ? (c.renewal_value_minor as number | null) ?? null
      : null,
  }));
  const impact = summarizeImpact(findings as never, commitmentInputs);

  const openByRisk = { High: 0, Medium: 0, Low: 0, 'Needs review': 0 };
  for (const f of openFindings) {
    if (f.risk_level in openByRisk) openByRisk[f.risk_level as keyof typeof openByRisk] += 1;
  }
  const deadlinesNext30 = deadlineFindings.filter(
    (f) => typeof f.days_remaining === 'number' && f.days_remaining >= 0 && f.days_remaining <= 30,
  ).length;

  const riskWeight: Record<string, number> = { High: 3, Medium: 2, Low: 1 };
  const needsAttention = actionable
    .slice()
    .sort((a, b) => {
      const aw = (riskWeight[a.risk_level] ?? 0) * 1e12 + Math.abs(a.amount_minor ?? 0);
      const bw = (riskWeight[b.risk_level] ?? 0) * 1e12 + Math.abs(b.amount_minor ?? 0);
      return bw - aw;
    })
    .slice(0, 10)
    .map((f) => ({
      finding_id: f.finding_id,
      title: f.type,
      risk_level: f.risk_level,
      verification_status: f.verification_status,
      amount_minor: f.amount_minor,
      amount_display: f.amount_minor != null ? formatINR(f.amount_minor, ) : null,
      contract_id: f.contract_id ?? null,
      invoice_id: f.invoice_id ?? null,
      notice_deadline: f.notice_deadline ?? null,
      days_remaining: f.days_remaining ?? null,
    }));

  const renewalTimeline = deadlineFindings
    .slice()
    .sort((a, b) => String(a.notice_deadline ?? '').localeCompare(String(b.notice_deadline ?? '')))
    .map((f) => ({
      finding_id: f.finding_id,
      contract_id: f.contract_id,
      vendor_id: f.vendor_id,
      notice_deadline: f.notice_deadline,
      reminder_date: f.reminder_date,
      days_remaining: f.days_remaining,
      risk_level: f.risk_level,
      notice_method: f.notice_method ?? null,
      commitment_value_minor: f.commitment_value_minor ?? null,
    }));

  const billing = actionable.filter((f) => f.category === 'Billing');
  const byVendor = new Map<string, { vendor_id: string; total_minor: number; findings: number }>();
  for (const f of billing) {
    const entry = byVendor.get(f.vendor_id) ?? { vendor_id: f.vendor_id, total_minor: 0, findings: 0 };
    entry.total_minor += Math.max(0, f.amount_minor ?? 0);
    entry.findings += 1;
    byVendor.set(f.vendor_id, entry);
  }
  const discrepanciesByVendor = [...byVendor.values()].sort((a, b) => b.total_minor - a.total_minor);

  const statusCounts: Record<string, number> = {};
  for (const d of documents) {
    const s = String(d.processing_status ?? 'Unknown');
    statusCounts[s] = (statusCounts[s] ?? 0) + 1;
  }
  const contractVendors = new Set(contracts.map((c) => c.vendor_id));
  const invoiceVendors = new Set(invoices.map((i) => i.vendor_id));

  const recentActivity = auditItems
    .slice()
    .sort((a, b) => String(b.SK).localeCompare(String(a.SK)))
    .slice(0, 10)
    .map((a) => ({
      action: a.action,
      entity: a.entity,
      entity_id: a.entity_id,
      user_id: a.user_id,
      timestamp: a.timestamp,
    }));

  return jsonResponse(200, {
    as_of: process.env.DEMO_AS_OF ?? new Date().toISOString().slice(0, 10),
    headline: {
      potential_savings_minor: impact.potential_savings_minor,
      buckets: impact.buckets,
      renewal_commitments_90d_minor: impact.renewal_commitments_90d_minor,
      notice_deadlines_next_30_days: deadlinesNext30,
      open_findings_by_risk: openByRisk,
    },
    impact,
    needs_attention: needsAttention,
    renewal_timeline: renewalTimeline,
    discrepancies_by_vendor: discrepanciesByVendor,
    contracts_table: contracts.map((c) => ({
      contract_id: c.contract_id,
      vendor_id: c.vendor_id,
      contract_reference: c.contract_reference ?? null,
      effective_date: c.effective_date ?? null,
      expiration_date: c.expiration_date ?? null,
      auto_renewal: c.auto_renewal ?? null,
      notice_period: c.notice_period ?? null,
      decision: c.decision ?? 'undecided',
      critical_fields_confirmed: c.critical_fields_confirmed ?? false,
      renewal_value_minor: c.renewal_value_minor ?? null,
    })),
    savings_summary: impact,
    coverage: {
      documents_processed: (statusCounts['Analyzed'] ?? 0) + (statusCounts['Confirmed'] ?? 0),
      awaiting_review: statusCounts['Needs review'] ?? 0,
      failed: statusCounts['Failed'] ?? 0,
      documents_by_status: statusCounts,
      vendors_with_contracts_no_invoices: [...contractVendors].filter((v) => !invoiceVendors.has(v)),
      vendors_with_invoices_no_contracts: [...invoiceVendors].filter((v) => !contractVendors.has(v)),
    },
    recent_activity: recentActivity,
    thresholds: DEFAULT_RISK_THRESHOLDS,
  });
}

// ---- entrypoint -------------------------------------------------------------

export const handler = async (event: ApiEvent) => {
  try {
    const orgId = await getOrganizationId(event);
    const route = routeOf(event);
    const params = event.pathParameters ?? {};

    switch (route) {
      case 'POST /documents/presign':
        return await presign(orgId, event);
      case 'POST /documents/{documentId}/complete':
        return await completeDocument(orgId, params.documentId ?? '', event);
      case 'GET /documents':
        return await listDocuments(orgId);
      case 'GET /documents/{documentId}':
        return await getDocument(orgId, params.documentId ?? '');
      case 'PUT /documents/{documentId}/confirm':
        return await confirmDocument(orgId, params.documentId ?? '', event);
      case 'POST /invoices/{invoiceId}/match':
        return await matchInvoice(orgId, params.invoiceId ?? '', event);
      case 'GET /findings':
        return await listFindings(orgId, event);
      case 'GET /findings/{findingId}':
        return await getFinding(orgId, params.findingId ?? '');
      case 'POST /findings/{findingId}/lifecycle':
        return await lifecycleFinding(orgId, params.findingId ?? '', event);
      case 'GET /dashboard':
        return await dashboard(orgId);
      default:
        throw new HttpError(404, `Route not found: ${route}`);
    }
  } catch (err) {
    return errorToResponse(err);
  }
};

// Type-only sanity reference for core FindingRecord compatibility
export type _Check = Pick<FindingRecord, 'finding_id' | 'verification_status'> & {
  verification_status: VerificationStatus;
};
