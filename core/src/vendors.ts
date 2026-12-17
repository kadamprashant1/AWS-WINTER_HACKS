/**
 * Deterministic vendor-name normaliser and resolver (FR-05).
 */

const LEGAL_SUFFIXES = new Set([
  'pvt',
  'pvtltd',
  'private',
  'ltd',
  'limited',
  'llp',
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'co',
  'company',
  'plc',
]);

export function normalizeVendorName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  while (tokens.length > 0 && LEGAL_SUFFIXES.has(tokens[tokens.length - 1]!)) {
    tokens.pop();
  }
  return tokens.join(' ');
}

export interface VendorRef {
  vendor_id: string;
  display_name: string;
  aliases?: string[];
}

export type VendorResolution =
  | { status: 'matched'; vendor_id: string; matched_on: string }
  | { status: 'ambiguous'; candidates: Array<{ vendor_id: string; display_name: string }> }
  | { status: 'unmatched' };

/**
 * Resolve an extracted vendor name against stored vendors using the
 * deterministic normaliser plus stored aliases. Ambiguous matches return
 * all candidates so the UI can ask the user.
 */
export function resolveVendor(name: string, vendors: VendorRef[]): VendorResolution {
  const target = normalizeVendorName(name);
  if (!target) return { status: 'unmatched' };
  const matches = new Map<string, string>();
  for (const vendor of vendors) {
    const names = [vendor.display_name, ...(vendor.aliases ?? [])];
    for (const candidate of names) {
      if (normalizeVendorName(candidate) === target) {
        if (!matches.has(vendor.vendor_id)) matches.set(vendor.vendor_id, candidate);
      }
    }
  }
  if (matches.size === 1) {
    const first = [...matches.entries()][0]!;
    return { status: 'matched', vendor_id: first[0], matched_on: first[1] };
  }
  if (matches.size > 1) {
    return {
      status: 'ambiguous',
      candidates: [...matches.keys()].map((id) => {
        const vendor = vendors.find((v) => v.vendor_id === id)!;
        return { vendor_id: id, display_name: vendor.display_name };
      }),
    };
  }
  return { status: 'unmatched' };
}
