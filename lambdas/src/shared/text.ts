/** Shared normalized OCR text shape written to S3 between pipeline steps. */
export interface PageLine {
  text: string;
  bbox?: { left: number; top: number; width: number; height: number };
}

export interface PageText {
  page: number;
  text: string;
  lines: PageLine[];
}

export interface NormalizedText {
  document_id: string;
  page_count: number;
  pages: PageText[];
}

/** Whitespace/case normalisation used for evidence quote verification (FR-03). */
export function normalizeForQuote(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function quoteExistsInPage(pageText: string, quote: string): boolean {
  const q = normalizeForQuote(quote);
  if (!q) return false;
  return normalizeForQuote(pageText).includes(q);
}
