/**
 * Seed a real DynamoDB table with the replay payload for the sample org
 * ("Load sample organization (Acme Technologies)").
 *
 * Usage (requires AWS credentials + deployed table):
 *   TABLE_NAME=ContractLeakTable npx tsx scripts/seed-sample.ts --org org_acme --as-of 2026-12-17
 *
 * This writes real, engine-computed findings/evidence/contracts/invoices/documents
 * from replay/demo.json. In production replace replay/demo.json with stored real
 * pipeline outputs first (docs/architecture.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function arg(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const orgArg = arg('org');
const asOfArg = arg('as-of');
const tableName = process.env.TABLE_NAME ?? arg('table');
if (!tableName) {
  console.error('TABLE_NAME env var (or --table) is required.');
  process.exit(1);
}

const replayFile = path.join(ROOT, 'replay', 'demo.json');
if (!fs.existsSync(replayFile)) {
  console.error('replay/demo.json not found. Run `npm run replay` first.');
  process.exit(1);
}
const payload = JSON.parse(fs.readFileSync(replayFile, 'utf8'));
const orgId: string = orgArg ?? payload.organization.organization_id;
const asOf: string = asOfArg ?? payload.as_of;

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const now = new Date().toISOString();

async function put(item: Record<string, unknown>): Promise<void> {
  await ddb.send(new PutCommand({ TableName: tableName, Item: item }));
}

async function main(): Promise<void> {
  const orgPk = `ORG#${orgId}`;
  let count = 0;

  await put({
    PK: orgPk,
    SK: 'SETTINGS',
    entity_type: 'OrganizationSettings',
    organization_id: orgId,
    name: payload.organization.name,
    as_of: asOf,
    reminder_offset_days: 14,
    thresholds: {
      notice_high_days: 14,
      notice_medium_days: 45,
      notice_low_days: 90,
      billing_high_pct_of_component: 10,
      billing_high_cumulative_minor: 1_000_000,
      tolerance_minor: 100,
    },
    updated_at: now,
  });
  count += 1;

  for (const vendor of payload.vendors) {
    await put({
      PK: orgPk,
      SK: `VENDOR#${vendor.vendor_id}`,
      entity_type: 'Vendor',
      organization_id: orgId,
      vendor_id: vendor.vendor_id,
      display_name: vendor.display_name,
      aliases: vendor.aliases ?? [],
      address: vendor.address ?? null,
      gstin: vendor.gstin ?? null,
      created_at: now,
    });
    count += 1;
  }

  for (const doc of payload.documents) {
    const sha = doc.document_id; // synthetic ids double as stable dedupe keys in the seed
    await put({
      PK: orgPk,
      SK: `DOC#${sha}`,
      entity_type: 'Document',
      organization_id: orgId,
      document_id: doc.document_id,
      sha256: sha,
      gsi2pk: sha,
      gsi2sk: orgId,
      vendor_id: doc.vendor_id,
      document_type: doc.document_type,
      filename: doc.filename,
      s3_key: `replay/${orgId}/${doc.filename}`,
      page_count: doc.page_count,
      processing_status: 'Analyzed',
      review_status: 'Confirmed',
      critical_fields_confirmed: true,
      entity_type_ref: doc.document_type,
      entity_id: doc.entity_id,
      created_at: now,
    });
    count += 1;
  }

  for (const c of payload.contracts) {
    await put({
      PK: orgPk,
      SK: `CONTRACT#${c.contract_id}`,
      entity_type: 'Contract',
      organization_id: orgId,
      ...c,
      critical_fields_confirmed: c.critical_fields_confirmed !== false,
      review_status: 'Confirmed',
      created_at: now,
      updated_at: now,
    });
    count += 1;
  }

  for (const inv of payload.invoices) {
    await put({
      PK: orgPk,
      SK: `INVOICE#${inv.invoice_id}`,
      entity_type: 'Invoice',
      organization_id: orgId,
      ...inv,
      critical_fields_confirmed: true,
      review_status: 'Confirmed',
      created_at: now,
      updated_at: now,
    });
    count += 1;
  }

  for (const rn of payload.renewal_notices) {
    await put({
      PK: orgPk,
      SK: `RENEWAL_NOTICE#${rn.notice_id}`,
      entity_type: 'RenewalNotice',
      organization_id: orgId,
      ...rn,
      contract_id: payload.contracts.find((c: any) => c.contract_reference === rn.referenced_contract)?.contract_id ?? null,
      critical_fields_confirmed: true,
      review_status: 'Confirmed',
      created_at: now,
      updated_at: now,
    });
    count += 1;
  }

  for (const f of payload.findings) {
    const lifecycle = f.lifecycle_status ?? 'New';
    const risk = f.risk_level;
    const { evidence_quotes, documents: _docs, vendor_name: _vn, amount_display: _ad, ...findingPlain } = f;
    await put({
      ...findingPlain,
      PK: orgPk,
      SK: `FINDING#${risk}#${lifecycle}#${f.finding_id}`,
      entity_type: 'Finding',
      organization_id: orgId,
      lifecycle_status: lifecycle,
      dismissal_reason: null,
      recovered_amount_minor: null,
      created_at: now,
      updated_at: now,
    });
    count += 1;
    for (const ev of evidence_quotes ?? []) {
      await put({
        PK: `FINDING#${f.finding_id}`,
        SK: `EVIDENCE#${ev.evidence_id}`,
        entity_type: 'Evidence',
        organization_id: orgId,
        finding_id: f.finding_id,
        evidence_id: ev.evidence_id,
        document_id: ev.document_id,
        page: ev.page,
        quote: ev.quote,
        verified: true,
      });
      count += 1;
    }
  }

  console.log(`Seeded ${count} items into ${tableName} for organization ${orgId} (as_of ${asOf}).`);
  console.log(`Findings: ${payload.findings.length}; potential savings ${payload.dashboard.impact.potential_savings_minor} minor units.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
