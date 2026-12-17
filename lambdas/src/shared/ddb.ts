/**
 * DynamoDB single-table access helpers and key builders (§11.2).
 *
 * Key patterns (every record carries organization_id; org is always from the JWT):
 *   Entity by id             PK ORG#<org>  SK <TYPE>#<id>
 *   Documents (dedupe)       PK ORG#<org>  SK DOC#<sha256>          document_id = sha256
 *   Documents by sha (GSI2)  gsi2pk = sha256
 *   Findgs by risk/status    PK ORG#<org>  SK FINDING#<risk>#<status>#<id>
 *                            GSI1: gsi1pk = VENDOR#<vendor>, gsi1sk = STATUS#<status>#<risk>#<id>
 *   Evidence by finding      PK FINDING#<id>  SK EVIDENCE#<id>
 *   Contracts by deadline    GSI3: gsi3pk = CONTRACT_DEADLINE#<deadline>, gsi3sk = <contractId>
 *   Invoices by vendor+period GSI4: gsi4pk = INV#<vendorId>, gsi4sk = <periodStart>#<invoiceId>
 *   Reminders due            PK REMINDER  SK DATE#<date>#<id>; sparse GSI5: gsi5pk = REMINDER_DUE#<date>
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export const ddb = client;

export function tableName(): string {
  const name = process.env.TABLE_NAME;
  if (!name) throw new Error('TABLE_NAME env var is not set');
  return name;
}

export const keys = {
  entity: (org: string, type: string, id: string) => ({ PK: `ORG#${org}`, SK: `${type}#${id}` }),
  orgPk: (org: string) => `ORG#${org}`,
  doc: (org: string, sha256: string) => ({ PK: `ORG#${org}`, SK: `DOC#${sha256.toLowerCase()}` }),
  docPrefix: 'DOC#',
  finding: (org: string, risk: string, status: string, id: string) => ({
    PK: `ORG#${org}`,
    SK: `FINDING#${risk}#${status}#${id}`,
  }),
  findingPrefix: 'FINDING#',
  evidencePk: (findingId: string) => `FINDING#${findingId}`,
  evidenceSk: (evidenceId: string) => `EVIDENCE#${evidenceId}`,
  extractionRun: (org: string, runId: string) => ({ PK: `ORG#${org}`, SK: `EXTRACTION_RUN#${runId}` }),
  reminder: (date: string, id: string) => ({ PK: 'REMINDER', SK: `DATE#${date}#${id}` }),
  user: (sub: string) => ({ PK: `USER#${sub}`, SK: 'PROFILE' }),
  fieldCorrection: (org: string, id: string) => ({ PK: `ORG#${org}`, SK: `CORRECTION#${id}` }),
  findingEvent: (findingId: string, id: string) => ({ PK: `FINDING#${findingId}`, SK: `EVENT#${id}` }),
  audit: (org: string, id: string) => ({ PK: `ORG#${org}`, SK: `AUDIT#${id}` }),
};

export async function getItem<T = Record<string, unknown>>(pk: string, sk: string): Promise<T | null> {
  const out = await client.send(
    new GetCommand({ TableName: tableName(), Key: { PK: pk, SK: sk } }),
  );
  return (out.Item as T | undefined) ?? null;
}

export async function putItem(item: Record<string, unknown>): Promise<void> {
  await client.send(new PutCommand({ TableName: tableName(), Item: item }));
}

export async function deleteItem(pk: string, sk: string): Promise<void> {
  await client.send(new DeleteCommand({ TableName: tableName(), Key: { PK: pk, SK: sk } }));
}

/** Query the base table by partition key with an optional SK prefix. */
export async function queryByPk<T = Record<string, unknown>>(
  pk: string,
  skPrefix?: string,
  limit = 500,
): Promise<T[]> {
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new QueryCommand({
        TableName: tableName(),
        KeyConditionExpression: skPrefix ? 'PK = :pk AND begins_with(SK, :pre)' : 'PK = :pk',
        ExpressionAttributeValues: skPrefix ? { ':pk': pk, ':pre': skPrefix } : { ':pk': pk },
        ExclusiveStartKey: exclusiveStartKey,
        Limit: limit,
      }),
    );
    items.push(...((out.Items ?? []) as T[]));
    exclusiveStartKey = out.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}

const GSI_ATTRS: Record<string, [string, string]> = {
  GSI1: ['gsi1pk', 'gsi1sk'],
  GSI2: ['gsi2pk', 'gsi2sk'],
  GSI3: ['gsi3pk', 'gsi3sk'],
  GSI4: ['gsi4pk', 'gsi4sk'],
  GSI5: ['gsi5pk', 'gsi5sk'],
};

/** Query a GSI by partition key with an optional sort-key prefix. */
export async function queryGsi<T = Record<string, unknown>>(
  indexName: keyof typeof GSI_ATTRS,
  pkValue: string,
  skPrefix?: string,
): Promise<T[]> {
  const [pkAttr, skAttr] = GSI_ATTRS[indexName]!;
  const items: T[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const out = await client.send(
      new QueryCommand({
        TableName: tableName(),
        IndexName: indexName,
        KeyConditionExpression: skPrefix ? `${pkAttr} = :pk AND begins_with(${skAttr}, :pre)` : `${pkAttr} = :pk`,
        ExpressionAttributeValues: skPrefix ? { ':pk': pkValue, ':pre': skPrefix } : { ':pk': pkValue },
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    items.push(...((out.Items ?? []) as T[]));
    exclusiveStartKey = out.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return items;
}
