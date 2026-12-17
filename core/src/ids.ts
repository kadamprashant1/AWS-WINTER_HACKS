/**
 * Deterministic small hash (FNV-1a 64-bit) for stable, idempotent entity ids.
 * Pure TS so the same code runs in Node, Lambdas and the browser.
 */

const OFFSET_BASIS = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

export function fnv1a64(input: string): string {
  let hash = OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * PRIME) & MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function stableId(prefix: string, ...parts: Array<string | number | null | undefined>): string {
  const key = parts.map((p) => (p == null ? '' : String(p))).join('|');
  return `${prefix}_${fnv1a64(key)}`;
}
