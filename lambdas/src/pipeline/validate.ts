/**
 * Processing step 1 — Validate (FR-02, FR-03):
 * magic bytes, 10 MB cap, 30 page cap. Throws on invalid input; the state
 * machine Catch marks the document Failed with error details.
 */
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getItem, keys, putItem } from '../shared/ddb.js';
import { env, type ApiEvent } from '../shared/types.js';

const s3 = new S3Client({});
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 30;

export interface ValidateInput {
  documentId: string;
  organizationId: string;
  s3Key: string;
  documentType: 'contract' | 'invoice' | 'renewal_notice' | string;
  filename?: string;
}

export interface ValidateOutput extends ValidateInput {
  detectedContentType: 'application/pdf' | 'image/png' | 'image/jpeg';
  pageCount: number;
}

function detectContentType(bytes: Uint8Array): 'application/pdf' | 'image/png' | 'image/jpeg' {
  const startsWith = (sig: number[], offset = 0) =>
    sig.every((b, i) => bytes[offset + i] === b);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  throw new Error('Unsupported file content: magic bytes are not PDF, PNG or JPEG.');
}

function countPdfPages(text: string): number {
  const matches = text.match(/\/Type\s*\/Page\b/g);
  return matches ? matches.length : 0;
}

export const handler = async (event: ValidateInput): Promise<ValidateOutput> => {
  const { documentId, organizationId, s3Key } = event;
  if (!documentId || !organizationId || !s3Key) {
    throw new Error('validate: documentId, organizationId and s3Key are required');
  }
  const bucket = env('DOCUMENTS_BUCKET');
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: s3Key }));
  const bytes = await obj.Body!.transformToByteArray();

  if (bytes.byteLength === 0) throw new Error('Uploaded file is empty.');
  if (bytes.byteLength > MAX_BYTES) {
    throw new Error(`File exceeds the 10 MB limit (${bytes.byteLength} bytes).`);
  }
  const detectedContentType = detectContentType(bytes);

  let pageCount = 1;
  if (detectedContentType === 'application/pdf') {
    const text = Buffer.from(bytes).toString('latin1');
    pageCount = countPdfPages(text);
    if (pageCount === 0) throw new Error('PDF contains no readable pages.');
  }
  if (pageCount > MAX_PAGES) {
    throw new Error(`Document has ${pageCount} pages; the limit is ${MAX_PAGES} pages.`);
  }

  const docKey = keys.doc(organizationId, documentId);
  const doc = await getItem<Record<string, unknown>>(docKey.PK, docKey.SK);
  if (doc) {
    await putItem({
      ...doc,
      detected_content_type: detectedContentType,
      page_count: pageCount,
      processing_status: 'Extracting',
      updated_at: new Date().toISOString(),
    });
  }
  return { ...event, detectedContentType, pageCount };
};
