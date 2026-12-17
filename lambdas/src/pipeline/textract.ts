/**
 * Processing step 2 — Textract OCR (FR-03, §9):
 *  - invoices: AnalyzeExpense (synchronous) → summary + line-item fields
 *  - contracts / renewal notices: StartDocumentTextDetection (async, multi-page)
 * Raw Textract JSON is persisted to S3; a normalized page/line/geometry JSON is
 * written for the extraction and evidence-verification steps.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  AnalyzeExpenseCommand,
  GetDocumentTextDetectionCommand,
  StartDocumentTextDetectionCommand,
  TextractClient,
  type Block,
  type ExpenseDocument,
} from '@aws-sdk/client-textract';
import { putItem, getItem, keys } from '../shared/ddb.js';
import type { NormalizedText, PageLine, PageText } from '../shared/text.js';
import { env } from '../shared/types.js';
import type { ValidateOutput } from './validate.js';

const s3 = new S3Client({});
const textract = new TextractClient({});

export interface TextractOutput extends ValidateOutput {
  textS3Key: string;
  rawS3Key: string;
  pageCount: number;
}

function bboxFromGeometry(geometry: { BoundingBox?: { Left?: number; Top?: number; Width?: number; Height?: number } } | undefined) {
  const b = geometry?.BoundingBox;
  if (!b || b.Left == null || b.Top == null || b.Width == null || b.Height == null) return undefined;
  return { left: b.Left, top: b.Top, width: b.Width, height: b.Height };
}

function expenseToNormalized(documentId: string, expense: ExpenseDocument): NormalizedText {
  const lines: PageLine[] = [];
  for (const field of expense.SummaryFields ?? []) {
    const label = field.LabelDetection?.Text ?? '';
    const value = field.ValueDetection?.Text ?? '';
    const text = label && value ? `${label}: ${value}` : value || label;
    if (text) lines.push({ text, bbox: bboxFromGeometry(field.ValueDetection?.Geometry) });
  }
  for (const group of expense.LineItemGroups ?? []) {
    for (const item of group.LineItems ?? []) {
      const fields = item.LineItemExpenseFields ?? [];
      const desc = fields.find((f) => f.Type?.Text === 'ITEM')?.ValueDetection?.Text ?? '';
      const qty = fields.find((f) => f.Type?.Text === 'QUANTITY')?.ValueDetection?.Text ?? '';
      const price = fields.find((f) => f.Type?.Text === 'UNIT_PRICE')?.ValueDetection?.Text ?? '';
      const amount = fields.find((f) => f.Type?.Text === 'PRICE')?.ValueDetection?.Text ?? '';
      if (desc) {
        const text = [desc, qty ? `Qty: ${qty}` : '', price ? `Unit Price: ${price}` : '', amount ? `Amount: ${amount}` : '']
          .filter(Boolean)
          .join(' | ');
        lines.push({ text, bbox: bboxFromGeometry(fields[0]?.ValueDetection?.Geometry) });
      }
    }
  }
  const text = lines.map((l) => l.text).join('\n');
  return { document_id: documentId, page_count: 1, pages: [{ page: 1, text, lines }] };
}

function textractBlocksToNormalized(documentId: string, blocks: Block[]): NormalizedText {
  const byPage = new Map<number, PageLine[]>();
  for (const block of blocks) {
    if (block.BlockType !== 'LINE' || !block.Text) continue;
    const page = block.Page ?? 1;
    const list = byPage.get(page) ?? [];
    list.push({ text: block.Text, bbox: bboxFromGeometry(block.Geometry) });
    byPage.set(page, list);
  }
  const pages: PageText[] = [...byPage.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, lines]) => ({ page, text: lines.map((l) => l.text).join('\n'), lines }));
  return { document_id: documentId, page_count: pages.length, pages };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const handler = async (event: ValidateOutput): Promise<TextractOutput> => {
  const bucket = env('DOCUMENTS_BUCKET');
  const { documentId, organizationId, s3Key, documentType } = event;

  let rawPayload: unknown;
  let normalized: NormalizedText;

  if (documentType === 'invoice') {
    const res = await textract.send(
      new AnalyzeExpenseCommand({ Document: { S3Object: { Bucket: bucket, Name: s3Key } } }),
    );
    const expense = res.ExpenseDocuments?.[0];
    if (!expense) throw new Error('Textract AnalyzeExpense returned no expense document.');
    rawPayload = res;
    normalized = expenseToNormalized(documentId, expense);
  } else {
    const start = await textract.send(
      new StartDocumentTextDetectionCommand({
        DocumentLocation: { S3Object: { Bucket: bucket, Name: s3Key } },
      }),
    );
    const jobId = start.JobId;
    if (!jobId) throw new Error('Textract did not return a JobId.');

    const blocks: Block[] = [];
    let status = 'IN_PROGRESS';
    let nextToken: string | undefined;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await sleep(attempt === 0 ? 1000 : 2500);
      const res = await textract.send(
        new GetDocumentTextDetectionCommand({ JobId: jobId, NextToken: nextToken }),
      );
      status = res.JobStatus ?? 'IN_PROGRESS';
      if (status === 'SUCCEEDED') {
        blocks.push(...(res.Blocks ?? []));
        nextToken = res.NextToken;
        while (nextToken) {
          const more = await textract.send(
            new GetDocumentTextDetectionCommand({ JobId: jobId, NextToken: nextToken }),
          );
          blocks.push(...(more.Blocks ?? []));
          nextToken = more.NextToken;
        }
        break;
      }
      if (status === 'FAILED' || status === 'PARTIAL_SUCCESS') {
        throw new Error(`Textract job ${jobId} ended with status ${status}: ${res.StatusMessage ?? ''}`);
      }
    }
    if (status !== 'SUCCEEDED') {
      throw new Error(`Textract job ${jobId} did not finish in time (status ${status}).`);
    }
    rawPayload = { JobId: jobId, Blocks: blocks };
    normalized = textractBlocksToNormalized(documentId, blocks);
  }

  if (!normalized.pages.length || normalized.pages.every((p) => !p.text.trim())) {
    throw new Error('OCR produced no text — the document may be blank or unreadable.');
  }

  const rawS3Key = `raw-textract/${organizationId}/${documentId}.json`;
  const textS3Key = `text/${organizationId}/${documentId}.json`;
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: rawS3Key,
      ContentType: 'application/json',
      Body: JSON.stringify(rawPayload),
    }),
  );
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: textS3Key,
      ContentType: 'application/json',
      Body: JSON.stringify(normalized),
    }),
  );

  const docKey = keys.doc(organizationId, documentId);
  const doc = await getItem<Record<string, unknown>>(docKey.PK, docKey.SK);
  if (doc) {
    await putItem({
      ...doc,
      raw_textract_s3_key: rawS3Key,
      text_s3_key: textS3Key,
      page_count: normalized.page_count,
      updated_at: new Date().toISOString(),
    });
  }

  return { ...event, textS3Key, rawS3Key, pageCount: normalized.page_count };
};

// Keep GetObjectCommand referenced for type/feature parity with S3 reading helpers
void GetObjectCommand;
