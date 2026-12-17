import { useEffect, useMemo, useState } from 'react';
import {
  confirmDocument,
  demoMode,
  getContractExtraction,
  getDashboard,
  getDocuments,
  getFinding,
  getFindings,
  lifecycleAction,
  uploadDocument,
} from './api';
import { getToken, handleAuthCallback, liveConfigured, login, logout } from './auth';

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

function fmtINR(minor: number | null | undefined): string {
  if (minor == null) return '—';
  const neg = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const major = Math.floor(abs / 100);
  const frac = abs % 100;
  const digits = groupIndian(String(major));
  const s = frac ? `${digits}.${String(frac).padStart(2, '0')}` : digits;
  return `${neg ? '-' : ''}₹${s}`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  } catch {
    return iso;
  }
}

function riskBadge(risk: string): string {
  switch (risk) {
    case 'High':
      return 'bg-red-100 text-red-800 border-red-200';
    case 'Medium':
      return 'bg-amber-100 text-amber-800 border-amber-200';
    case 'Low':
      return 'bg-yellow-50 text-yellow-800 border-yellow-200';
    case 'Needs review':
      return 'bg-purple-100 text-purple-800 border-purple-200';
    case 'Informational':
      return 'bg-sky-100 text-sky-800 border-sky-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function statusBadge(status: string): string {
  switch (status) {
    case 'Verified difference':
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    case 'Potential':
      return 'bg-amber-100 text-amber-800 border-amber-200';
    case 'Not comparable':
      return 'bg-purple-100 text-purple-800 border-purple-200';
    case 'Informational':
      return 'bg-sky-100 text-sky-800 border-sky-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

function Badge({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${className}`}>
      {children}
    </span>
  );
}

type Tab = 'dashboard' | 'documents' | 'confirm' | 'findings';

export default function App() {
  const [tab, setTab] = useState<Tab>('dashboard');
  const [dashboard, setDashboard] = useState<any>(null);
  const [findings, setFindings] = useState<any[]>([]);
  const [documents, setDocuments] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(null);
  const [authed, setAuthed] = useState(demoMode || Boolean(getToken()));

  async function refresh() {
    try {
      setLoading(true);
      setError(null);
      const [d, f, docs] = await Promise.all([getDashboard(), getFindings(), getDocuments()]);
      setDashboard(d);
      setFindings(f);
      setDocuments(docs);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    (async () => {
      if (demoMode) {
        await refresh();
        return;
      }
      if (window.location.search.includes('code=')) {
        const ok = await handleAuthCallback();
        setAuthed(Boolean(ok || getToken()));
      }
      if (getToken()) await refresh();
      else setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!demoMode && !authed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <div className="mb-1 text-sm font-semibold uppercase tracking-wider text-indigo-600">ContractLeak</div>
          <h1 className="text-2xl font-bold text-slate-900">Audit contracts and invoices with evidence</h1>
          <p className="mt-2 text-sm text-slate-600">
            Sign in with your organization account to upload documents, confirm key terms and review findings.
          </p>
          {liveConfigured ? (
            <button
              onClick={() => void login()}
              className="mt-6 w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Sign in with Cognito
            </button>
          ) : (
            <p className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              Live mode is not configured. Set VITE_COGNITO_DOMAIN, VITE_COGNITO_CLIENT_ID and VITE_API_URL, or run
              in demo mode.
            </p>
          )}
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'documents', label: 'Documents' },
    { id: 'confirm', label: 'Confirm key terms' },
    { id: 'findings', label: 'Findings' },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 text-sm font-black">CL</div>
            <div>
              <div className="text-sm font-bold leading-tight">ContractLeak</div>
              <div className="text-[11px] text-slate-400">contract × invoice audit</div>
            </div>
          </div>
          <nav className="flex flex-wrap gap-1">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => {
                  setTab(t.id);
                  if (t.id !== 'findings') setSelectedFindingId(null);
                }}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  tab === t.id ? 'bg-white/15 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-xs text-slate-300">
            <span className="rounded-full border border-slate-600 px-2 py-0.5">
              {demoMode ? 'Demo replay data' : 'Live'}
            </span>
            {dashboard?.as_of && <span>as of {fmtDate(dashboard.as_of)}</span>}
            {!demoMode && (
              <button onClick={() => logout()} className="text-slate-300 underline hover:text-white">
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>

      {demoMode && (
        <div className="border-b border-indigo-100 bg-indigo-50 px-4 py-2 text-center text-xs text-indigo-900">
          Standalone demo mode — data computed by the deterministic ContractLeak engine over the synthetic golden
          dataset (Acme Technologies). Deploy the AWS stack and set VITE_API_URL for live uploads.
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}
        {loading && !dashboard ? (
          <div className="py-24 text-center text-sm text-slate-500">Loading workspace…</div>
        ) : tab === 'dashboard' && dashboard ? (
          <DashboardView
            dashboard={dashboard}
            onOpenFinding={(id) => {
              setSelectedFindingId(id);
              setTab('findings');
            }}
          />
        ) : tab === 'documents' ? (
          <DocumentsView documents={documents} onUploaded={refresh} />
        ) : tab === 'confirm' ? (
          <ConfirmTermsView documents={documents} onConfirmed={refresh} />
        ) : tab === 'findings' ? (
          selectedFindingId ? (
            <FindingDetailView
              findingId={selectedFindingId}
              onBack={() => setSelectedFindingId(null)}
              onChanged={refresh}
            />
          ) : (
            <FindingsListView
              findings={findings}
              onOpen={(id) => setSelectedFindingId(id)}
            />
          )
        ) : (
          <div className="py-24 text-center text-sm text-slate-500">No data available.</div>
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function StatCard({ label, value, sub, tone = 'default' }: { label: string; value: string; sub?: React.ReactNode; tone?: string }) {
  const toneClass =
    tone === 'green'
      ? 'border-emerald-200 bg-emerald-50'
      : tone === 'amber'
        ? 'border-amber-200 bg-amber-50'
        : 'border-slate-200 bg-white';
  return (
    <div className={`rounded-2xl border p-4 shadow-sm ${toneClass}`}>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="num mt-1 text-2xl font-bold text-slate-900">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-600">{sub}</div>}
    </div>
  );
}

function DashboardView({ dashboard, onOpenFinding }: { dashboard: any; onOpenFinding: (id: string) => void }) {
  const h = dashboard.headline;
  const b = h.buckets;
  const [autoOnly, setAutoOnly] = useState(false);

  const contractsTable = useMemo(() => {
    const rows = (dashboard.contracts_table ?? []).map((c: any) => ({
      ...c,
      vendor_name: c.vendor_name ?? c.vendor_id,
    }));
    return autoOnly ? rows.filter((c: any) => c.auto_renewal === true) : rows;
  }, [dashboard.contracts_table, autoOnly]);

  const contractRows = contractsTable.length > 0 ? contractsTable : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Dashboard</h1>
          <p className="text-sm text-slate-600">
            Answers Q1–Q6 from stored findings — every number drills down to evidence.
          </p>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Potential savings"
          value={fmtINR(h.potential_savings_minor)}
          tone="green"
          sub={
            <span>
              Recoverable {fmtINR(b.Recoverable)} · Avoidable {fmtINR(b.Avoidable)}
              {b['Commitment at risk'] ? ` · Commitment at risk ${fmtINR(b['Commitment at risk'])}` : ''}
            </span>
          }
        />
        <StatCard
          label="Renewal commitments (90 days)"
          value={fmtINR(h.renewal_commitments_90d_minor)}
          sub={`Run-rate projection ${fmtINR(b['Run-rate'])}/yr — shown separately, never added`}
        />
        <StatCard
          label="Notice deadlines next 30 days"
          value={String(h.notice_deadlines_next_30_days)}
          tone={h.notice_deadlines_next_30_days > 0 ? 'amber' : 'default'}
          sub="Contractual deadlines, not internal reminders"
        />
        <StatCard
          label="Open findings by risk"
          value={`${h.open_findings_by_risk.High ?? 0} High · ${h.open_findings_by_risk.Medium ?? 0} Med`}
          sub={`Low ${h.open_findings_by_risk.Low ?? 0} · Needs review ${h.open_findings_by_risk['Needs review'] ?? 0}`}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="lg:col-span-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Needs your attention</h2>
          <p className="mb-3 text-xs text-slate-500">Sorted by urgency × money at stake.</p>
          <div className="divide-y divide-slate-100">
            {(dashboard.needs_attention ?? []).length === 0 && (
              <div className="py-6 text-sm text-slate-500">Nothing open — no actionable findings.</div>
            )}
            {(dashboard.needs_attention ?? []).map((item: any) => (
              <button
                key={item.finding_id}
                onClick={() => onOpenFinding(item.finding_id)}
                className="flex w-full items-center gap-3 py-3 text-left hover:bg-slate-50"
              >
                <Badge className={riskBadge(item.risk_level)}>{item.risk_level}</Badge>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{item.type}</div>
                  <div className="truncate text-xs text-slate-500">
                    {item.vendor_name}
                    {item.notice_deadline ? ` · deadline ${fmtDate(item.notice_deadline)} (${item.days_remaining} days)` : ''}
                    {item.verification_status ? ` · ${item.verification_status}` : ''}
                  </div>
                </div>
                <div className="num text-sm font-semibold">{item.amount_display ?? '—'}</div>
              </button>
            ))}
          </div>
        </section>

        <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Savings summary (Q6)</h2>
          <p className="mb-3 text-xs text-slate-500">Separate, labelled buckets — never one inflated number.</p>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-600">Recoverable</dt>
              <dd className="num font-semibold">{fmtINR(b.Recoverable)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-600">Avoidable</dt>
              <dd className="num font-semibold">{fmtINR(b.Avoidable)}</dd>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2">
              <dt className="font-semibold">Potential savings</dt>
              <dd className="num font-bold text-emerald-700">{fmtINR(h.potential_savings_minor)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-600">Run-rate impact (projection)</dt>
              <dd className="num font-medium text-slate-700">{fmtINR(b['Run-rate'])}/yr</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-600">Commitment at risk</dt>
              <dd className="num font-medium text-slate-700">
                {fmtINR(b['Commitment at risk'])}
                <span className="block text-right text-[11px] font-normal text-slate-400">only if marked cancel/renegotiate</span>
              </dd>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2">
              <dt className="text-slate-600">Renewal commitments 90d</dt>
              <dd className="num font-medium">{fmtINR(h.renewal_commitments_90d_minor)}</dd>
            </div>
          </dl>
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Renewal & notice timeline (Q1, Q5)</h2>
          <p className="mb-3 text-xs text-slate-500">Sorted by contractual notice deadline.</p>
          {(dashboard.renewal_timeline ?? []).length === 0 ? (
            <div className="py-4 text-sm text-slate-500">No approaching notice deadlines.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">Vendor</th>
                    <th className="py-2 pr-3">Notice deadline</th>
                    <th className="py-2 pr-3">Reminder</th>
                    <th className="py-2 pr-3">Days</th>
                    <th className="py-2 pr-3">Method</th>
                    <th className="py-2 text-right">Commitment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dashboard.renewal_timeline.map((r: any) => (
                    <tr key={r.finding_id}>
                      <td className="py-2 pr-3 font-medium">{r.vendor_name}</td>
                      <td className="py-2 pr-3">{fmtDate(r.notice_deadline)}</td>
                      <td className="py-2 pr-3 text-slate-500">{fmtDate(r.reminder_date)}</td>
                      <td className="py-2 pr-3">
                        <Badge className={riskBadge(r.risk_level)}>{r.days_remaining}d</Badge>
                      </td>
                      <td className="py-2 pr-3 text-slate-600">{r.notice_method ?? '—'}</td>
                      <td className="num py-2 text-right">{fmtINR(r.commitment_value_minor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Billing discrepancies by vendor (Q2, Q4)</h2>
          <p className="mb-3 text-xs text-slate-500">Actionable findings only; Not comparable excluded.</p>
          {(dashboard.discrepancies_by_vendor ?? []).length === 0 ? (
            <div className="py-4 text-sm text-slate-500">No billing discrepancies.</div>
          ) : (
            <div className="space-y-3">
              {dashboard.discrepancies_by_vendor.map((v: any) => (
                <div key={v.vendor_id} className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium">{v.vendor_name}</div>
                    <div className="text-xs text-slate-500">
                      {v.findings} finding{v.findings === 1 ? '' : 's'}
                    </div>
                  </div>
                  <div className="num text-sm font-semibold">{fmtINR(v.total_minor)}</div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="lg:col-span-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">Contracts (Q3)</h2>
              <p className="text-xs text-slate-500">Auto-renewing contracts are the default renewal trap.</p>
            </div>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input type="checkbox" checked={autoOnly} onChange={(e) => setAutoOnly(e.target.checked)} />
              Auto-renews only
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Vendor</th>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Auto-renews</th>
                  <th className="py-2 pr-3">Notice</th>
                  <th className="py-2 text-right">Renewal value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {contractRows.map((c: any) => (
                  <tr key={c.contract_id}>
                    <td className="py-2 pr-3 font-medium">{c.vendor_name ?? c.vendor_id}</td>
                    <td className="py-2 pr-3 text-slate-600">{c.contract_reference}</td>
                    <td className="py-2 pr-3">{fmtDate(c.expiration_date)}</td>
                    <td className="py-2 pr-3">
                      {c.auto_renewal === true ? (
                        <Badge className="bg-red-50 text-red-700 border-red-200">Auto-renews</Badge>
                      ) : c.auto_renewal === false ? (
                        <span className="text-slate-500">No</span>
                      ) : (
                        <span className="text-slate-400">Unknown</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-600">
                      {c.notice_period?.value ? `${c.notice_period.value} ${c.notice_period.unit}` : '—'}
                    </td>
                    <td className="num py-2 text-right">{fmtINR(c.renewal_value_minor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Coverage</h2>
          <p className="mb-3 text-xs text-slate-500">What the system has and has not checked.</p>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-600">Documents processed</dt>
              <dd className="font-semibold">{dashboard.coverage?.documents_processed ?? 0}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-600">Awaiting review</dt>
              <dd className="font-semibold">{dashboard.coverage?.awaiting_review ?? 0}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-600">Failed</dt>
              <dd className="font-semibold">{dashboard.coverage?.failed ?? 0}</dd>
            </div>
            <div className="border-t border-slate-100 pt-2">
              <dt className="text-slate-600">Vendors with contracts but no invoices</dt>
              <dd className="font-medium">
                {(dashboard.coverage?.vendors_with_contracts_no_invoices ?? []).join(', ') || 'None'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-600">Vendors with invoices but no contracts</dt>
              <dd className="font-medium">
                {(dashboard.coverage?.vendors_with_invoices_no_contracts ?? []).join(', ') || 'None'}
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Findings list & detail
// ---------------------------------------------------------------------------

function FindingsListView({ findings, onOpen }: { findings: any[]; onOpen: (id: string) => void }) {
  const [risk, setRisk] = useState('All');
  const risks = ['All', 'High', 'Medium', 'Low', 'Needs review', 'Informational'];
  const rows = findings
    .filter((f) => risk === 'All' || f.risk_level === risk)
    .slice()
    .sort((a, b) => {
      const order: Record<string, number> = { High: 0, Medium: 1, Low: 2, 'Needs review': 3, Informational: 4 };
      return (order[a.risk_level] ?? 9) - (order[b.risk_level] ?? 9) || Math.abs(b.amount_minor ?? 0) - Math.abs(a.amount_minor ?? 0);
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Findings</h1>
          <p className="text-sm text-slate-600">
            {findings.length} findings — every one traceable to a quote, a page and a deterministic calculation.
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {risks.map((r) => (
            <button
              key={r}
              onClick={() => setRisk(r)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${
                risk === r ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">Risk</th>
                <th className="px-4 py-3">Verification</th>
                <th className="px-4 py-3">Bucket</th>
                <th className="px-4 py-3">Lifecycle</th>
                <th className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((f) => (
                <tr key={f.finding_id} onClick={() => onOpen(f.finding_id)} className="cursor-pointer hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="font-medium">{f.type}</div>
                    <div className="max-w-md truncate text-xs text-slate-500">{f.description}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">{f.vendor_name ?? f.vendor_id}</td>
                  <td className="px-4 py-3">
                    <Badge className={riskBadge(f.risk_level)}>{f.risk_level}</Badge>
                  </td>
                  <td className="px-4 py-3">
                    <Badge className={statusBadge(f.verification_status)}>{f.verification_status}</Badge>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{f.impact_bucket ?? '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{f.lifecycle_status}</td>
                  <td className="num px-4 py-3 text-right font-semibold">
                    {f.amount_minor != null ? fmtINR(f.amount_minor) : '—'}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                    No findings for this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function FindingDetailView({ findingId, onBack, onChanged }: { findingId: string; onBack: () => void; onChanged: () => Promise<void> | void }) {
  const [finding, setFinding] = useState<any>(null);
  const [evidence, setEvidence] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    const data = await getFinding(findingId);
    setFinding(data.finding);
    setEvidence(data.evidence ?? []);
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findingId]);

  async function act(action: 'confirm' | 'raise' | 'resolve' | 'dismiss') {
    try {
      setBusy(true);
      setMessage(null);
      const payload: { reason?: string; recoveredAmountMinor?: number } = {};
      if (action === 'dismiss') {
        const reason = window.prompt('Dismissal reason (required, e.g. "approved amendment"):');
        if (!reason) return;
        payload.reason = reason;
      }
      if (action === 'resolve') {
        const raw = window.prompt('Amount actually recovered/avoided in ₹ (optional, leave blank to skip):');
        if (raw && raw.trim() !== '') {
          const num = Number(raw.replace(/,/g, ''));
          if (Number.isFinite(num) && num >= 0) payload.recoveredAmountMinor = Math.round(num * 100);
        }
      }
      await lifecycleAction(findingId, action, payload);
      await load();
      await onChanged();
      setMessage(`Finding marked ${action === 'raise' ? 'Raised with vendor' : action === 'confirm' ? 'Confirmed' : action === 'resolve' ? 'Resolved' : 'Dismissed'}.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!finding) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500 shadow-sm">
        Loading finding…
      </div>
    );
  }

  const calc = finding.calculation ?? { inputs: {}, formula: '', assumptions: [] };

  return (
    <div className="space-y-5">
      <button onClick={onBack} className="text-sm font-medium text-indigo-600 hover:underline">
        ← Back to findings
      </button>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {finding.category} · {finding.type}
            </div>
            <h1 className="mt-1 text-2xl font-bold">{finding.vendor_name ?? finding.vendor_id}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Badge className={riskBadge(finding.risk_level)}>{finding.risk_level} risk</Badge>
              <Badge className={statusBadge(finding.verification_status)}>{finding.verification_status}</Badge>
              {finding.impact_bucket && (
                <Badge className="border-slate-200 bg-slate-100 text-slate-700">{finding.impact_bucket}</Badge>
              )}
              <Badge className="border-slate-200 bg-white text-slate-600">Lifecycle: {finding.lifecycle_status}</Badge>
              <span className="text-xs text-slate-400">rule {finding.rule_version}</span>
            </div>
          </div>
          {finding.amount_minor != null && (
            <div className="text-right">
              <div className="text-xs uppercase text-slate-500">Amount at issue</div>
              <div className="num text-3xl font-bold">{fmtINR(finding.amount_minor)}</div>
              {finding.run_rate_annual_minor != null && finding.run_rate_annual_minor > 0 && (
                <div className="num text-xs text-slate-500">
                  Run-rate projection {fmtINR(finding.run_rate_annual_minor)}/yr (separate)
                </div>
              )}
            </div>
          )}
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-700">{finding.description}</p>

        {message && <div className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{message}</div>}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            disabled={busy}
            onClick={() => void act('confirm')}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            Confirm
          </button>
          <button
            disabled={busy}
            onClick={() => void act('raise')}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Raise with vendor
          </button>
          <button
            disabled={busy}
            onClick={() => void act('resolve')}
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Resolve…
          </button>
          <button
            disabled={busy}
            onClick={() => void act('dismiss')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Dismiss with reason…
          </button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Calculation (deterministic — no LLM)</h2>
          <p className="mt-1 rounded-lg bg-slate-50 p-3 font-mono text-xs text-slate-700">{calc.formula}</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-1.5 pr-3">Input</th>
                  <th className="py-1.5 text-right">Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {Object.entries(calc.inputs ?? {}).map(([k, v]) => (
                  <tr key={k}>
                    <td className="py-1.5 pr-3 font-mono text-xs text-slate-600">{k}</td>
                    <td className="num py-1.5 text-right text-sm">
                      {typeof v === 'number' && /(minor|amount|price|subtotal|tax|difference|run_rate|sales|commitment)/.test(k) && Math.abs(v) >= 100
                        ? `${v} (${fmtINR(v)})`
                        : String(v)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {calc.assumptions?.length > 0 && (
            <div className="mt-3">
              <div className="text-xs font-semibold uppercase text-slate-500">Assumptions</div>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-slate-600">
                {calc.assumptions.map((a: string, i: number) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold">Evidence — contract & invoice side by side</h2>
          <p className="mb-3 text-xs text-slate-500">
            Every quote was verified against the cited page before the finding surfaced.
          </p>
          {evidence.length === 0 ? (
            <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No quote-based evidence (calculated insight).</div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {evidence.map((ev: any) => {
                const doc = (finding.documents ?? []).find((d: any) => d.document_id === ev.document_id);
                return (
                  <blockquote key={ev.evidence_id} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wide text-slate-500">
                      <span className="truncate">{doc?.filename ?? ev.document_id}</span>
                      <span className="shrink-0">page {ev.page}</span>
                    </div>
                    <p className="text-sm italic text-slate-800">“{ev.quote}”</p>
                    <div className="mt-1 text-[11px] text-emerald-700">✓ quote verified in source text</div>
                  </blockquote>
                );
              })}
            </div>
          )}
          {finding.notice_deadline && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              Contractual notice deadline <strong>{fmtDate(finding.notice_deadline)}</strong>
              {finding.days_remaining != null ? ` (${finding.days_remaining} days from as-of)` : ''} · internal reminder{' '}
              {fmtDate(finding.reminder_date)} · method: {finding.notice_method ?? 'see contract'}
              {finding.commitment_value_minor != null && (
                <div className="mt-1">
                  Renewal commitment {fmtINR(finding.commitment_value_minor)} — counted in Potential savings only if marked
                  Cancel/Renegotiate.
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

function DocumentsView({ documents, onUploaded }: { documents: any[]; onUploaded: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [docType, setDocType] = useState<'contract' | 'invoice' | 'renewal_notice'>('contract');

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setBusy(true);
      setNotice(null);
      const result = await uploadDocument(file, docType);
      setNotice(
        result.duplicate
          ? 'This file is already uploaded — it was not reprocessed (SHA-256 match).'
          : `Uploaded ${file.name}. Processing started (Extracting → Needs review).`,
      );
      await onUploaded();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Documents</h1>
        <p className="text-sm text-slate-600">
          Contracts, invoices and renewal notices. Byte-identical re-uploads are deduplicated by SHA-256 and never
          become findings.
        </p>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-semibold">Upload a document</h2>
        <p className="mt-1 text-xs text-slate-500">
          PDF, PNG or JPEG · up to 10 MB · 30 pages. Direct browser → S3 via pre-signed URL; the browser computes
          SHA-256 for dedupe.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <select
            value={docType}
            onChange={(e) => setDocType(e.target.value as typeof docType)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          >
            <option value="contract">Contract</option>
            <option value="invoice">Invoice</option>
            <option value="renewal_notice">Renewal notice</option>
          </select>
          <label
            className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm font-semibold ${
              demoMode || busy ? 'cursor-not-allowed bg-slate-200 text-slate-500' : 'bg-indigo-600 text-white hover:bg-indigo-700'
            }`}
          >
            {busy ? 'Uploading…' : 'Choose file'}
            <input type="file" accept=".pdf,.png,.jpg,.jpeg" className="sr-only" disabled={demoMode || busy} onChange={handleFile} />
          </label>
          {demoMode && <span className="text-xs text-slate-500">Uploads are disabled in standalone demo mode.</span>}
        </div>
        {notice && <div className="mt-3 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{notice}</div>}
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">File</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Vendor</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Key terms</th>
                <th className="px-4 py-3">Scenario / hard case</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {documents.map((d) => (
                <tr key={d.document_id}>
                  <td className="px-4 py-2.5 font-mono text-xs">{d.filename}</td>
                  <td className="px-4 py-2.5 capitalize">{String(d.document_type).replace('_', ' ')}</td>
                  <td className="px-4 py-2.5">{d.vendor_name ?? d.vendor_id ?? '—'}</td>
                  <td className="px-4 py-2.5">
                    <Badge className="border-slate-200 bg-slate-100 text-slate-700">{d.processing_status}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-600">
                    {d.critical_fields_confirmed ? 'Confirmed' : 'Needs review'}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">
                    {[d.scenario, d.hard_case].filter(Boolean).join(' · ') || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confirm key terms (FR-04)
// ---------------------------------------------------------------------------

function FieldRow({
  name,
  field,
  onCorrect,
}: {
  name: string;
  field: any;
  onCorrect?: () => void;
}) {
  if (!field || typeof field !== 'object') return null;
  const unknown = field.status === 'unknown';
  const ev = field.evidence?.[0];
  return (
    <div className="border-b border-slate-100 py-3 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-mono text-xs text-slate-500">{name}</div>
          <div className="text-sm font-semibold text-slate-900">
            {unknown ? (
              <span className="text-purple-700">Unknown — verify manually</span>
            ) : typeof field.value === 'object' && field.value !== null ? (
              JSON.stringify(field.value)
            ) : typeof field.value === 'boolean' ? (
              field.value ? 'Yes' : 'No'
            ) : (
              String(field.value)
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {field.status === 'derived' && (
            <Badge className="border-sky-200 bg-sky-100 text-sky-800">derived</Badge>
          )}
          {unknown ? (
            <Badge className="border-purple-200 bg-purple-100 text-purple-800">left unknown</Badge>
          ) : ev?.verified === false ? (
            <Badge className="border-red-200 bg-red-100 text-red-800">evidence failed</Badge>
          ) : (
            <Badge className="border-emerald-200 bg-emerald-100 text-emerald-800">
              {(field.confidence * 100).toFixed(0)}% · verified
            </Badge>
          )}
          {onCorrect && !unknown && (
            <button onClick={onCorrect} className="text-xs font-medium text-indigo-600 hover:underline">
              Correct…
            </button>
          )}
        </div>
      </div>
      {ev?.quote && (
        <div className="mt-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
          <span className="text-slate-400">page {ev.page} · </span>
          <span className="italic">“{ev.quote}”</span>
        </div>
      )}
    </div>
  );
}

function ConfirmTermsView({ documents, onConfirmed }: { documents: any[]; onConfirmed: () => Promise<void> | void }) {
  const contracts = documents.filter((d) => d.document_type === 'contract');
  const [docId, setDocId] = useState<string>(contracts[0]?.document_id ?? '');
  const [extraction, setExtraction] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmedLocal, setConfirmedLocal] = useState(false);

  useEffect(() => {
    if (!docId && contracts[0]) setDocId(contracts[0].document_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documents]);

  useEffect(() => {
    if (!docId) return;
    setExtraction(null);
    setMessage(null);
    setConfirmedLocal(documents.find((d) => d.document_id === docId)?.review_status === 'Confirmed');
    void getContractExtraction(docId).then(setExtraction);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  async function acceptAll() {
    try {
      setBusy(true);
      setMessage(null);
      await confirmDocument(docId, { acceptAll: true });
      setConfirmedLocal(true);
      setMessage('Key terms confirmed. Findings built on these terms now qualify as Verified difference.');
      await onConfirmed();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function correct(name: string) {
    if (!extraction) return;
    const current = extraction.fields?.[name]?.value;
    const raw = window.prompt(`New value for ${name}:`, current == null ? '' : String(current));
    if (raw == null) return;
    let newValue: unknown = raw;
    if (typeof current === 'number' && Number.isFinite(Number(raw))) newValue = Number(raw);
    if (typeof current === 'boolean') newValue = raw.trim().toLowerCase() === 'true' || raw.trim().toLowerCase() === 'yes';
    try {
      setBusy(true);
      await confirmDocument(docId, {
        acceptAll: false,
        corrections: [{ entity: 'contract', field: name, oldValue: current, newValue }],
      });
      const updated = await getContractExtraction(docId);
      setExtraction(updated);
      setMessage(`Correction recorded for ${name} (versioned FieldCorrection).`);
      await onConfirmed();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const fields = extraction?.fields ?? {};
  const criticalNames = [
    'billing_frequency',
    'tax_treatment',
    'effective_date',
    'expiration_date',
    'auto_renewal',
    'notice_period',
    'notice_clause_ambiguous',
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Confirm key terms</h1>
        <p className="text-sm text-slate-600">
          Before reconciliation, confirm each critical field beside its source page and quote. Accept all is offered
          only for high-confidence, evidence-verified fields; low-confidence or unknown fields must be resolved or
          explicitly left unknown. Findings on unconfirmed fields are capped at <em>Potential</em>.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <select
          value={docId}
          onChange={(e) => setDocId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          {contracts.map((d) => (
            <option key={d.document_id} value={d.document_id}>
              {d.vendor_name} — {d.filename}
            </option>
          ))}
        </select>
        {confirmedLocal && (
          <Badge className="border-emerald-200 bg-emerald-100 text-emerald-800">Key terms confirmed</Badge>
        )}
        <button
          disabled={busy || !extraction || confirmedLocal}
          onClick={() => void acceptAll()}
          className="ml-auto rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          Accept all (verified fields)
        </button>
      </div>

      {message && <div className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm text-slate-700 shadow-sm">{message}</div>}

      {!extraction ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500 shadow-sm">
          Loading extraction…
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold">Critical terms</h2>
            <p className="mb-2 text-xs text-slate-500">
              {extraction.contract_reference ?? ''} · page + verbatim quote beside every field.
            </p>
            {criticalNames.map((name) => (
              <FieldRow key={name} name={name} field={fields[name]} onCorrect={() => void correct(name)} />
            ))}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold">Charge components</h2>
            <p className="mb-2 text-xs text-slate-500">
              Price components, billing frequency and tax treatment drive the billing-discrepancy rule.
            </p>
            {(extraction.charge_components ?? []).map((comp: any) => (
              <div key={comp.component_id} className="border-b border-slate-100 py-3 last:border-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">{comp.name}</div>
                    <div className="text-xs text-slate-600">
                      {comp.type} · {fmtINR(comp.amount_minor)} · {comp.frequency} · tax {comp.tax_treatment}
                    </div>
                  </div>
                  <Badge className="border-emerald-200 bg-emerald-100 text-emerald-800">
                    {(Number(comp.confidence ?? 1) * 100).toFixed(0)}% · verified
                  </Badge>
                </div>
                {comp.evidence?.[0]?.quote && (
                  <div className="mt-1.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                    <span className="text-slate-400">page {comp.evidence[0].page} · </span>
                    <span className="italic">“{comp.evidence[0].quote}”</span>
                  </div>
                )}
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}
