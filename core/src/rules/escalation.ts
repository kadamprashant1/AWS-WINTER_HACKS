/**
 * Escalation rule (§8.5, FR-08).
 * Expected price for contract year n (1-based):
 *   compounding: base × (1 + rate)^(n−1)
 *   linear:      base × (1 + rate × (n−1))
 * All arithmetic is exact integer/rational; rounding happens once, half-up.
 */

import { parseDecimal, roundDivide } from '../money.js';

export type EscalationMode = 'compounding' | 'linear' | 'unspecified';

export interface EscalationTermsInput {
  type?: 'fixed_percent' | 'index' | 'cap' | string | null;
  rate_percent?: string | number | null;
  frequency?: string | null;
  compounding?: boolean | null;
  cap_percent?: string | number | null;
  floor_percent?: string | number | null;
  trigger?: string | null;
}

export interface PriceScheduleRow {
  year: number;
  compounding_minor: bigint;
  linear_minor: bigint;
}

function growthFraction(ratePercent: string | number): { rateNum: bigint; rateDen: bigint } {
  const p = parseDecimal(ratePercent);
  // ratePercent is a percentage: rate = num / (den * 100)
  return { rateNum: p.num, rateDen: p.den * 100n };
}

export function expectedEscalatedPrice(
  baseMinor: bigint,
  ratePercent: string | number,
  contractYear: number,
  mode: 'compounding' | 'linear',
): bigint {
  if (!Number.isInteger(contractYear) || contractYear < 1) {
    throw new Error(`Contract year must be a positive integer, got ${contractYear}`);
  }
  const k = BigInt(contractYear - 1);
  const { rateNum, rateDen } = growthFraction(ratePercent);

  if (mode === 'compounding') {
    const factorNum = (rateDen + rateNum) ** k;
    const factorDen = rateDen ** k;
    return roundDivide(baseMinor * factorNum, factorDen);
  }
  // Linear on the base price: base × (1 + rate × k)
  return roundDivide(baseMinor * (rateDen + rateNum * k), rateDen);
}

function applyCapFloor(
  priceMinor: bigint,
  baseMinor: bigint,
  capPercent?: string | number | null,
  floorPercent?: string | number | null,
): { price: bigint; notes: string[] } {
  let price = priceMinor;
  const notes: string[] = [];
  if (capPercent != null && capPercent !== '') {
    const { rateNum, rateDen } = growthFraction(capPercent);
    const cap = roundDivide(baseMinor * (rateDen + rateNum), rateDen);
    if (price > cap) {
      price = cap;
      notes.push(`Price capped by the clause's ${capPercent}% cap.`);
    }
  }
  if (floorPercent != null && floorPercent !== '') {
    const { rateNum, rateDen } = growthFraction(floorPercent);
    const floor = roundDivide(baseMinor * (rateDen + rateNum), rateDen);
    if (price < floor) {
      price = floor;
      notes.push(`Price raised to the clause's ${floorPercent}% floor.`);
    }
  }
  return { price, notes };
}

export function expectedPriceSchedule(
  baseMinor: bigint,
  ratePercent: string | number,
  years: number,
): PriceScheduleRow[] {
  const rows: PriceScheduleRow[] = [];
  for (let year = 1; year <= years; year += 1) {
    rows.push({
      year,
      compounding_minor: expectedEscalatedPrice(baseMinor, ratePercent, year, 'compounding'),
      linear_minor: expectedEscalatedPrice(baseMinor, ratePercent, year, 'linear'),
    });
  }
  return rows;
}

export interface EscalationCheckInput {
  base_minor: bigint;
  rate_percent: string | number;
  /** Contract year the actual price applies to (Year 1 = base year). */
  contract_year: number;
  mode: EscalationMode;
  actual_price_minor: bigint;
  cap_percent?: string | number | null;
  floor_percent?: string | number | null;
  tolerance_minor?: bigint;
  source: 'invoice' | 'renewal_notice';
}

export interface EscalationCheckResult {
  outcome: 'finding' | 'no_finding' | 'not_applicable';
  expected_minor: bigint;
  expected_compounding_minor: bigint;
  expected_linear_minor: bigint;
  actual_minor: bigint;
  /** positive = above contractual expectation */
  variance_minor: bigint;
  schedule: PriceScheduleRow[];
  status: 'Potential' | 'Informational';
  assumptions: string[];
}

export function checkEscalationVariance(input: EscalationCheckInput): EscalationCheckResult {
  const tolerance = input.tolerance_minor ?? 100n;
  const assumptions: string[] = [];
  const comp = expectedEscalatedPrice(input.base_minor, input.rate_percent, input.contract_year, 'compounding');
  const lin = expectedEscalatedPrice(input.base_minor, input.rate_percent, input.contract_year, 'linear');

  let expected: bigint;
  if (input.mode === 'compounding') {
    expected = comp;
    assumptions.push('Escalation clause specifies compounding annually.');
  } else if (input.mode === 'linear') {
    expected = lin;
    assumptions.push('Escalation clause specifies simple/linear annual increase on the base price.');
  } else {
    // Clause does not state how the increase applies: show both, stay Potential,
    // and only flag an excess above the highest contractual expectation.
    expected = comp >= lin ? comp : lin;
    assumptions.push(
      'Escalation clause does not state whether increases compound or apply linearly; both schedules are shown and the finding stays Potential.',
    );
  }

  const clamped = applyCapFloor(expected, input.base_minor, input.cap_percent, input.floor_percent);
  expected = clamped.price;
  assumptions.push(...clamped.notes);

  const variance = input.actual_price_minor - expected;
  const absVariance = variance < 0n ? -variance : variance;
  const schedule = expectedPriceSchedule(
    input.base_minor,
    input.rate_percent,
    Math.max(input.contract_year + 1, 3),
  );

  if (absVariance <= tolerance) {
    return {
      outcome: 'no_finding',
      expected_minor: expected,
      expected_compounding_minor: comp,
      expected_linear_minor: lin,
      actual_minor: input.actual_price_minor,
      variance_minor: 0n,
      schedule,
      status: 'Potential',
      assumptions,
    };
  }

  if (variance < 0n) {
    // Billed/renewal price is below the contractual ceiling — not leakage.
    assumptions.push('Actual price is below the contractual expectation; no leakage finding raised.');
    return {
      outcome: 'no_finding',
      expected_minor: expected,
      expected_compounding_minor: comp,
      expected_linear_minor: lin,
      actual_minor: input.actual_price_minor,
      variance_minor: variance,
      schedule,
      status: 'Potential',
      assumptions,
    };
  }

  return {
    outcome: 'finding',
    expected_minor: expected,
    expected_compounding_minor: comp,
    expected_linear_minor: lin,
    actual_minor: input.actual_price_minor,
    variance_minor: variance,
    schedule,
    status: 'Potential',
    assumptions,
  };
}
