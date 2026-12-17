/** State-machine catch target: marks a Document Failed with error details. */
import { getItem, keys, putItem } from '../shared/ddb.js';

interface FailureEvent {
  documentId?: string;
  organizationId?: string;
  failure?: { Error?: string; Cause?: string };
  error?: { Error?: string; Cause?: string } | string;
  cause?: string;
}

export const handler = async (event: FailureEvent) => {
  const documentId = event.documentId;
  const organizationId = event.organizationId;
  if (!documentId || !organizationId) {
    console.error('mark-failed invoked without documentId/organizationId', event);
    return { ok: false };
  }
  const failure = event.failure ?? (typeof event.error === 'object' ? event.error : undefined);
  const errorName = failure?.Error ?? (typeof event.error === 'string' ? event.error : 'ProcessingError');
  const cause = failure?.Cause ?? event.cause ?? '';

  const docKey = keys.doc(organizationId, documentId);
  const doc = await getItem<Record<string, unknown>>(docKey.PK, docKey.SK);
  if (!doc) return { ok: false };
  await putItem({
    ...doc,
    processing_status: 'Failed',
    error_info: {
      step: String(doc.processing_status ?? 'Unknown'),
      error: errorName,
      message: String(cause).slice(0, 1500),
    },
    updated_at: new Date().toISOString(),
  });
  return { ok: true, documentId, processingStatus: 'Failed', error: errorName };
};
