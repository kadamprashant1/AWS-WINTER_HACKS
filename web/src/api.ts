/** API client with a standalone demo mode backed by /demo-data.json. */
import { apiBase, getToken, liveConfigured } from './auth';

export const demoMode = !liveConfigured;

let demoCache: any | null = null;

async function loadDemo(): Promise<any> {
  if (!demoCache) {
    const res = await fetch('/demo-data.json');
    if (!res.ok) throw new Error('demo-data.json not found — run `npm run replay` first.');
    demoCache = await res.json();
  }
  return demoCache;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${apiBase}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getDashboard(): Promise<any> {
  if (demoMode) return (await loadDemo()).dashboard;
  return api('/dashboard');
}

export async function getFindings(): Promise<any[]> {
  if (demoMode) return (await loadDemo()).findings;
  return (await api<{ findings: any[] }>('/findings')).findings;
}

export async function getFinding(findingId: string): Promise<{ finding: any; evidence: any[] }> {
  if (demoMode) {
    const data = await loadDemo();
    const finding = data.findings.find((f: any) => f.finding_id === findingId);
    return { finding, evidence: finding?.evidence_quotes ?? [] };
  }
  return api(`/findings/${encodeURIComponent(findingId)}`);
}

export async function lifecycleAction(
  findingId: string,
  action: 'start_review' | 'confirm' | 'raise' | 'resolve' | 'dismiss',
  payload: { reason?: string; recoveredAmountMinor?: number } = {},
): Promise<any> {
  if (demoMode) {
    const data = await loadDemo();
    const finding = data.findings.find((f: any) => f.finding_id === findingId);
    if (!finding) throw new Error('Finding not found');
    if (action === 'dismiss' && !payload.reason) throw new Error('A dismissal reason is required.');
    const statusMap: Record<string, string> = {
      start_review: 'In review',
      confirm: 'Confirmed',
      raise: 'Raised with vendor',
      resolve: 'Resolved',
      dismiss: 'Dismissed',
    };
    finding.lifecycle_status = statusMap[action];
    if (action === 'dismiss') finding.dismissal_reason = payload.reason ?? null;
    if (action === 'resolve' && payload.recoveredAmountMinor != null) {
      finding.recovered_amount_minor = payload.recoveredAmountMinor;
    }
    return { finding };
  }
  return api(`/findings/${encodeURIComponent(findingId)}/lifecycle`, {
    method: 'POST',
    body: JSON.stringify({ action, ...payload }),
  });
}

export async function getDocuments(): Promise<any[]> {
  if (demoMode) return (await loadDemo()).documents;
  return (await api<{ documents: any[] }>('/documents')).documents;
}

export async function getContractExtraction(documentId: string): Promise<any | null> {
  if (demoMode) {
    const data = await loadDemo();
    return data.contract_extractions?.[documentId] ?? null;
  }
  const { document } = await api<{ document: any }>(`/documents/${encodeURIComponent(documentId)}`);
  return document.extraction ? { ...document.extraction, contract_reference: document.extraction.contract_reference?.value } : null;
}

export async function confirmDocument(
  documentId: string,
  payload: { acceptAll?: boolean; leaveUnknown?: string[]; corrections?: any[] },
): Promise<any> {
  if (demoMode) {
    const data = await loadDemo();
    const doc = data.documents.find((d: any) => d.document_id === documentId);
    if (doc) {
      doc.review_status = 'Confirmed';
      doc.critical_fields_confirmed = true;
    }
    return { documentId, review_status: 'Confirmed' };
  }
  return api(`/documents/${encodeURIComponent(documentId)}/confirm`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function uploadDocument(
  file: File,
  documentType: 'contract' | 'invoice' | 'renewal_notice',
  vendorId?: string,
): Promise<{ duplicate: boolean; documentId: string }> {
  if (demoMode) throw new Error('Uploads require the deployed AWS backend (demo mode is read-only).');
  const sha256 = await sha256Hex(file);
  const presign = await api<{
    duplicate: boolean;
    documentId: string;
    uploadUrl?: string;
  }>('/documents/presign', {
    method: 'POST',
    body: JSON.stringify({
      filename: file.name,
      size: file.size,
      contentType: file.type,
      sha256,
      documentType,
      vendorId: vendorId || null,
    }),
  });
  if (presign.duplicate) return { duplicate: true, documentId: presign.documentId };
  if (!presign.uploadUrl) throw new Error('No upload URL returned');
  const put = await fetch(presign.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': file.type },
    body: file,
  });
  if (!put.ok) throw new Error(`Upload to S3 failed (${put.status})`);
  await api(`/documents/${encodeURIComponent(presign.documentId)}/complete`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return { duplicate: false, documentId: presign.documentId };
}
