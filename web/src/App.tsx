import { useEffect, useId, useMemo, useState } from 'react';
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

// ---------------------------------------------------------------------------
// formatting + small shared pieces
// ---------------------------------------------------------------------------

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

function fmtINR(minor: number | null | undefined): string {
  if (minor == null) return 'not stated';
  const neg = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const major = Math.floor(abs / 100);
  const frac = abs % 100;
  const digits = groupIndian(String(major));
  const s = frac ? `${digits}.${String(frac).padStart(2, '0')}` : digits;
  return `${neg ? '-' : ''}₹${s}`;
}

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return 'not stated';
  try {
    return new Date(`${iso}T00:00:00Z`)
      .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
      .replace(',', '');
  } catch {
    return iso;
  }
}

function riskLabel(risk: string): string {
  if (risk === 'Needs review') return 'Check';
  if (risk === 'Informational') return 'Info';
  return risk;
}

function riskPill(risk: string, dark = false): string {
  if (dark) {
    if (risk === 'High') return 'pill pill-dark-ruby';
    if (risk === 'Medium') return 'pill pill-dark-lemon';
    return 'pill pill-dark-mute';
  }
  if (risk === 'High') return 'pill pill-ruby';
  if (risk === 'Medium') return 'pill pill-lemon';
  if (risk === 'Low') return 'pill pill-indigo';
  return 'pill pill-mute';
}

function verificationPill(status: string): string {
  if (status === 'Verified difference') return 'pill pill-soft';
  if (status === 'Potential') return 'pill pill-lemon';
  return 'pill pill-mute';
}

function RiskPill({ risk, dark = false }: { risk: string; dark?: boolean }) {
  return <span className={riskPill(risk, dark)}>{riskLabel(risk)}</span>;
}

function CardHead({
  title,
  note,
  right,
}: {
  title: string;
  note?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div>
        <h2 className="t-display-md">{title}</h2>
        {note && <p className="t-caption mt-1 max-w-[560px] text-inkmute">{note}</p>}
      </div>
      {right && <div className="t-caption text-inkmute">{right}</div>}
    </div>
  );
}

function EmptyCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="card-feature">
      <h2 className="t-display-md">{title}</h2>
      <p className="t-body mt-2 max-w-[620px] text-ink2">{children}</p>
    </div>
  );
}

/** Signature atmospheric mesh: layered organic blobs in cream / sherbet / lavender / indigo / ruby. */
function GradientMesh() {
  const rawId = useId();
  const id = rawId.replace(/[^a-zA-Z0-9]/g, '');
  const blurId = `mesh-blur-${id}`;
  const fadeId = `mesh-fade-${id}`;
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
      viewBox="0 0 1440 560"
      preserveAspectRatio="none"
    >
      <defs>
        <filter id={blurId} x="-25%" y="-40%" width="150%" height="180%">
          <feGaussianBlur stdDeviation="68" />
        </filter>
        <linearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f6f9fc" stopOpacity="0" />
          <stop offset="100%" stopColor="#f6f9fc" stopOpacity="1" />
        </linearGradient>
      </defs>
      <rect width="1440" height="560" fill="#ffffff" />
      <g filter={`url(#${blurId})`}>
        <ellipse cx="130" cy="160" rx="430" ry="220" fill="#f5e9d4" />
        <ellipse cx="500" cy="250" rx="370" ry="210" fill="#f0bd86" opacity="0.9" />
        <ellipse cx="820" cy="100" rx="350" ry="190" fill="#d8d2ff" opacity="0.95" />
        <ellipse cx="1080" cy="230" rx="320" ry="205" fill="#665efd" opacity="0.5" />
        <ellipse cx="1350" cy="110" rx="250" ry="170" fill="#ea2261" opacity="0.36" />
        <ellipse cx="1230" cy="390" rx="230" ry="130" fill="#f96bee" opacity="0.4" />
        <ellipse cx="700" cy="360" rx="300" ry="150" fill="#f5e9d4" opacity="0.55" />
      </g>
      <rect y="400" width="1440" height="160" fill={`url(#${fadeId})`} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// app shell
// ---------------------------------------------------------------------------

type Tab = 'dashboard' | 'documents' | 'confirm' | 'findings';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'dashboard', label: 'Summary' },
  { id: 'documents', label: 'Documents' },
  { id: 'confirm', label: 'Key terms' },
  { id: 'findings', label: 'Findings' },
];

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
    return <LoginScreen />;
  }

  function go(next: Tab) {
    setTab(next);
    if (next !== 'findings') setSelectedFindingId(null);
  }

  const asOf = dashboard?.as_of ?? null;
  const docCounts: Record<string, number> = { contract: 0, invoice: 0, renewal_notice: 0 };
  for (const d of documents) docCounts[d.document_type] = (docCounts[d.document_type] ?? 0) + 1;

  const hero: Record<Tab, { title: string; lead?: string; ctaLabel?: string; ctaTab?: Tab }> = {
    dashboard: {
      title: "Acme's contracts against vendor invoices",
      lead: `Checked against vendor invoices as of ${fmtDate(asOf)}. ${findings.length} entries from ${documents.length} documents.`,
      ctaLabel: 'Open findings register',
      ctaTab: 'findings',
    },
    documents: {
      title: 'Documents on file',
      lead: `${documents.length} files: ${docCounts.contract ?? 0} contracts, ${docCounts.invoice ?? 0} invoices, ${docCounts.renewal_notice ?? 0} renewal notices.`,
      ctaLabel: 'Confirm key terms',
      ctaTab: 'confirm',
    },
    confirm: {
      title: 'Confirm what the contract says',
      ctaLabel: 'View documents',
      ctaTab: 'documents',
    },
    findings: {
      title: 'Findings register',
      lead: `${findings.length} entries from ${documents.length} documents.`,
    },
  };

  const activeHero = hero[tab];

  return (
    <div className="min-h-screen bg-canvassoft text-ink">
      <div className="relative overflow-hidden bg-white">
        <GradientMesh />
        <div className="relative mx-auto max-w-[1200px] px-4 pt-5 sm:px-6">
          <header className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[4px] border border-hairline bg-white px-5 py-4 shadow-[0_8px_24px_rgba(0,55,112,0.08),0_2px_6px_rgba(0,55,112,0.04)] sm:px-6">
            <button type="button" onClick={() => go('dashboard')} className="text-left">
              <span className="text-[20px] font-normal leading-none tracking-[-0.4px] text-ink">ContractLeak</span>
            </button>
            <nav className="flex flex-wrap items-center gap-x-5 gap-y-1" aria-label="Sections">
              {TABS.map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => go(t.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`t-body py-1 text-[14px] ${
                      active ? 'font-normal text-ink' : 'text-inkmute hover:text-ink'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </nav>
            <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="pill pill-soft">{demoMode ? 'Replay file' : 'Live'}</span>
              <span className="t-micro hidden text-inkmute md:inline">as of {fmtDate(asOf)}</span>
              {!demoMode && (
                <button type="button" onClick={() => logout()} className="btn btn-sm btn-ghost">
                  Sign out
                </button>
              )}
              <button type="button" onClick={() => go('documents')} className="btn btn-sm btn-primary">
                {demoMode ? 'View documents' : 'Upload file'}
              </button>
            </div>
          </header>

          <section className="max-w-[840px] pb-28 pt-12 sm:pt-16">
            {dashboard ? (
              <>
                <h1 className={`${tab === 'dashboard' ? 't-display-xxl' : 't-display-xl'} text-ink`}>
                  {activeHero.title}
                </h1>
                {activeHero.lead && <p className="t-body-lg mt-5 max-w-[660px] text-ink2">{activeHero.lead}</p>}
                {activeHero.ctaLabel && activeHero.ctaTab && (
                  <div className="mt-7">
                    <button type="button" onClick={() => go(activeHero.ctaTab!)} className="btn btn-secondary">
                      {activeHero.ctaLabel}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="mb-5 h-12 w-[min(540px,85%)] rounded-[8px] bg-ink/10" />
                <div className="mt-4 h-4 w-[min(460px,75%)] rounded-[6px] bg-ink/10" />
              </>
            )}
          </section>
        </div>
      </div>

      <main className="relative mx-auto -mt-14 max-w-[1200px] px-4 pb-20 sm:px-6">
        {demoMode && dashboard && (
          <div className="mb-6 rounded-[8px] border border-hairline bg-white px-5 py-3 shadow-[0_1px_3px_rgba(0,55,112,0.08)]">
            <p className="t-caption text-ink2">Replay data from the synthetic Acme dataset. Uploads are off.</p>
          </div>
        )}

        {error && <ErrorPanel message={error} onRetry={() => void refresh()} />}

        {!error && loading && !dashboard && <WorkspaceSkeleton />}

        {dashboard && (
          <>
            {tab === 'dashboard' && (
              <DashboardView
                dashboard={dashboard}
                findings={findings}
                onOpenFinding={(id) => {
                  setSelectedFindingId(id);
                  setTab('findings');
                }}
              />
            )}
            {tab === 'documents' && <DocumentsView documents={documents} onUploaded={refresh} />}
            {tab === 'confirm' && <ConfirmTermsView documents={documents} onConfirmed={refresh} />}
            {tab === 'findings' &&
              (selectedFindingId ? (
                <FindingDetailView
                  findingId={selectedFindingId}
                  onBack={() => setSelectedFindingId(null)}
                  onChanged={refresh}
                />
              ) : (
                <FindingsListView findings={findings} onOpen={(id) => setSelectedFindingId(id)} />
              ))}
          </>
        )}
      </main>

      <footer className="border-t border-hairline bg-white">
        <div className="mx-auto flex max-w-[1200px] flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-8 sm:px-6">
          <span className="t-caption text-inkmute">ContractLeak</span>
          <span className="t-caption text-inkmute">Figures in INR. Synthetic data only. Not legal advice.</span>
        </div>
      </footer>
    </div>
  );
}

function LoginScreen() {
  return (
    <div className="relative min-h-screen overflow-hidden bg-white">
      <GradientMesh />
      <div className="relative mx-auto flex min-h-screen max-w-[1200px] flex-col px-4 py-5 sm:px-6">
        <div className="flex items-center justify-between rounded-[4px] border border-hairline bg-white px-5 py-4 shadow-[0_8px_24px_rgba(0,55,112,0.08),0_2px_6px_rgba(0,55,112,0.04)] sm:px-6">
          <div className="flex items-baseline gap-2">
            <span className="text-[20px] font-normal leading-none tracking-[-0.4px]">ContractLeak</span>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center py-16">
          <div className="w-full max-w-[520px] rounded-[16px] border border-hairline bg-white p-8 shadow-[0_8px_24px_rgba(0,55,112,0.08),0_2px_6px_rgba(0,55,112,0.04)] sm:p-10">
            <h1 className="t-display-lg">Read the contract before you pay the invoice.</h1>
            <p className="t-body-lg mt-3 text-ink2">
              Sign in to upload contracts and invoices and review discrepancies with their source quotes.
            </p>
            {liveConfigured ? (
              <button type="button" onClick={() => void login()} className="btn btn-primary mt-6">
                Sign in with Cognito
              </button>
            ) : (
              <div className="card-inset t-body mt-6 text-ink2">
                Live mode needs three build variables: VITE_COGNITO_DOMAIN, VITE_COGNITO_CLIENT_ID and VITE_API_URL.
                Leave VITE_API_URL unset to browse the replay file instead.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function WorkspaceSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading workspace">
      <div className="card-mockup">
        <div className="card-dark-panel">
          <div className="flex justify-between">
            <div className="h-2.5 w-40 rounded-full bg-white/15" />
            <div className="h-2.5 w-52 rounded-full bg-white/15" />
          </div>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="rounded-[8px] border border-white/10 bg-white/[0.06] p-5">
                <div className="h-2.5 w-24 rounded-full bg-white/15" />
                <div className="mt-3 h-8 w-28 rounded-[6px] bg-white/15" />
                <div className="mt-3 h-2.5 w-32 rounded-full bg-white/10" />
              </div>
            ))}
          </div>
          <div className="mt-7 space-y-3 border-t border-white/10 pt-5">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex gap-6">
                <div className="h-3 w-14 rounded-full bg-white/10" />
                <div className="h-3 flex-1 rounded-full bg-white/10" />
                <div className="h-3 w-20 rounded-full bg-white/10" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="card-feature space-y-3 lg:col-span-7">
          <div className="h-2.5 w-28 rounded-full bg-hairline" />
          <div className="h-7 w-56 rounded-[6px] bg-canvassoft" />
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-3 w-full rounded-full bg-canvassoft" />
          ))}
        </div>
        <div className="card-feature space-y-3 lg:col-span-5">
          <div className="h-2.5 w-24 rounded-full bg-hairline" />
          <div className="h-7 w-44 rounded-[6px] bg-canvassoft" />
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-3 w-full rounded-full bg-canvassoft" />
          ))}
        </div>
      </div>
    </div>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="card-feature mb-6" style={{ borderColor: 'rgba(234, 34, 97, 0.3)' }}>
      <h2 className="t-display-md">The audit file could not be loaded.</h2>
      <p className="t-body mt-2 text-ink2">{message}</p>
      <button type="button" onClick={onRetry} className="btn btn-primary btn-sm mt-4">
        Try again
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// dashboard
// ---------------------------------------------------------------------------

function DarkStat({
  label,
  value,
  accent,
  children,
}: {
  label: string;
  value: string;
  accent?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="rounded-[8px] border border-white/10 bg-white/[0.06] p-5">
      <div className="t-microcap text-white/55">{label}</div>
      <div
        className={`tnum mt-3 text-[32px] font-light leading-none tracking-[-0.7px] sm:text-[34px] ${
          accent ? 'text-[#c9c4ff]' : 'text-white'
        }`}
      >
        {value}
      </div>
      {children && <div className="t-micro mt-2 leading-relaxed text-white/70">{children}</div>}
    </div>
  );
}

function DashboardView({
  dashboard,
  findings,
  onOpenFinding,
}: {
  dashboard: any;
  findings: any[];
  onOpenFinding: (id: string) => void;
}) {
  const h = dashboard.headline;
  const b = h.buckets;
  const [autoOnly, setAutoOnly] = useState(false);

  const contracts = useMemo(() => {
    const rows = (dashboard.contracts_table ?? []).map((c: any) => ({
      ...c,
      vendor_name: c.vendor_name ?? c.vendor_id,
    }));
    return autoOnly ? rows.filter((c: any) => c.auto_renewal === true) : rows;
  }, [dashboard.contracts_table, autoOnly]);

  const queue: any[] = dashboard.needs_attention ?? [];
  const timeline: any[] = dashboard.renewal_timeline ?? [];
  const vendors: any[] = dashboard.discrepancies_by_vendor ?? [];
  const maxVendor = Math.max(1, ...vendors.map((v: any) => v.total_minor ?? 0));
  const coverage = dashboard.coverage ?? {};
  const datedFindings = findings.filter((f) => f.type === 'Renewal / notice deadline');

  return (
    <div className="space-y-6">
      {/* Composited dashboard mockup: white card shell around a deep-navy app panel */}
      <div className="card-mockup">
        <div className="card-dark-panel">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <DarkStat label="Potential savings" value={fmtINR(h.potential_savings_minor)} accent />
            <DarkStat label="Renewal commitments, 90 days" value={fmtINR(h.renewal_commitments_90d_minor)}>
              Upcoming auto-renewal terms. Run rate of {fmtINR(b['Run-rate'])} a year stays separate.
            </DarkStat>
            <DarkStat
              label="Notice deadlines, next 30 days"
              value={String(h.notice_deadlines_next_30_days)}
            >
              Contractual dates only. Internal reminder sits 14 days earlier.
            </DarkStat>
            <DarkStat
              label="Open findings by band"
              value={`${h.open_findings_by_risk.High ?? 0} high, ${h.open_findings_by_risk.Medium ?? 0} medium`}
            >
              {h.open_findings_by_risk.Low ?? 0} low, {h.open_findings_by_risk['Needs review'] ?? 0} need review.
            </DarkStat>
          </div>

          <div className="mt-7 border-t border-white/10 pt-5">
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
              <h2 className="t-heading-sm text-white">Priority queue</h2>
              <span className="t-micro text-white/55">{queue.length} open</span>
            </div>

            {queue.length === 0 ? (
              <div className="mt-4 rounded-[8px] border border-white/10 bg-white/[0.05] px-4 py-4 t-body text-white/75">
                Queue is clear. No open actionable findings remain; the register still lists resolved, dismissed or
                informational entries.
              </div>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="table-dark">
                  <thead>
                    <tr>
                      <th>Band</th>
                      <th>Finding</th>
                      <th>Vendor</th>
                      <th>Status</th>
                      <th className="table-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {queue.map((item: any) => (
                      <tr key={item.finding_id} className="clickable" onClick={() => onOpenFinding(item.finding_id)}>
                        <td>
                          <RiskPill risk={item.risk_level} dark />
                        </td>
                        <td>
                          <span className="text-white">{item.type}</span>
                          {item.notice_deadline && (
                            <span className="t-micro block text-white/50">
                              notice due {fmtDate(item.notice_deadline)} / {item.days_remaining} days left
                            </span>
                          )}
                        </td>
                        <td className="text-white/65">{item.vendor_name}</td>
                        <td className="t-micro text-white/60">{item.verification_status}</td>
                        <td className="tnum text-[13.5px] text-white">
                          {item.amount_display ?? 'no amount'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="card-feature lg:col-span-7">
          <CardHead title="Renewal and notice timeline" />
          {timeline.length === 0 ? (
            <div className="card-inset t-body text-ink2">
              No auto-renewing contract has a notice deadline inside the next 90 days for this audit date.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Vendor</th>
                    <th>Notice deadline</th>
                    <th>Reminder</th>
                    <th className="table-right">Days</th>
                    <th>Method</th>
                    <th className="table-right">Commitment</th>
                  </tr>
                </thead>
                <tbody>
                  {timeline.map((r: any) => (
                    <tr key={r.finding_id}>
                      <td className="text-ink">{r.vendor_name}</td>
                      <td className="tnum text-ink">{fmtDate(r.notice_deadline)}</td>
                      <td className="tnum text-inkmute">{fmtDate(r.reminder_date)}</td>
                      <td className="tnum table-right">
                        <span className={riskPill(r.risk_level)}>{r.days_remaining}d</span>
                      </td>
                      <td className="text-inkmute">{r.notice_method ?? 'not stated'}</td>
                      <td className="tnum table-right text-ink">{fmtINR(r.commitment_value_minor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card-feature lg:col-span-5">
          <CardHead title="Billing gaps by vendor" note="Excludes not-comparable items." />
          {vendors.length === 0 ? (
            <div className="card-inset t-body text-ink2">
              Every comparable invoice line matched the contract price for this audit date.
            </div>
          ) : (
            <div className="space-y-5">
              {vendors.map((v: any) => (
                <div key={v.vendor_id}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="t-body text-ink">{v.vendor_name}</span>
                    <span className="tnum t-body text-ink">{fmtINR(v.total_minor)}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-hairline">
                    <div
                      className="h-1.5 rounded-full bg-primary"
                      style={{ width: `${Math.max(4, Math.round((v.total_minor / maxVendor) * 100))}%` }}
                    />
                  </div>
                  <div className="t-micro mt-1 text-inkmute">
                    {v.findings} finding{v.findings === 1 ? '' : 's'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <section className="card-cream lg:col-span-5">
          <CardHead title="Savings buckets" />
          <div>
            <div className="flex items-baseline justify-between border-b border-ink/10 py-2.5">
              <span className="t-body text-ink2">Recoverable</span>
              <span className="tnum t-body text-ink">{fmtINR(b.Recoverable)}</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-ink/10 py-2.5">
              <span className="t-body text-ink2">Avoidable</span>
              <span className="tnum t-body text-ink">{fmtINR(b.Avoidable)}</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-ink/10 py-3">
              <span className="t-body text-ink2">Run-rate projection, yearly</span>
              <span className="tnum t-body text-ink">{fmtINR(b['Run-rate'])}</span>
            </div>
            <div className="flex items-baseline justify-between py-3">
              <span className="t-body text-ink2">Commitment at risk</span>
              <span className="tnum t-body text-ink">{fmtINR(b['Commitment at risk'])}</span>
            </div>
          </div>
          <p className="t-caption mt-4 text-ink2">
            Run rate is yearly and separate from savings. Commitment at risk counts only contracts marked cancel or
            renegotiate.
          </p>
        </section>

        <section className="card-feature lg:col-span-7">
          <CardHead
            title="Contracts on file"
            right={
              <button
                type="button"
                onClick={() => setAutoOnly((v) => !v)}
                className={`btn btn-sm ${autoOnly ? 'btn-primary' : 'btn-ghost'}`}
                aria-pressed={autoOnly}
              >
                Auto-renews only
              </button>
            }
          />
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Vendor</th>
                  <th>Reference</th>
                  <th>Expires</th>
                  <th>Auto-renews</th>
                  <th>Notice</th>
                  <th className="table-right">Renewal value</th>
                </tr>
              </thead>
              <tbody>
                {contracts.map((c: any) => (
                  <tr key={c.contract_id}>
                    <td className="text-ink">{c.vendor_name}</td>
                    <td className="tnum text-inkmute">{c.contract_reference ?? 'not stated'}</td>
                    <td className="tnum text-ink">{fmtDate(c.expiration_date)}</td>
                    <td>
                      {c.auto_renewal === true ? (
                        <span className="pill pill-ruby">Yes</span>
                      ) : c.auto_renewal === false ? (
                        <span className="pill pill-mute">No</span>
                      ) : (
                        <span className="pill pill-mute">Unknown</span>
                      )}
                    </td>
                    <td className="text-inkmute">
                      {c.notice_period?.value
                        ? `${c.notice_period.value} ${c.notice_period.unit} (${c.notice_period.day_type})`
                        : 'not stated'}
                    </td>
                    <td className="tnum table-right text-ink">{fmtINR(c.renewal_value_minor)}</td>
                  </tr>
                ))}
                {contracts.length === 0 && (
                  <tr>
                    <td colSpan={6} className="t-body text-inkmute">
                      No contracts match this filter. Switch Auto-renews only off to see all{' '}
                      {dashboard.contracts_table?.length ?? 0} contracts on file.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="card-feature">
        <CardHead title="Coverage and what was not checked" />
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="card-inset">
            <div className="t-microcap text-inkmute">Documents processed</div>
            <div className="tnum mt-1 text-[30px] font-light leading-none tracking-[-0.5px]">
              {coverage.documents_processed ?? 0}
            </div>
            <div className="t-micro mt-1.5 text-inkmute">{datedFindings.length} notice deadlines in the register</div>
          </div>
          <div className="card-inset">
            <div className="t-microcap text-inkmute">Awaiting review</div>
            <div className="tnum mt-1 text-[30px] font-light leading-none tracking-[-0.5px]">
              {coverage.awaiting_review ?? 0}
            </div>
            <div className="t-micro mt-1.5 text-inkmute">documents with unconfirmed key terms</div>
          </div>
          <div className="card-inset">
            <div className="t-microcap text-inkmute">Failed</div>
            <div className="tnum mt-1 text-[30px] font-light leading-none tracking-[-0.5px]">
              {coverage.failed ?? 0}
            </div>
            <div className="t-micro mt-1.5 text-inkmute">documents that did not finish extraction</div>
          </div>
        </div>
        <div className="mt-5 grid gap-x-10 gap-y-2 md:grid-cols-2">
          <p className="t-body text-ink2">
            <span className="t-microcap mr-2 text-inkmute">Contracts without invoices</span>
            {coverage.vendors_with_contracts_no_invoices?.length
              ? coverage.vendors_with_contracts_no_invoices.join(', ')
              : 'none. Every vendor with a contract has at least one invoice.'}
          </p>
          <p className="t-body text-ink2">
            <span className="t-microcap mr-2 text-inkmute">Invoices without contracts</span>
            {coverage.vendors_with_invoices_no_contracts?.length
              ? coverage.vendors_with_invoices_no_contracts.join(', ')
              : 'none. Every vendor with an invoice has a contract on file.'}
          </p>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// findings register + detail
// ---------------------------------------------------------------------------

function FindingsListView({ findings, onOpen }: { findings: any[]; onOpen: (id: string) => void }) {
  const [risk, setRisk] = useState('All');
  const bands = ['All', 'High', 'Medium', 'Low', 'Needs review', 'Informational'];
  const counts: Record<string, number> = { All: findings.length };
  for (const f of findings) counts[f.risk_level] = (counts[f.risk_level] ?? 0) + 1;

  const rows = findings
    .filter((f) => risk === 'All' || f.risk_level === risk)
    .slice()
    .sort((a, b) => {
      const order: Record<string, number> = { High: 0, Medium: 1, Low: 2, 'Needs review': 3, Informational: 4 };
      return (
        (order[a.risk_level] ?? 9) - (order[b.risk_level] ?? 9) ||
        Math.abs(b.amount_minor ?? 0) - Math.abs(a.amount_minor ?? 0)
      );
    });

  return (
    <div className="space-y-6">
      {findings.length === 0 ? (
        <EmptyCard title="No findings have been computed yet.">
          Upload a contract and its invoices, confirm the key terms, then the analysis workflow writes findings here.
        </EmptyCard>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {bands.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRisk(r)}
                className={`btn btn-sm ${risk === r ? 'btn-primary' : 'btn-ghost'}`}
              >
                {r === 'All' ? 'All' : riskLabel(r)}
                <span className="tnum opacity-70">{counts[r] ?? 0}</span>
              </button>
            ))}
          </div>

          <div className="card">
            <div className="overflow-x-auto px-5 pb-2 pt-5 sm:px-6">
              <table className="table">
                <thead>
                  <tr>
                    <th>Band</th>
                    <th>Entry</th>
                    <th>Vendor</th>
                    <th>Verification</th>
                    <th>Bucket</th>
                    <th>Lifecycle</th>
                    <th className="table-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((f) => (
                    <tr key={f.finding_id} className="clickable" onClick={() => onOpen(f.finding_id)}>
                      <td>
                        <RiskPill risk={f.risk_level} />
                      </td>
                      <td>
                        <span className="text-ink">{f.type}</span>
                        <span className="t-caption mt-0.5 block max-w-[430px] truncate text-inkmute">
                          {f.description}
                        </span>
                      </td>
                      <td className="text-ink2">{f.vendor_name ?? f.vendor_id}</td>
                      <td>
                        <span className={verificationPill(f.verification_status)}>{f.verification_status}</span>
                      </td>
                      <td className="text-inkmute">{f.impact_bucket ?? 'none'}</td>
                      <td className="text-inkmute">{f.lifecycle_status}</td>
                      <td className="tnum table-right text-ink">
                        {f.amount_minor != null ? fmtINR(f.amount_minor) : 'no amount'}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="t-body text-inkmute">
                        Nothing in the {riskLabel(risk)} band. Switch back to All to see the other {findings.length}{' '}
                        entries.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function FindingDetailView({
  findingId,
  onBack,
  onChanged,
}: {
  findingId: string;
  onBack: () => void;
  onChanged: () => Promise<void> | void;
}) {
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
        const reason = window.prompt('Why are you dismissing this finding? Required. Example: approved amendment on file.');
        if (!reason) return;
        payload.reason = reason;
      }
      if (action === 'resolve') {
        const raw = window.prompt('How much was actually recovered or avoided, in rupees? Leave blank to skip.');
        if (raw && raw.trim() !== '') {
          const num = Number(raw.replace(/,/g, ''));
          if (Number.isFinite(num) && num >= 0) payload.recoveredAmountMinor = Math.round(num * 100);
        }
      }
      await lifecycleAction(findingId, action, payload);
      await load();
      await onChanged();
      const label =
        action === 'raise'
          ? 'Raised with vendor'
          : action === 'confirm'
            ? 'Confirmed'
            : action === 'resolve'
              ? 'Resolved'
              : 'Dismissed';
      setMessage(`Entry is now marked: ${label}.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!finding) {
    return (
      <div className="space-y-4">
        <button type="button" onClick={onBack} className="t-caption link">
          Back to findings register
        </button>
        <WorkspaceSkeleton />
      </div>
    );
  }

  const calc = finding.calculation ?? { inputs: {}, formula: '', assumptions: [] };
  const documents: any[] = finding.documents ?? [];

  const evidenceGroups = (() => {
    const map = new Map<string, { documentId: string; filename: string; kind: string; quotes: any[] }>();
    for (const ev of evidence) {
      const doc = documents.find((d: any) => d.document_id === ev.document_id);
      const key = String(ev.document_id);
      const group =
        map.get(key) ?? {
          documentId: key,
          filename: doc?.filename ?? key,
          kind: String(doc?.document_type ?? 'document').replace('_', ' '),
          quotes: [] as any[],
        };
      group.quotes.push(ev);
      map.set(key, group);
    }
    for (const group of map.values()) {
      const cleaned = group.quotes.filter((q: any) => {
        const text = String(q.quote ?? '').trim();
        if (text.length < 8) return false;
        const lower = text.toLowerCase();
        return !group.quotes.some(
          (other: any) =>
            other !== q &&
            String(other.quote ?? '').toLowerCase().includes(lower) &&
            String(other.quote ?? '').length > text.length + 4,
        );
      });
      const seen = new Set<string>();
      group.quotes = cleaned.filter((q: any) => {
        const k = `${q.page}:${String(q.quote ?? '').trim().toLowerCase()}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    return [...map.values()].filter((g) => g.quotes.length > 0);
  })();

  return (
    <div className="space-y-6">
      <button type="button" onClick={onBack} className="t-caption link">
        Back to findings register
      </button>

      <header className="card-feature">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="min-w-0">
            <h1 className="t-display-lg">{finding.vendor_name ?? finding.vendor_id}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="pill pill-outline">{finding.type}</span>
              <RiskPill risk={finding.risk_level} />
              <span className={verificationPill(finding.verification_status)}>{finding.verification_status}</span>
              <span className="pill pill-outline">{finding.impact_bucket ?? 'no bucket'}</span>
              <span className="pill pill-mute">{finding.lifecycle_status}</span>
            </div>
          </div>
          {finding.amount_minor != null && (
            <div className="sm:text-right">
              <div className="t-microcap text-inkmute">Amount at issue</div>
              <div className="tnum mt-1 text-[36px] font-light leading-none tracking-[-0.7px] text-ink sm:text-[40px]">
                {fmtINR(finding.amount_minor)}
              </div>
              {finding.run_rate_annual_minor != null && finding.run_rate_annual_minor > 0 && (
                <div className="t-caption mt-2 text-inkmute">
                  Run-rate projection {fmtINR(finding.run_rate_annual_minor)} a year
                </div>
              )}
            </div>
          )}
        </div>
        <p className="t-body-lg mt-5 max-w-[760px] text-ink2">{finding.description}</p>
      </header>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section className="card-feature">
            <CardHead title="How this number was calculated" right={`Rule ${finding.rule_version}`} />
            <div className="rounded-[8px] border border-hairline bg-canvassoft px-4 py-3 t-tabular text-ink2">
              {calc.formula}
            </div>
            <div className="mt-4 overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Input (minor units, paise)</th>
                    <th className="table-right">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(calc.inputs ?? {}).map(([k, v]) => (
                    <tr key={k}>
                      <td className="t-tabular text-inkmute">{k}</td>
                      <td className="tnum table-right text-ink">
                        {typeof v === 'number' &&
                        /(minor|amount|price|subtotal|tax|difference|run_rate|commitment|value)/.test(k) &&
                        Math.abs(v) >= 100
                          ? `${v} (${fmtINR(v)})`
                          : String(v)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {calc.assumptions?.length > 0 && (
              <div className="mt-5 border-t border-hairline pt-4">
                <h3 className="t-heading-sm">Assumptions and notes</h3>
                <ul className="mt-2 list-disc space-y-2 pl-5 t-body text-ink2">
                  {calc.assumptions.map((a: string, i: number) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="card-feature">
            <CardHead title="Lifecycle" />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void act('confirm')} className="btn btn-sm btn-primary">
                Confirm finding
              </button>
              <button type="button" disabled={busy} onClick={() => void act('raise')} className="btn btn-sm btn-secondary">
                Mark raised to vendor
              </button>
              <button type="button" disabled={busy} onClick={() => void act('resolve')} className="btn btn-sm btn-secondary">
                Record recovery
              </button>
              <button type="button" disabled={busy} onClick={() => void act('dismiss')} className="btn btn-sm btn-ghost">
                Dismiss with reason
              </button>
            </div>
            {message && <div className="card-inset t-body mt-4 text-ink2">{message}</div>}
          </section>
        </div>

        <aside className="space-y-6 lg:col-span-5">
          {finding.notice_deadline && (
            <section className="card-cream">
              <CardHead title="Deadline sheet" />
              <div>
                <div className="flex items-baseline justify-between gap-4 border-b border-ink/10 py-2.5">
                  <span className="t-microcap text-inkmute">Contractual notice deadline</span>
                  <span className="tnum t-body font-normal text-ink">{fmtDate(finding.notice_deadline)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-4 border-b border-ink/10 py-2.5">
                  <span className="t-microcap text-inkmute">Days from audit date</span>
                  <span className="tnum t-body text-ink">{finding.days_remaining ?? 'n/a'}</span>
                </div>
                <div className="flex items-baseline justify-between gap-4 border-b border-ink/10 py-2.5">
                  <span className="t-microcap text-inkmute">Internal reminder</span>
                  <span className="tnum t-body text-ink">{fmtDate(finding.reminder_date)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-4 border-b border-ink/10 py-2.5">
                  <span className="t-microcap text-inkmute">Notice method</span>
                  <span className="t-body text-ink">{finding.notice_method ?? 'not stated'}</span>
                </div>
                <div className="flex items-baseline justify-between gap-4 py-2.5">
                  <span className="t-microcap text-inkmute">Renewal commitment</span>
                  <span className="tnum t-body text-ink">{fmtINR(finding.commitment_value_minor)}</span>
                </div>
              </div>
              <p className="t-caption mt-2 text-ink2">
                Commitment counts in Potential savings only when the contract is marked cancel or renegotiate.
              </p>
            </section>
          )}

          <section className="card-feature">
            <CardHead title="Evidence on file" />
            {evidenceGroups.length === 0 ? (
              <div className="card-inset t-body text-ink2">This finding is a calculated summary with no quoted source.</div>
            ) : (
              <div className="space-y-4">
                {evidenceGroups.map((group) => (
                  <figure key={group.documentId} className="rounded-[8px] border border-hairline bg-canvassoft">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-hairline px-4 py-2.5">
                      <span className="t-tabular break-all font-normal text-ink">{group.filename}</span>
                      <span className="t-microcap text-inkmute">
                        {group.kind}, {group.quotes.length} quotes
                      </span>
                    </div>
                    <div className="divide-y divide-hairline">
                      {group.quotes.map((q: any) => (
                        <div key={q.evidence_id} className="flex gap-3 px-4 py-2">
                          <span className="tnum t-microcap shrink-0 pt-0.5 text-primary-deep">p.{q.page}</span>
                          <span className="t-body text-ink">&ldquo;{q.quote}&rdquo;</span>
                        </div>
                      ))}
                    </div>
                  </figure>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// documents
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
          ? `${file.name} is already on file (SHA-256 match). It was not processed again.`
          : `${file.name} sent to S3. The processing workflow is now extracting fields.`,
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
    <div className="space-y-6">
      <section className="card-feature">
        <CardHead title="Add a file" note="PDF, PNG or JPEG. 10 MB and 30 pages max." />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <label className="flex flex-wrap items-center gap-2">
            <span className="t-microcap text-inkmute">Kind</span>
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value as typeof docType)}
              disabled={demoMode}
              className="input"
            >
              <option value="contract">Contract</option>
              <option value="invoice">Invoice</option>
              <option value="renewal_notice">Renewal notice</option>
            </select>
          </label>
          <label
            className={`btn btn-primary ${demoMode || busy ? 'pointer-events-none opacity-45' : 'cursor-pointer'}`}
          >
            {busy ? 'Sending' : 'Choose file'}
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg"
              className="sr-only"
              disabled={demoMode || busy}
              onChange={handleFile}
            />
          </label>
          {demoMode && (
            <span className="t-caption text-inkmute">Uploads are off in replay mode.</span>
          )}
        </div>
        {notice && <div className="card-inset t-body mt-4 text-ink2">{notice}</div>}
      </section>

      <section className="card">
        <div className="overflow-x-auto px-5 pb-2 pt-5 sm:px-6">
          <table className="table">
            <thead>
              <tr>
                <th>File</th>
                <th>Kind</th>
                <th>Vendor</th>
                <th>Status</th>
                <th>Key terms</th>
                <th>Tag</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((d) => (
                <tr key={d.document_id}>
                  <td className="t-tabular break-all font-normal text-ink">{d.filename}</td>
                  <td>
                    <span className="pill pill-mute">{String(d.document_type).replace('_', ' ')}</span>
                  </td>
                  <td className="text-ink2">{d.vendor_name ?? d.vendor_id ?? 'not assigned'}</td>
                  <td>
                    <span className="pill pill-soft">{d.processing_status}</span>
                  </td>
                  <td>
                    <span className={`pill ${d.critical_fields_confirmed ? 'pill-indigo' : 'pill-lemon'}`}>
                      {d.critical_fields_confirmed ? 'Confirmed' : 'Needs check'}
                    </span>
                  </td>
                  <td>
                    {d.hard_case ? (
                      <span className="pill pill-lemon">{d.hard_case}</span>
                    ) : (
                      <span className="t-caption text-inkmute">{d.scenario ?? 'standard'}</span>
                    )}
                  </td>
                </tr>
              ))}
              {documents.length === 0 && (
                <tr>
                  <td colSpan={6} className="t-body text-inkmute">
                    No documents on file yet. Add a vendor contract and its invoices above, or load the Acme sample pack
                    from the replay script.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// confirm key terms
// ---------------------------------------------------------------------------

const TERM_LABELS: Record<string, string> = {
  billing_frequency: 'Billing frequency',
  tax_treatment: 'Tax treatment',
  effective_date: 'Effective date',
  expiration_date: 'Expiration date',
  auto_renewal: 'Auto-renewal',
  notice_period: 'Notice period',
  notice_clause_ambiguous: 'Notice clause ambiguity',
};

function TermRow({ name, field, onCorrect }: { name: string; field: any; onCorrect?: () => void }) {
  if (!field || typeof field !== 'object') return null;
  const unknown = field.status === 'unknown';
  const ev = field.evidence?.[0];
  const derived = field.status === 'derived';
  const label = TERM_LABELS[name] ?? name.replace(/_/g, ' ');
  const showValue = unknown
    ? 'Unknown'
    : typeof field.value === 'object' && field.value !== null
      ? JSON.stringify(field.value)
      : typeof field.value === 'boolean'
        ? field.value
          ? 'Yes'
          : 'No'
        : String(field.value);

  const statusPill = unknown
    ? { cls: 'pill pill-ruby', text: 'Left unknown' }
    : ev?.verified === false
      ? { cls: 'pill pill-ruby', text: 'Quote failed check' }
      : derived
        ? { cls: 'pill pill-lemon', text: `Derived, ${Math.round((field.confidence ?? 0) * 100)}%` }
        : { cls: 'pill pill-soft', text: `Verified, ${Math.round((field.confidence ?? 0) * 100)}%` };

  return (
    <div className="border-b border-hairline py-4 first:pt-0 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="t-microcap text-inkmute">{label}</div>
        <div className="flex items-center gap-3">
          <span className={statusPill.cls}>{statusPill.text}</span>
          {onCorrect && !unknown && (
            <button type="button" onClick={onCorrect} className="t-caption link">
              Edit value
            </button>
          )}
        </div>
      </div>
      <div className="t-heading-md mt-1 text-ink">{showValue}</div>
      {ev?.quote && (
        <div className="card-inset mt-2">
          <span className="t-microcap mr-2 text-inkmute">Page {ev.page}</span>
          <span className="t-body text-ink2">&ldquo;{ev.quote}&rdquo;</span>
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
      setMessage('Key terms confirmed. Findings built on these terms now count as Verified difference.');
      await onConfirmed();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function correct(name: string) {
    if (!extraction) return;
    const label = TERM_LABELS[name] ?? name.replace(/_/g, ' ');
    const current = extraction.fields?.[name]?.value;
    const raw = window.prompt(`Correct the value for ${label}:`, current == null ? '' : String(current));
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
      setMessage(`Correction recorded for ${label}.`);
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

  if (contracts.length === 0) {
    return (
      <EmptyCard title="No contracts on file yet.">
        Upload a contract PDF or load the Acme sample pack first, then return here to confirm the extracted terms.
      </EmptyCard>
    );
  }

  return (
    <div className="space-y-6">
      <section className="card-feature">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <label className="flex flex-wrap items-center gap-3">
            <span className="t-microcap text-inkmute">Contract file</span>
            <select value={docId} onChange={(e) => setDocId(e.target.value)} className="input max-w-full">
              {contracts.map((d) => (
                <option key={d.document_id} value={d.document_id}>
                  {d.vendor_name} / {d.filename}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <span className={`pill ${confirmedLocal ? 'pill-soft' : 'pill-lemon'}`}>
              {confirmedLocal ? 'Confirmed by user' : 'Awaiting confirmation'}
            </span>
            <button
              type="button"
              disabled={busy || !extraction || confirmedLocal}
              onClick={() => void acceptAll()}
              className="btn btn-primary btn-sm"
            >
              {confirmedLocal ? 'Terms already accepted' : busy ? 'Saving' : 'Accept all verified fields'}
            </button>
          </div>
        </div>
        <p className="t-caption mt-3 max-w-[760px] text-inkmute">
          Accept all requires a verified quote and 90% confidence on every critical field. Unconfirmed terms cap findings
          at Potential.
        </p>
        {message && <div className="card-inset t-body mt-4 text-ink2">{message}</div>}
      </section>

      {!extraction ? (
        <WorkspaceSkeleton />
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="card-feature lg:col-span-6">
            <CardHead title="Critical terms" right={extraction.contract_reference ?? 'contract'} />
            <div>
              {criticalNames.map((name) => (
                <TermRow key={name} name={name} field={fields[name]} onCorrect={() => void correct(name)} />
              ))}
            </div>
          </section>

          <section className="card-feature lg:col-span-6">
            <CardHead
              title="Charge components"
              note="Only recurring fixed fees in the same currency are compared automatically."
            />
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>Type</th>
                    <th className="table-right">Amount</th>
                    <th>Cadence</th>
                    <th>Tax</th>
                    <th className="table-right">Conf.</th>
                  </tr>
                </thead>
                <tbody>
                  {(extraction.charge_components ?? []).map((comp: any) => (
                    <tr key={comp.component_id}>
                      <td>
                        <span className="text-ink">{comp.name}</span>
                        {comp.evidence?.[0]?.quote && (
                          <span className="card-inset mt-2 block">
                            <span className="t-microcap mr-2 text-inkmute">Page {comp.evidence[0].page}</span>
                            <span className="t-body text-ink2">&ldquo;{comp.evidence[0].quote}&rdquo;</span>
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="pill pill-mute">{comp.type}</span>
                      </td>
                      <td className="tnum table-right text-ink">{fmtINR(comp.amount_minor)}</td>
                      <td className="text-ink2">{comp.frequency}</td>
                      <td className="text-ink2">{comp.tax_treatment}</td>
                      <td className="tnum table-right text-inkmute">
                        {Math.round(Number(comp.confidence ?? 1) * 100)}%
                      </td>
                    </tr>
                  ))}
                  {(extraction.charge_components ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="t-body text-inkmute">
                        No charge components were extracted from this contract. Check the document or correct the fields
                        before confirming.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
