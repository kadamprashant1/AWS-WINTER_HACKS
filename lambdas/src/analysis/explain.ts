/**
 * Stage-6 explanation generator (§9): Bedrock receives only structured finding
 * facts + short quotes. Every numeric token must belong to the finding's
 * computed values; regenerate once, then fall back to a template.
 */
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import {
  buildAllowedNumericSet,
  validateExplanationNumbers,
  type FindingRecord,
} from '@contractleak/core';

const bedrock = new BedrockRuntimeClient({});

const SYSTEM_PROMPT = `You write short, plain-language explanations of audit findings for a finance user.
Use ONLY the structured facts and quotes provided. Do not introduce any number that is not present in the facts.
Be careful and non-accusatory: say "potential discrepancy" and "needs verification"; never assert fraud, wrongdoing or legal conclusions.
Keep it to 2-4 sentences. Do not give legal advice.`;

function allowedNumbersFor(finding: FindingRecord): Set<string> {
  const calc = finding.calculation;
  const values: Array<string | number | null | undefined> = [
    finding.amount_minor,
    finding.run_rate_annual_minor ?? null,
    finding.commitment_value_minor ?? null,
    finding.days_remaining ?? null,
    calc.result_minor,
    ...Object.values(calc.inputs),
  ];
  return buildAllowedNumericSet(values);
}

function templateExplanation(finding: FindingRecord): string {
  return finding.description;
}

export async function generateExplanation(
  finding: FindingRecord,
  modelId: string,
): Promise<{ text: string; source: 'bedrock' | 'template' }> {
  const allowed = allowedNumbersFor(finding);
  const facts = {
    type: finding.type,
    category: finding.category,
    risk_level: finding.risk_level,
    verification_status: finding.verification_status,
    amount_minor: finding.amount_minor,
    impact_bucket: finding.impact_bucket,
    currency: finding.currency,
    calculation: {
      inputs: finding.calculation.inputs,
      formula: finding.calculation.formula,
      result_minor: finding.calculation.result_minor,
      assumptions: finding.calculation.assumptions,
    },
    quotes: (finding.evidence_quotes ?? []).slice(0, 4).map((e) => ({ page: e.page, quote: e.quote })),
  };
  const userText = `Structured finding facts (JSON):\n<facts>\n${JSON.stringify(facts)}\n</facts>\n\nAvailable numbers you may mention: ${[...allowed].join(', ')}\n\nWrite the explanation.`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await bedrock.send(
        new ConverseCommand({
          modelId,
          system: [{ text: SYSTEM_PROMPT }],
          messages: [{ role: 'user', content: [{ text: userText }] }],
          inferenceConfig: { temperature: 0.2, maxTokens: 300 },
        }),
      );
      const content = response.output?.message?.content ?? [];
      const text = content
        .map((block) => block.text ?? '')
        .join(' ')
        .trim();
      if (!text) continue;
      const check = validateExplanationNumbers(text, allowed);
      if (check.valid) return { text, source: 'bedrock' };
      console.warn('Explanation contained numbers outside the allowed set', check.unexpected);
    } catch (err) {
      console.warn('Bedrock explanation attempt failed', err);
    }
  }
  return { text: templateExplanation(finding), source: 'template' };
}
