/**
 * Processing step 4 — Evidence & schema verification (FR-03 hallucination guard).
 * Every evidence quote must be found in the cited page's OCR text after
 * whitespace/case normalization. If not, the field is demoted to unknown /
 * Needs review. Never lets an unverifiable quote become a confirmed term.
 */
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { quoteExistsInPage, type NormalizedText } from '../shared/text.js';
import { env } from '../shared/types.js';
import type { ExtractOutput } from './extract.js';

const s3 = new S3Client({});

interface EvidenceLike {
  page?: number;
  quote?: string;
  verified?: boolean;
  [key: string]: unknown;
}

interface FieldLike {
  value: unknown;
  status: string;
  confidence: number;
  evidence: EvidenceLike[];
  [key: string]: unknown;
}

function isExtractedField(v: unknown): v is FieldLike {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    'value' in (v as object) &&
    'status' in (v as object) &&
    'confidence' in (v as object) &&
    Array.isArray((v as { evidence?: unknown }).evidence)
  );
}

function isEvidenceHolder(v: unknown): v is { evidence: EvidenceLike[]; [key: string]: unknown } {
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Array.isArray((v as { evidence?: unknown }).evidence) &&
    !('status' in (v as object))
  );
}

export interface VerificationSummary {
  total_quotes: number;
  verified_quotes: number;
  demoted_fields: string[];
  review_flags: string[];
}

export interface VerifyOutput extends Omit<ExtractOutput, 'extraction'> {
  extraction: Record<string, unknown>;
  verification: VerificationSummary;
}

export const handler = async (event: ExtractOutput): Promise<VerifyOutput> => {
  const bucket = env('DOCUMENTS_BUCKET');
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: event.textS3Key }));
  const normalized = JSON.parse(await obj.Body!.transformToString()) as NormalizedText;
  const pageText = new Map<number, string>();
  for (const page of normalized.pages) pageText.set(page.page, page.text);

  const summary: VerificationSummary = {
    total_quotes: 0,
    verified_quotes: 0,
    demoted_fields: [],
    review_flags: [],
  };

  function verifyEvidenceList(evidence: EvidenceLike[], path: string): boolean {
    let allVerified = true;
    for (const ev of evidence) {
      summary.total_quotes += 1;
      const page = typeof ev.page === 'number' ? pageText.get(ev.page) : undefined;
      const quote = typeof ev.quote === 'string' ? ev.quote : '';
      const ok = page != null && quote !== '' && quoteExistsInPage(page, quote);
      ev.verified = ok;
      if (ok) summary.verified_quotes += 1;
      else {
        allVerified = false;
        summary.review_flags.push(`${path}: quote not found on page ${ev.page ?? '?'}`);
      }
    }
    return allVerified;
  }

  function walk(value: unknown, path: string): unknown {
    if (isExtractedField(value)) {
      const allVerified = verifyEvidenceList(value.evidence, path);
      if (value.status === 'extracted' && (value.evidence.length === 0 || !allVerified)) {
        summary.demoted_fields.push(path);
        return {
          ...value,
          value: null,
          status: 'unknown',
          confidence: 0,
        };
      }
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, index) => walk(item, `${path}[${index}]`));
    }
    if (value && typeof value === 'object') {
      if (isEvidenceHolder(value)) {
        const allVerified = verifyEvidenceList(value.evidence, path);
        if (!allVerified) summary.review_flags.push(`${path}: evidence not fully verified`);
        return value;
      }
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'document_id' || key === 'document_type') {
          out[key] = child;
        } else {
          out[key] = walk(child, path ? `${path}.${key}` : key);
        }
      }
      return out;
    }
    return value;
  }

  const verifiedExtraction = walk(event.extraction, '') as Record<string, unknown>;
  return { ...event, extraction: verifiedExtraction, verification: summary };
};
