/**
 * Stage-6 explanation guard: every numeric token in an AI-written explanation
 * must belong to the finding's computed values. Pure functions, no LLM calls.
 */

const NUMERIC_TOKEN_RE = /-?\d[\d,]*(?:\.\d+)?/g;

/** Normalise a numeric string: strip commas and redundant trailing zeros. */
export function normalizeNumericToken(token: string): string {
  const cleaned = token.replace(/,/g, '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return cleaned;
  const negative = cleaned.startsWith('-');
  const [intPart = '0', fracPart = ''] = cleaned.replace('-', '').split('.');
  const intNorm = intPart.replace(/^0+(?=\d)/, '') || '0';
  const fracNorm = fracPart.replace(/0+$/, '');
  const body = fracNorm ? `${intNorm}.${fracNorm}` : intNorm;
  return negative && body !== '0' ? `-${body}` : body;
}

export function extractNumericTokens(text: string): string[] {
  const matches = text.match(NUMERIC_TOKEN_RE) ?? [];
  return matches.map(normalizeNumericToken);
}

/** Build the allowed numeric set from computed finding values. */
export function buildAllowedNumericSet(
  values: ReadonlyArray<string | number | bigint | null | undefined>,
): Set<string> {
  const set = new Set<string>();
  for (const value of values) {
    if (value == null) continue;
    if (typeof value === 'bigint') {
      set.add(value.toString());
      continue;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      set.add(normalizeNumericToken(value.toString()));
      continue;
    }
    const trimmed = value.trim();
    if (trimmed === '') continue;
    // Strings may themselves be numbers (e.g. "12.5" percent) or free text.
    if (/^-?[\d,]+(?:\.\d+)?$/.test(trimmed)) {
      set.add(normalizeNumericToken(trimmed));
    } else {
      for (const token of extractNumericTokens(trimmed)) set.add(token);
    }
  }
  // Minor-unit values are often displayed in major units; allow both forms.
  const extras: string[] = [];
  for (const token of set) {
    const n = Number(token);
    if (Number.isSafeInteger(n) && Math.abs(n) >= 100) {
      const major = normalizeNumericToken(String(n / 100));
      if (!set.has(major)) extras.push(major);
    }
  }
  for (const extra of extras) set.add(extra);
  return set;
}

export interface ExplanationCheck {
  valid: boolean;
  unexpected: string[];
}

export function validateExplanationNumbers(text: string, allowed: Set<string>): ExplanationCheck {
  const unexpected = new Set<string>();
  for (const token of extractNumericTokens(text)) {
    if (!allowed.has(token)) unexpected.add(token);
  }
  return { valid: unexpected.size === 0, unexpected: [...unexpected] };
}
