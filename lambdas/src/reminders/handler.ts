/**
 * Daily deadline reminder job (FR-15, P1): EventBridge Scheduler → this Lambda.
 * Default reminder offsets 30/14/7/3 days before the CONTRACTUAL notice
 * deadline. Stores Reminder state + sparse GSI5 (REMINDER_DUE#date) and
 * publishes to SNS.
 */
import crypto from 'node:crypto';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { computeNoticeDeadline, formatINR } from '@contractleak/core';
import { ddb, getItem, keys, tableName } from '../shared/ddb.js';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';

const sns = new SNSClient({});
const DEFAULT_OFFSETS = [30, 14, 7, 3];

type Item = Record<string, any>;

export const handler = async (event: { as_of?: string; offsets?: number[] } = {}) => {
  const asOf = event.as_of ?? process.env.DEMO_AS_OF ?? new Date().toISOString().slice(0, 10);
  const offsets = (event.offsets ?? (process.env.REMINDER_OFFSETS?.split(',').map(Number) ?? DEFAULT_OFFSETS))
    .filter((n) => Number.isFinite(n) && n >= 0);
  const topicArn = process.env.REMINDER_TOPIC_ARN;
  const appUrl = process.env.APP_BASE_URL ?? '';

  // Sparse-ish scan over contracts (single-table; small dataset for the MVP).
  const scan = await ddb.send(
    new ScanCommand({
      TableName: tableName(),
      FilterExpression: 'entity_type = :t AND auto_renewal = :a',
      ExpressionAttributeValues: { ':t': 'Contract', ':a': true },
    }),
  );
  const contracts = (scan.Items ?? []) as Item[];

  const results: Array<{ contract_id: string; sent: number; deadline: string | null }> = [];

  for (const c of contracts) {
    const np = c.notice_period ?? null;
    const notice = computeNoticeDeadline(
      {
        expiration_date: c.expiration_date ?? null,
        effective_date: c.effective_date ?? null,
        term_months: c.term_months ?? null,
        expiration_derived: c.expiration_derived === true,
        auto_renewal: c.auto_renewal ?? null,
        renewal_term_months: c.renewal_term_months ?? null,
        renewal_date: c.renewal_date ?? null,
        notice_period_value: np?.value ?? null,
        notice_period_unit: np?.unit ?? null,
        notice_period_day_type: np?.day_type ?? null,
        notice_period_reference_point: np?.reference_point ?? null,
        notice_method: c.notice_method ?? np?.method ?? null,
        notice_ambiguous: c.notice_ambiguous === true || np?.ambiguous === true,
      },
      asOf,
    );
    if (!notice.contractual_deadline || notice.days_remaining == null) {
      results.push({ contract_id: c.contract_id, sent: 0, deadline: null });
      continue;
    }
    const deadline = notice.contractual_deadline;
    let sent = 0;

    for (const offset of offsets) {
      if (notice.days_remaining > offset || notice.days_remaining < 0) continue;
      const reminderDate = new Date(Date.parse(`${deadline}T00:00:00Z`) - offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const reminderId = `${c.contract_id}#${offset}`;
      const { PK, SK } = keys.reminder(deadline, reminderId);
      const existing = await getItem<Item>(PK, SK);
      if (existing?.notification_status === 'sent') continue;

      const method = notice.notice_method ?? 'the method stated in the contract';
      const commitment = c.renewal_value_minor != null ? ` Renewal value: ${formatINR(c.renewal_value_minor)}.` : '';
      const message = `ContractLeak reminder: ${c.contract_reference ?? c.contract_id} auto-renews. Contractual notice deadline ${deadline} (${notice.days_remaining} day(s) from ${asOf}). Send notice via ${method}.${commitment}${appUrl ? ` Evidence: ${appUrl}/findings?contract=${c.contract_id}` : ''}`;

      let notificationStatus = 'logged';
      if (topicArn) {
        try {
          await sns.send(
            new PublishCommand({
              TopicArn: topicArn,
              Subject: `ContractLeak reminder: ${c.contract_reference ?? c.contract_id} notice due ${deadline}`,
              Message: message,
            }),
          );
          notificationStatus = 'sent';
        } catch (err) {
          console.error('SNS publish failed', err);
          notificationStatus = 'failed';
        }
      } else {
        console.log(message);
      }

      const reminderItem: Item = {
        PK,
        SK,
        gsi5pk: `REMINDER_DUE#${reminderDate}`,
        gsi5sk: reminderId,
        entity_type: 'Reminder',
        reminder_id: reminderId,
        organization_id: c.organization_id,
        contract_id: c.contract_id,
        contractual_deadline: deadline,
        reminder_date: reminderDate,
        offset_days: offset,
        reminder_date_calculated: reminderDate,
        due_date: reminderDate,
        notice_method: method,
        message,
        status: 'due',
        notification_status: notificationStatus,
        created_at: new Date().toISOString(),
      };
      await ddb.send(new PutCommand({ TableName: tableName(), Item: reminderItem }));
      if (notificationStatus === 'sent') sent += 1;
    }
    results.push({ contract_id: c.contract_id, sent, deadline });
  }

  return { as_of: asOf, contracts_checked: contracts.length, reminders_sent: results.reduce((s, r) => s + r.sent, 0), results };
};

// keep crypto import referenced (used for future idempotency tokens)
void crypto;
