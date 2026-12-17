/**
 * ContractLeak evaluation harness (build-order §5.1).
 *
 * Hard gates (exit non-zero on failure):
 *   - unit tests 100% (unless --skip-tests)
 *   - recall 100% on seeded actionable issues
 *   - precision ≥ 90% on surfaced actionable findings
 *   - 0 actionable findings on clean-control documents
 *   - evidence-verification rate 100%
 *   - reconciliation idempotency (identical findings on re-run)
 *   - expected impact buckets match the golden dataset
 *   - AI extraction accuracy gates (critical ≥95%, other ≥85%) when extraction
 *     runs exist under dataset/extraction_runs/ (or --require-extraction)
 *
 * Reports AI-extraction quality and reconciliation correctness separately.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  annualize,
  formatINR,
  runReconciliation,
  summarizeImpact,
  toMinor,
  type ConfirmedContract,
  type ConfirmedInvoice,
  type ConfirmedRenewalNotice,
  type EvidenceRef,
  type FindingRecord,
  type ReconcileSettings,
  type VerificationStatus,
} from '@contractleak/core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATASET = path.join(ROOT, 'dataset');
const GT_DIR = path.join(DATASET, 'ground_truth');

const args = new Set(process.argv.slice(2));
const SKIP_TESTS = args.has('--skip-tests');
const REQUIRE_EXTRACTION = args.has('--require-extraction');

// ---------------------------------------------------------------------------
// tiny helpers
// ---------------------------------------------------------------------------

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

interface GtField {
  value: unknown;
  status: string;
  confidence: number;
  evidence?: Array<{ page: number; quote: string }>;
}

interface GtDoc {
  document_id: string;
  document_type: 'contract' | 'invoice' | 'renewal_notice';
  entity_id: string;
  vendor_id: string;
  file: string;
  text_file: string;
  sha256: string;
  scenario?: string;
  hard_case?: string | null;
  fields: Record<string, unknown>;
  // contract-only
  contract_reference?: string;
  review?: { critical_fields_confirmed: boolean; review_status: string };
  decision?: 'keep' | 'renegotiate' | 'cancel' | 'undecided';
  charge_components?: Array<{
    component_id: string;
    name: string;
    type: string;
    amount_minor: number | null;
    currency: string;
    frequency: string;
    tax_treatment: string;
    unit?: string | null;
    confidence?: number;
    evidence?: Array<{ page: number; quote: string }>;
  }>;
  // invoice-only
  payment_status?: 'paid' | 'unpaid' | 'unknown';
  linked_contract_id?: string | null;
  link_note?: string | null;
  prompt_injection?: boolean;
  // renewal-only
  hard_case_note?: string;
}

function val<T = unknown>(field: unknown): T | null {
  if (field && typeof field === 'object' && 'value' in (field as Record<string, unknown>)) {
    return (field as GtField).value as T | null;
  }
  return (field as T) ?? null;
}

function evRefs(doc: GtDoc, quotes: Array<{ page: number; quote: string } | undefined> | undefined, prefix: string): EvidenceRef[] {
  const refs: EvidenceRef[] = [];
  (quotes ?? []).forEach((q, idx) => {
    if (!q || !q.quote) return;
    refs.push({
      evidence_id: `ev_${doc.document_id}_${q.page}_${prefix}_${idx}`,
      document_id: doc.document_id,
      page: q.page,
      quote: q.quote,
    });
  });
  return refs;
}

function collectFieldEvidence(doc: GtDoc): EvidenceRef[] {
  const all: EvidenceRef[] = [];
  Object.entries(doc.fields).forEach(([key, field]) => {
    if (field && typeof field === 'object' && 'evidence' in (field as Record<string, unknown>)) {
      all.push(...evRefs(doc, (field as GtField).evidence, key));
    }
  });
  return all;
}

// ---------------------------------------------------------------------------
// 1. load golden dataset
// ---------------------------------------------------------------------------

const manifest = readJson<{
  organization: {
    organization_id: string;
    name: string;
    settings: { as_of: string; reminder_offset_days: number; thresholds: Record<string, number> };
  };
  documents: Array<{ document_id: string; document_type: string; entity_id: string; file: string; sha256: string }>;
  clean_control_document_ids: string[];
  hard_cases: Record<string, string[]>;
}>(path.join(GT_DIR, 'manifest.json'));

const expected = readJson<{
  seeded_actionable: Array<Record<string, unknown> & { key: string; type: string }>;
  review_items_not_comparable: Array<Record<string, unknown>>;
  data_quality: Array<Record<string, unknown>>;
  informational_insights: Array<Record<string, unknown>>;
  clean_control_document_ids: string[];
  expected_impact: Record<string, number>;
  expected_counts: Record<string, number>;
}>(path.join(GT_DIR, 'expected_findings.json'));

const docs = manifest.documents.map((d) => ({
  ...d,
  gt: readJson<GtDoc>(path.join(GT_DIR, `${d.document_id}.json`)),
}));
const docById = new Map(docs.map((d) => [d.document_id, d]));

const contractDocs = docs.filter((d) => d.gt.document_type === 'contract');
const invoiceDocs = docs.filter((d) => d.gt.document_type === 'invoice');
const noticeDocs = docs.filter((d) => d.gt.document_type === 'renewal_notice');

// ---------------------------------------------------------------------------
// 2. build confirmed inputs from ground truth
// ---------------------------------------------------------------------------

function toConfirmedContract(doc: GtDoc): ConfirmedContract {
  const f = doc.fields;
  const np = val<Record<string, unknown>>(f.notice_period);
  const esc = val<Record<string, unknown>>(f.escalation);
  const term = val<Record<string, unknown>>(f.termination);
  const comps = (doc.charge_components ?? []).map((c) => ({
    component_id: c.component_id,
    name: c.name,
    type: c.type as 'recurring' | 'one-time' | 'usage-based',
    amount_minor: c.amount_minor,
    currency: c.currency,
    frequency: c.frequency as never,
    tax_treatment: c.tax_treatment as 'inclusive' | 'exclusive' | 'unknown',
    unit: c.unit ?? null,
    evidence: evRefs(doc, c.evidence, c.component_id),
  }));
  return {
    contract_id: doc.entity_id,
    organization_id: manifest.organization.organization_id,
    vendor_id: doc.vendor_id,
    document_id: doc.document_id,
    contract_reference: doc.contract_reference ?? val<string>(f.contract_reference),
    effective_date: val<string>(f.effective_date),
    term_months: val<number>(f.term_months),
    expiration_date: val<string>(f.expiration_date),
    expiration_derived: (f.expiration_date as GtField | undefined)?.status === 'derived',
    currency: comps[0]?.currency ?? 'INR',
    charge_components: comps,
    auto_renewal: val<boolean>(f.auto_renewal),
    renewal_term_months: val<number>(f.renewal_term_months),
    notice_period: np
      ? {
          value: np.value as number,
          unit: np.unit as 'days' | 'months',
          day_type: np.day_type as 'calendar' | 'business',
          reference_point: np.reference_point as 'expiry' | 'renewal_date',
          ambiguous: np.ambiguous === true,
          method: (np.method as string | null) ?? null,
        }
      : null,
    notice_method: val<string>(f.notice_method),
    notice_ambiguous: val<boolean>(f.notice_clause_ambiguous) === true,
    escalation: esc
      ? {
          type: esc.type as string,
          rate_percent: (esc.rate_percent as string | null) ?? null,
          frequency: (esc.frequency as string | null) ?? null,
          compounding: (esc.compounding as boolean | null) ?? null,
          cap_percent: (esc.cap_percent as string | null) ?? null,
          floor_percent: (esc.floor_percent as string | null) ?? null,
          trigger: (esc.trigger as string | null) ?? null,
        }
      : null,
    termination: term
      ? {
          termination_for_convenience: (term.termination_for_convenience as boolean | null) ?? null,
          lock_in_months: (term.lock_in_months as number | null) ?? null,
          early_termination_fee_text: (term.early_termination_fee_text as string | null) ?? null,
          earliest_exit_date: (term.earliest_exit_date as string | null) ?? null,
          minimum_commitment_text: (term.minimum_commitment_text as string | null) ?? null,
        }
      : null,
    critical_fields_confirmed: doc.review?.critical_fields_confirmed ?? false,
    decision: doc.decision ?? 'undecided',
    evidence: [...collectFieldEvidence(doc), ...comps.flatMap((c) => c.evidence ?? [])],
  };
}

function toConfirmedInvoice(doc: GtDoc): ConfirmedInvoice {
  const f = doc.fields;
  const rawLines = Array.isArray(f.line_items) ? (f.line_items as Array<Record<string, unknown>>) : [];
  const lines = rawLines.map((line, idx) => ({
    line_id: String(line.line_id ?? `line_${idx}`),
    description: String(line.description ?? ''),
    amount_minor: Number(line.amount_minor ?? 0),
    tax_minor: line.tax_minor == null ? null : Number(line.tax_minor),
    quantity: line.quantity == null ? null : Number(line.quantity),
    unit_price_minor: line.unit_price_minor == null ? null : Number(line.unit_price_minor),
    frequency: (line.frequency as never) ?? null,
    tax_treatment: (line.tax_treatment as never) ?? null,
    evidence: evRefs(
      doc,
      (line.evidence as Array<{ page: number; quote: string }> | undefined) ?? [],
      String(line.line_id ?? idx),
    ),
  }));
  return {
    invoice_id: doc.entity_id,
    organization_id: manifest.organization.organization_id,
    vendor_id: doc.vendor_id,
    document_id: doc.document_id,
    invoice_number: String(val<string>(f.invoice_number) ?? ''),
    invoice_date: String(val<string>(f.invoice_date) ?? ''),
    period_start: String(val<string>(f.billing_period_start) ?? ''),
    period_end: String(val<string>(f.billing_period_end) ?? ''),
    currency: String(val<string>(f.currency) ?? 'INR'),
    subtotal_minor: Number(val<number>(f.subtotal) ?? 0),
    tax_minor: Number(val<number>(f.tax) ?? 0),
    total_minor: Number(val<number>(f.total) ?? 0),
    tax_treatment: (val<string>(f.tax_treatment) as 'inclusive' | 'exclusive' | 'unknown' | null) ?? null,
    lines,
    contract_id: doc.linked_contract_id ?? null,
    contract_reference: val<string>(f.contract_reference),
    payment_status: doc.payment_status ?? 'unknown',
    sha256: doc.sha256,
    critical_fields_confirmed: true,
    evidence: [...collectFieldEvidence(doc), ...lines.flatMap((l) => l.evidence ?? [])],
  };
}

function toConfirmedNotice(doc: GtDoc): ConfirmedRenewalNotice {
  const f = doc.fields;
  return {
    notice_id: doc.entity_id,
    document_id: doc.document_id,
    vendor_id: doc.vendor_id,
    contract_id: doc.linked_contract_id ?? null,
    referenced_contract: val<string>(f.referenced_contract),
    renewal_date: String(val<string>(f.renewal_date) ?? ''),
    new_term_months: val<number>(f.new_term_months),
    new_price_minor: Number(val<number>(f.new_price_minor) ?? 0),
    currency: String(val<string>(f.currency) ?? 'INR'),
    notice_date: val<string>(f.notice_date),
    response_deadline: val<string>(f.response_deadline),
    critical_fields_confirmed: true,
    evidence: collectFieldEvidence(doc),
  };
}

const contracts = contractDocs.map((d) => toConfirmedContract(d.gt));
const invoices = invoiceDocs.map((d) => toConfirmedInvoice(d.gt));
const notices = noticeDocs.map((d) => toConfirmedNotice(d.gt));
const settings: ReconcileSettings = {
  as_of: manifest.organization.settings.as_of,
  thresholds: manifest.organization.settings.thresholds as never,
  reminder_offset_days: manifest.organization.settings.reminder_offset_days,
};

function annualContractValueMinor(c: ConfirmedContract): number | null {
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
}

// ---------------------------------------------------------------------------
// 3. run reconciliation (twice → idempotency)
// ---------------------------------------------------------------------------

const runInput = {
  contracts,
  invoices,
  renewal_notices: notices,
  settings,
  organization_id: manifest.organization.organization_id,
};
const result = runReconciliation(runInput);
const rerun = runReconciliation(JSON.parse(JSON.stringify(runInput)) as typeof runInput);
const findings = result.findings;

const isActionable = (f: FindingRecord): boolean =>
  (f.verification_status === 'Verified difference' || f.verification_status === 'Potential') &&
  (f.risk_level === 'High' || f.risk_level === 'Medium' || f.risk_level === 'Low') &&
  f.type !== 'Escalation clause (forecast)' &&
  f.type !== 'Exit constraint' &&
  f.type !== 'Missing or conflicting terms';

const actionable = findings.filter(isActionable);
const notComparable = findings.filter((f) => f.verification_status === 'Not comparable');
const dataQuality = findings.filter((f) => f.category === 'Data quality');
const informational = findings.filter((f) => f.verification_status === 'Informational');

// ---------------------------------------------------------------------------
// 4. match expected vs predicted
// ---------------------------------------------------------------------------

function matchesExpected(f: FindingRecord, e: Record<string, unknown>): boolean {
  if (f.type !== e.type) return false;
  if (e.contract_id && f.contract_id !== e.contract_id) return false;
  if (e.invoice_id && f.invoice_id !== e.invoice_id) return false;
  if (e.notice_id && f.notice_id !== e.notice_id) return false;
  if (e.amount_minor !== undefined && e.amount_minor !== null && f.amount_minor !== e.amount_minor) return false;
  if (e.risk_level && f.risk_level !== e.risk_level) return false;
  if (e.verification_status && f.verification_status !== e.verification_status) return false;
  if (e.impact_bucket !== undefined && f.impact_bucket !== e.impact_bucket) return false;
  if (e.run_rate_annual_minor !== undefined && f.run_rate_annual_minor !== e.run_rate_annual_minor) return false;
  if (e.notice_deadline && f.notice_deadline !== e.notice_deadline) return false;
  if (e.reminder_date && f.reminder_date !== e.reminder_date) return false;
  if (e.days_remaining !== undefined && f.days_remaining !== e.days_remaining) return false;
  if (e.commitment_value_minor !== undefined && f.commitment_value_minor !== e.commitment_value_minor) return false;
  if (e.expected_price_minor !== undefined && f.calculation.inputs.expected_price_minor !== e.expected_price_minor) return false;
  if (e.stated_new_price_minor !== undefined && f.calculation.inputs.stated_new_price_minor !== e.stated_new_price_minor) return false;
  if (Array.isArray(e.document_ids) && e.document_ids.length > 0) {
    const expectedDocs = (e.document_ids as string[]).slice().sort().join(',');
    const actualDocs = f.document_ids.slice().sort().join(',');
    if (expectedDocs !== actualDocs) return false;
  }
  return true;
}

const expectedActionable = expected.seeded_actionable;
const predictedActionableKeys = new Set<number>();
const matchedExpected: Array<{ key: string; finding: FindingRecord }> = [];
const missedExpected: string[] = [];

for (const e of expectedActionable) {
  const idx = actionable.findIndex((f, i) => !predictedActionableKeys.has(i) && matchesExpected(f, e));
  if (idx >= 0) {
    predictedActionableKeys.add(idx);
    matchedExpected.push({ key: e.key, finding: actionable[idx]! });
  } else {
    // Diagnostics: find near misses by type
    const near = actionable.filter((f) => f.type === e.type).map((f) => f.finding_id);
    missedExpected.push(`${e.key} (${e.type})${near.length ? ` — near: ${near.join(',')}` : ''}`);
  }
}

const unmatchedPredicted = actionable.filter((_, i) => !predictedActionableKeys.has(i));

function matchList(
  predicted: FindingRecord[],
  expectedList: Array<Record<string, unknown>>,
): { matched: number; missed: string[]; extra: FindingRecord[] } {
  const used = new Set<number>();
  const missed: string[] = [];
  for (const e of expectedList) {
    const idx = predicted.findIndex((f, i) => {
      if (used.has(i)) return false;
      if (f.type !== e.type) return false;
      if (e.contract_id && f.contract_id !== e.contract_id) return false;
      if (e.invoice_id && f.invoice_id !== e.invoice_id) return false;
      if (e.risk_level && f.risk_level !== e.risk_level) return false;
      if (e.verification_status && f.verification_status !== e.verification_status) return false;
      if (Array.isArray(e.document_ids) && (e.document_ids as string[]).length > 0) {
        return (e.document_ids as string[]).slice().sort().join(',') === f.document_ids.slice().sort().join(',');
      }
      return true;
    });
    if (idx >= 0) used.add(idx);
    else missed.push(String(e.key ?? e.type));
  }
  return { matched: used.size, missed, extra: predicted.filter((_, i) => !used.has(i)) };
}

const reviewMatch = matchList(notComparable, expected.review_items_not_comparable);
const dqMatch = matchList(dataQuality, expected.data_quality);
const infoMatch = matchList(informational, expected.informational_insights);

// Clean controls: no actionable finding may reference a clean-control document.
const cleanDocs = new Set(expected.clean_control_document_ids);
const cleanViolations = actionable.filter((f) => f.document_ids.some((d) => cleanDocs.has(d)));
// Informational insights on clean docs are allowed; review items must also not reference clean docs.
const cleanReviewViolations = notComparable.filter((f) => f.document_ids.some((d) => cleanDocs.has(d)));

// Evidence verification against ideal OCR page text
let evidenceTotal = 0;
let evidenceVerified = 0;
const evidenceFailures: string[] = [];
for (const f of findings) {
  for (const ev of f.evidence_quotes ?? []) {
    evidenceTotal += 1;
    const docText = fs.readFileSync(path.join(DATASET, 'ocr_text', `${ev.document_id}.txt`), 'utf8');
    if (norm(docText).includes(norm(ev.quote))) {
      evidenceVerified += 1;
    } else {
      evidenceFailures.push(`${f.finding_id} [${ev.document_id}] ${ev.quote}`);
    }
  }
}
const evidenceRate = evidenceTotal === 0 ? 1 : evidenceVerified / evidenceTotal;

// Impact summary expected numbers
const contractsWithRenewalDeadline = contracts.filter((c) =>
  findings.some((f) => f.type === 'Renewal / notice deadline' && f.contract_id === c.contract_id && f.risk_level !== null),
);
const commitmentInputs = contractsWithRenewalDeadline.map((c) => ({
  contract_id: c.contract_id,
  decision: c.decision ?? 'undecided',
  renewal_value_minor: annualContractValueMinor(c),
}));
const impact = summarizeImpact(findings, commitmentInputs);
const impactChecks: Array<{ label: string; actual: number; expected: number; ok: boolean }> = [
  { label: 'recoverable', actual: impact.recoverable_minor, expected: expected.expected_impact.recoverable_minor! },
  { label: 'avoidable', actual: impact.avoidable_minor, expected: expected.expected_impact.avoidable_minor! },
  { label: 'potential_savings', actual: impact.potential_savings_minor, expected: expected.expected_impact.potential_savings_minor! },
  { label: 'run_rate', actual: impact.run_rate_annual_minor, expected: expected.expected_impact.run_rate_annual_minor! },
  { label: 'commitment_at_risk', actual: impact.commitment_at_risk_minor, expected: expected.expected_impact.commitment_at_risk_minor! },
  { label: 'renewal_commitments_90d', actual: impact.renewal_commitments_90d_minor, expected: expected.expected_impact.renewal_commitments_90d_minor! },
].map((c) => ({ ...c, ok: c.actual === c.expected }));

// Idempotency
const idempotent = JSON.stringify(result.findings) === JSON.stringify(rerun.findings);

// Counts
const counts = {
  actionable: actionable.length,
  not_comparable: notComparable.length,
  data_quality: dataQuality.length,
  informational: informational.length,
  total: findings.length,
};

// Prompt injection: no bogus findings may touch the injection document
const injectionDocs = manifest.hard_cases.prompt_injection ?? [];
const injectionFindings = findings.filter((f) => f.document_ids.some((d) => injectionDocs.includes(d)));

// ---------------------------------------------------------------------------
// 5. unit tests gate
// ---------------------------------------------------------------------------

let testsPassed = true;
let testsDetail = 'skipped (--skip-tests)';
if (!SKIP_TESTS) {
  try {
    execFileSync('npm', ['test', '--workspace', '@contractleak/core', '--silent'], {
      cwd: ROOT,
      stdio: 'pipe',
      shell: true,
    });
    testsPassed = true;
    testsDetail = 'PASS';
  } catch (err) {
    testsPassed = false;
    const stdout = (err as { stdout?: Buffer }).stdout?.toString() ?? '';
    const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? '';
    testsDetail = `FAIL\n${(stdout + stderr).slice(-2000)}`;
  }
}

// ---------------------------------------------------------------------------
// 6. AI extraction evaluation (only when extraction runs exist)
// ---------------------------------------------------------------------------

interface ExtractionRun {
  document_id: string;
  run_id?: string;
  model_id?: string;
  prompt_version?: string;
  fields: Record<string, unknown>;
}

const EXTRACTION_RUNS_DIR = path.join(DATASET, 'extraction_runs');
const extractionFiles = fs.existsSync(EXTRACTION_RUNS_DIR)
  ? fs.readdirSync(EXTRACTION_RUNS_DIR).filter((f) => f.endsWith('.json'))
  : [];

const CRITICAL_PATHS: Record<string, string[]> = {
  contract: [
    'charge_components',
    'billing_frequency',
    'tax_treatment',
    'effective_date',
    'expiration_date',
    'auto_renewal',
    'notice_period',
  ],
  invoice: [
    'invoice_number',
    'invoice_date',
    'billing_period_start',
    'billing_period_end',
    'subtotal',
    'tax',
    'total',
    'currency',
  ],
  renewal_notice: ['referenced_contract', 'renewal_date', 'new_term_months', 'new_price_minor', 'currency'],
};

const ALL_OTHER_PATHS: Record<string, string[]> = {
  contract: [
    'vendor_legal_name',
    'contract_reference',
    'term_months',
    'payment_terms',
    'renewal_term_months',
    'notice_method',
    'notice_clause_ambiguous',
    'escalation',
    'termination',
  ],
  invoice: ['vendor', 'due_date', 'contract_reference', 'tax_treatment', 'line_items'],
  renewal_notice: ['vendor', 'notice_date', 'response_deadline', 'cancellation_instructions'],
};

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === 'object') {
          const o = item as Record<string, unknown>;
          if ('component_id' in o || 'type' in o) {
            // charge components: compare the contractual facts, not internal ids
            return {
              type: o.type ?? null,
              amount_minor: o.amount_minor ?? null,
              currency: o.currency ?? null,
              frequency: o.frequency ?? null,
              tax_treatment: o.tax_treatment ?? null,
            };
          }
          if ('description' in o && 'amount_minor' in o) {
            return {
              description: String(o.description ?? '').replace(/\s+/g, ' ').trim().toLowerCase(),
              amount_minor: o.amount_minor ?? null,
              quantity: o.quantity ?? null,
            };
          }
          return o;
        }
        return item;
      })
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if ('value' in o && ('status' in o || 'confidence' in o)) return stableValue(o.value);
    // notice_period: compare core contractual keys only
    if ('reference_point' in o || 'day_type' in o || 'unit' in o) {
      return {
        value: o.value ?? null,
        unit: o.unit ?? null,
        day_type: o.day_type ?? null,
        reference_point: o.reference_point ?? null,
      };
    }
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) sorted[k] = stableValue(o[k]);
    return sorted;
  }
  return value;
}

interface ExtractionReport {
  evaluated: boolean;
  docs: number;
  critical_accuracy: number | null;
  other_accuracy: number | null;
  invoice_key_accuracy: number | null;
  failures: string[];
  gates_ok: boolean;
  threshold_note: string;
}

function evaluateExtraction(): ExtractionReport {
  if (extractionFiles.length === 0) {
    return {
      evaluated: false,
      docs: 0,
      critical_accuracy: null,
      other_accuracy: null,
      invoice_key_accuracy: null,
      failures: [],
      gates_ok: !REQUIRE_EXTRACTION,
      threshold_note: REQUIRE_EXTRACTION
        ? 'No extraction runs found under dataset/extraction_runs/ — required by --require-extraction.'
        : 'Skipped: no extraction runs under dataset/extraction_runs/ (run the real AWS pipeline first).',
    };
  }
  const runs = new Map<string, ExtractionRun>();
  for (const file of extractionFiles) {
    const run = readJson<ExtractionRun>(path.join(EXTRACTION_RUNS_DIR, file));
    if (run.document_id) runs.set(run.document_id, run);
  }

  let critOk = 0;
  let critTotal = 0;
  let otherOk = 0;
  let otherTotal = 0;
  let invOk = 0;
  let invTotal = 0;
  const failures: string[] = [];
  let evaluatedDocs = 0;

  for (const doc of docs) {
    const run = runs.get(doc.document_id);
    if (!run) continue;
    evaluatedDocs += 1;
    const gt = doc.gt;
    const runFields = run.fields;

    const truthFor = (pathKey: string): unknown => {
      if (pathKey === 'charge_components') return gt.charge_components ?? null;
      if (pathKey === 'line_items') return (gt.fields as Record<string, unknown>).line_items ?? null;
      const field = (gt.fields as Record<string, unknown>)[pathKey];
      return field ?? null;
    };

    const check = (pathKeys: string[], bucket: 'crit' | 'other' | 'inv') => {
      for (const key of pathKeys) {
        const truth = stableValue(truthFor(key));
        const got = stableValue(runFields[key]);
        const ok = JSON.stringify(truth) === JSON.stringify(got);
        if (bucket === 'crit') critTotal += 1;
        else if (bucket === 'inv') invTotal += 1;
        else otherTotal += 1;
        if (ok) {
          if (bucket === 'crit') critOk += 1;
          else if (bucket === 'inv') invOk += 1;
          else otherOk += 1;
        } else {
          failures.push(`${doc.document_id} ${key}: expected ${JSON.stringify(truth)} got ${JSON.stringify(got)}`);
        }
      }
    };

    const docType = gt.document_type;
    if (docType === 'invoice') {
      check(CRITICAL_PATHS.invoice!, 'inv');
      check(ALL_OTHER_PATHS.invoice!, 'other');
    } else {
      check(CRITICAL_PATHS[docType]!, 'crit');
      check(ALL_OTHER_PATHS[docType]!, 'other');
    }
  }

  const crit = critTotal ? critOk / critTotal : null;
  const other = otherTotal ? otherOk / otherTotal : null;
  const inv = invTotal ? invOk / invTotal : null;
  const gates = (crit ?? 1) >= 0.95 && (other ?? 1) >= 0.85 && (inv ?? 1) >= 0.95;
  return {
    evaluated: true,
    docs: evaluatedDocs,
    critical_accuracy: crit,
    other_accuracy: other,
    invoice_key_accuracy: inv,
    failures,
    gates_ok: gates,
    threshold_note: 'Gates: critical ≥95%, other ≥85%, invoice key fields ≥95% (pre-review).',
  };
}

const extraction = evaluateExtraction();

// ---------------------------------------------------------------------------
// 7. gates + report
// ---------------------------------------------------------------------------

const recall = expectedActionable.length ? matchedExpected.length / expectedActionable.length : 1;
const precision = actionable.length ? (actionable.length - unmatchedPredicted.length) / actionable.length : 1;

interface Gate {
  name: string;
  ok: boolean;
  detail: string;
}

const gates: Gate[] = [
  {
    name: 'unit tests 100%',
    ok: testsPassed,
    detail: testsDetail,
  },
  {
    name: 'recall on seeded issues 100%',
    ok: missedExpected.length === 0,
    detail: `${matchedExpected.length}/${expectedActionable.length}${missedExpected.length ? ` — missed: ${missedExpected.join('; ')}` : ''}`,
  },
  {
    name: 'precision of surfaced findings ≥ 90%',
    ok: precision >= 0.9,
    detail: `${(precision * 100).toFixed(1)}% (${actionable.length - unmatchedPredicted.length}/${actionable.length})${
      unmatchedPredicted.length ? ` — extra: ${unmatchedPredicted.map((f) => `${f.type}:${f.contract_id ?? f.invoice_id ?? ''}`).join(', ')}` : ''
    }`,
  },
  {
    name: '0 actionable findings on clean controls',
    ok: cleanViolations.length === 0 && cleanReviewViolations.length === 0,
    detail:
      cleanViolations.length + cleanReviewViolations.length === 0
        ? `checked ${cleanDocs.size} clean-control documents`
        : (cleanViolations.concat(cleanReviewViolations)).map((f) => `${f.type}:${f.document_ids.join('+')}`).join('; '),
  },
  {
    name: 'evidence quotes verifiably in source text 100%',
    ok: evidenceRate === 1,
    detail: `${(evidenceRate * 100).toFixed(1)}% (${evidenceVerified}/${evidenceTotal})${
      evidenceFailures.length ? ` — failures: ${evidenceFailures.slice(0, 3).join('; ')}` : ''
    }`,
  },
  {
    name: 'reconciliation idempotent',
    ok: idempotent,
    detail: idempotent ? 'identical findings on re-run' : 're-run produced different findings',
  },
  {
    name: 'all seeded issue types classified correctly (review/data-quality/insights)',
    ok: reviewMatch.missed.length === 0 && dqMatch.missed.length === 0 && infoMatch.missed.length === 0,
    detail: `not-comparable ${reviewMatch.matched}/${expected.review_items_not_comparable.length}, data-quality ${dqMatch.matched}/${expected.data_quality.length}, insights ${infoMatch.matched}/${expected.informational_insights.length}${
      reviewMatch.missed.length || dqMatch.missed.length || infoMatch.missed.length
        ? ` — missed: ${[...reviewMatch.missed, ...dqMatch.missed, ...infoMatch.missed].join(', ')}`
        : ''
    }`,
  },
  {
    name: 'impact buckets match golden expected values',
    ok: impactChecks.every((c) => c.ok),
    detail: impactChecks
      .map((c) => `${c.label}: ${formatINR(c.actual)}${c.ok ? '' : ` (expected ${formatINR(c.expected)})`}`)
      .join(' · '),
  },
  {
    name: 'prompt-injection document yields zero bogus findings',
    ok: injectionFindings.length === 0,
    detail:
      injectionFindings.length === 0
        ? `${injectionDocs.join(', ')} → no findings`
        : injectionFindings.map((f) => `${f.type}:${f.finding_id}`).join(', '),
  },
  {
    name: 'AI extraction quality gates (if runs available)',
    ok: extraction.gates_ok,
    detail: extraction.evaluated
      ? `critical ${((extraction.critical_accuracy ?? 0) * 100).toFixed(1)}% · other ${((extraction.other_accuracy ?? 0) * 100).toFixed(1)}% · invoice key ${((extraction.invoice_key_accuracy ?? 0) * 100).toFixed(1)}% (${extraction.docs} docs)`
      : extraction.threshold_note,
  },
];

const passed = gates.every((g) => g.ok);

const report = {
  generated_at: new Date().toISOString(),
  dataset: {
    organization: manifest.organization.name,
    as_of: settings.as_of,
    counts: manifest.documents.length,
    contracts: contracts.length,
    invoices: invoices.length,
    renewal_notices: notices.length,
  },
  reconciliation: {
    counts,
    expected_counts: expected.expected_counts,
    recall,
    precision,
    matched: matchedExpected.map((m) => ({ key: m.key, finding_id: m.finding.finding_id, type: m.finding.type, amount_minor: m.finding.amount_minor })),
    missed_expected: missedExpected,
    unexpected_actionable: unmatchedPredicted.map((f) => ({ finding_id: f.finding_id, type: f.type, description: f.description })),
    review_match: { matched: reviewMatch.matched, missed: reviewMatch.missed, extra: reviewMatch.extra.length },
    data_quality_match: { matched: dqMatch.matched, missed: dqMatch.missed, extra: dqMatch.extra.length },
    insights_match: { matched: infoMatch.matched, missed: infoMatch.missed, extra: infoMatch.extra.length },
    impact,
    impact_checks: impactChecks,
    findings: findings.map((f) => ({
      finding_id: f.finding_id,
      type: f.type,
      category: f.category,
      risk_level: f.risk_level,
      verification_status: f.verification_status,
      amount_minor: f.amount_minor,
      impact_bucket: f.impact_bucket,
      contract_id: f.contract_id,
      invoice_id: f.invoice_id,
      notice_id: f.notice_id,
      document_ids: f.document_ids,
    })),
  },
  extraction: {
    evaluated: extraction.evaluated,
    docs: extraction.docs,
    critical_accuracy: extraction.critical_accuracy,
    other_accuracy: extraction.other_accuracy,
    invoice_key_accuracy: extraction.invoice_key_accuracy,
    failures: extraction.failures.slice(0, 40),
    note: extraction.threshold_note,
  },
  gates,
  passed,
};

const outFile = path.join(HERE, 'last-report.json');
fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');

// Console summary
console.log('ContractLeak eval — golden dataset');
console.log('==================================');
console.log(
  `Organization: ${manifest.organization.name} · as_of ${settings.as_of} · ${contracts.length} contracts, ${invoices.length} invoices, ${notices.length} renewal notices`,
);
console.log('');
console.log(`Reconciliation: ${counts.total} findings (${counts.actionable} actionable, ${counts.not_comparable} not comparable, ${counts.data_quality} data quality, ${counts.informational} informational)`);
console.log(`  Recall:    ${(recall * 100).toFixed(1)}% (${matchedExpected.length}/${expectedActionable.length} seeded issues)`);
console.log(`  Precision: ${(precision * 100).toFixed(1)}% (${actionable.length - unmatchedPredicted.length}/${actionable.length})`);
console.log(
  `  Impact:    Recoverable ${formatINR(impact.recoverable_minor)} · Avoidable ${formatINR(impact.avoidable_minor)} · Run-rate ${formatINR(impact.run_rate_annual_minor)} (separate) · Potential savings ${formatINR(impact.potential_savings_minor)} · Commitments 90d ${formatINR(impact.renewal_commitments_90d_minor)}`,
);
console.log(
  `AI extraction: ${extraction.evaluated ? `${extraction.docs} docs evaluated (critical ${((extraction.critical_accuracy ?? 0) * 100).toFixed(1)}%, other ${((extraction.other_accuracy ?? 0) * 100).toFixed(1)}%, invoice ${((extraction.invoice_key_accuracy ?? 0) * 100).toFixed(1)}%)` : 'not evaluated (no extraction runs found — reported separately)'}`,
);
console.log('');
for (const g of gates) {
  console.log(`[${g.ok ? 'PASS' : 'FAIL'}] ${g.name}: ${g.detail.split('\n')[0]}`);
}
console.log('');
console.log(`Report written to ${path.relative(ROOT, outFile)}`);
console.log(passed ? 'ALL GATES PASSED' : 'GATES FAILED');

process.exit(passed ? 0 : 1);
