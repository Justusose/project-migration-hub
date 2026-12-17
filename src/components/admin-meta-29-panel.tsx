import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Database,
  Download,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import {
  fetchAdminMeta29EvidenceBundle,
  fetchAdminMeta29PostgresSql,
  fetchAdminMeta29Registry,
  updateAdminMeta29Entry,
} from "@/lib/meta-sync";
import type {
  Meta29ApprovalEntry,
  Meta29CapabilitySpec,
  MetaRateLimitSnapshot,
} from "@/lib/meta-capabilities";

interface RegistryItem {
  spec: Meta29CapabilitySpec;
  entry: Meta29ApprovalEntry;
  score: { total: number; max: number; ready: boolean; missing: string[] };
}

export function AdminMeta29Panel() {
  const [loading, setLoading] = useState(true);
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const [items, setItems] = useState<RegistryItem[]>([]);
  const [dbStatus, setDbStatus] = useState<{
    postgresConfigured: boolean;
    tables: Record<string, boolean>;
    tableErrors: Record<string, string>;
  } | null>(null);
  const [rateLimit, setRateLimit] = useState<MetaRateLimitSnapshot | null>(null);
  const [postgresTables, setPostgresTables] = useState<string[]>([]);
  const [sqlText, setSqlText] = useState("");
  const [showSql, setShowSql] = useState(false);

  const [waveFilter, setWaveFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [aliasDraft, setAliasDraft] = useState<Record<string, string>>({});

  async function loadAll() {
    setLoading(true);
    try {
      const [regRes, sqlRes] = await Promise.all([
        fetchAdminMeta29Registry(),
        fetchAdminMeta29PostgresSql(),
      ]);
      if (regRes.ok && regRes.data) {
        setItems(regRes.data.capabilities);
        setDbStatus(regRes.data.dbStatus);
        setRateLimit(regRes.data.rateLimit);
        setPostgresTables(regRes.data.postgresTables);
        const nextNotes: Record<string, string> = {};
        const nextAlias: Record<string, string> = {};
        for (const c of regRes.data.capabilities) {
          nextNotes[c.spec.code] = c.entry.reviewerNotes || "";
          nextAlias[c.spec.code] = c.entry.sanitizedTestAssetAlias || "";
        }
        setNotesDraft(nextNotes);
        setAliasDraft(nextAlias);
      } else {
        toast.error(regRes.error || "Could not load Meta 29 capability registry.");
      }
      if (sqlRes.ok && sqlRes.data) {
        setSqlText(sqlRes.data.sql);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function patchCapability(code: string, patch: Partial<Meta29ApprovalEntry>) {
    setSavingCode(code);
    try {
      const res = await updateAdminMeta29Entry(code, patch);
      if (!res.ok) {
        toast.error(res.error || "Could not update capability status.");
        return;
      }
      await loadAll();
      toast.success(`Updated ${code}`);
    } finally {
      setSavingCode(null);
    }
  }

  async function handleCopySql() {
    if (!sqlText) return;
    await navigator.clipboard.writeText(sqlText);
    toast.success(`Copied ${postgresTables.length}-table Meta PostgreSQL SQL DDL.`);
  }

  async function handleDownloadEvidenceBundle() {
    const res = await fetchAdminMeta29EvidenceBundle();
    if (!res.ok || !res.data) {
      toast.error(res.error || "Could not generate evidence bundle.");
      return;
    }
    const blob = new Blob([JSON.stringify(res.data, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `selliboo-meta-29-evidence-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Downloaded sanitized Meta 29 evidence bundle JSON.");
  }

  const filtered = items.filter(({ spec, entry }) => {
    if (waveFilter !== "all" && String(spec.wave) !== waveFilter) return false;
    if (kindFilter !== "all" && spec.kind !== kindFilter) return false;
    if (statusFilter !== "all" && entry.externalMetaStatus !== statusFilter) return false;
    return true;
  });

  const readyCount = items.filter((i) => i.score.ready).length;
  const permissionCount = items.filter((i) => i.spec.kind === "permission").length;
  const featureCount = items.filter((i) => i.spec.kind === "feature").length;
  const tierCount = items.filter((i) => i.spec.kind === "access_tier").length;
  const approvedLiveCount = items.filter(
    (i) => i.entry.externalMetaStatus === "approved_live",
  ).length;
  const tableReadyCount = postgresTables.filter((t) => dbStatus?.tables?.[t]).length;

  return (
    <div className="space-y-6">
      {/* Top summary & DB / Evidence actions */}
      <div className="rounded-2xl border border-[#E5E2F5] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[#6039F5]" />
              <h2 className="text-lg font-bold text-[#16132B]">
                Meta App Review &amp; Readiness Registry ({items.length} Capabilities)
              </h2>
            </div>
            <p className="mt-1 text-sm text-[#524E6E]">
              Live tracking across {permissionCount} Graph/WhatsApp/Marketing permissions,{" "}
              {featureCount} App Features, and {tierCount} Marketing API Access Tier. No secret
              tokens ever appear in exported evidence bundles.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="btn btn-ghost btn-sm gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopySql()}
              disabled={!sqlText}
              className="btn btn-ghost btn-sm gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copy 25-Table Meta SQL</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSql((v) => !v)}
              className="btn btn-ghost btn-sm gap-1.5"
            >
              <Database className="h-3.5 w-3.5" />
              <span>{showSql ? "Hide Schema SQL" : "View Schema SQL"}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadEvidenceBundle()}
              className="btn btn-primary btn-sm gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Evidence JSON</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
            <p className="text-xs font-medium text-[#524E6E]">Tracked Capabilities</p>
            <p className="mt-1 text-xl font-bold text-[#16132B] tabular-nums">
              {items.length} / {items.length}
            </p>
          </div>
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
            <p className="text-xs font-medium text-[#524E6E]">Code & Gate Ready</p>
            <p className="mt-1 text-xl font-bold text-[#16132B] tabular-nums">
              {readyCount} / {items.length}
            </p>
          </div>
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
            <p className="text-xs font-medium text-[#524E6E]">Meta Approved Live</p>
            <p className="mt-1 text-xl font-bold text-[#6039F5] tabular-nums">
              {approvedLiveCount}
            </p>
          </div>
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
            <p className="text-xs font-medium text-[#524E6E]">Postgres Tables Probed</p>
            <p className="mt-1 text-xl font-bold text-[#16132B] tabular-nums">
              {tableReadyCount} / {postgresTables.length}
            </p>
          </div>
        </div>

        {rateLimit && (
          <div className="mt-3 flex flex-wrap items-center gap-4 rounded-xl border border-[#E5E2F5] bg-[#FAFAFE] px-3.5 py-2.5 text-xs text-[#524E6E] tabular-nums">
            <span className="font-semibold text-[#16132B]">Meta Rate Budget:</span>
            <span>Call Count: {rateLimit.callCountPct}%</span>
            <span>CPU Time: {rateLimit.totalCpuTimePct}%</span>
            <span>Total Time: {rateLimit.totalTimePct}%</span>
            <span>Ad Account Util: {rateLimit.adAccountUtilPct}%</span>
          </div>
        )}
      </div>

      {/* 25-Table Supabase Postgres Probe Grid */}
      <div className="rounded-2xl border border-[#E5E2F5] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#16132B]">
              Supabase PostgreSQL Meta Table Probe ({tableReadyCount}/{postgresTables.length}{" "}
              active)
            </h3>
            <p className="text-xs text-[#524E6E]">
              {dbStatus?.postgresConfigured
                ? "Connected to Supabase PostgreSQL. Durable storage fallback remains synchronized until all tables are verified."
                : "Supabase service credentials not set — running on encrypted durable Storage fallback."}
            </p>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {postgresTables.map((table) => {
            const exists = Boolean(dbStatus?.tables?.[table]);
            const err = dbStatus?.tableErrors?.[table];
            return (
              <div
                key={table}
                title={err || (exists ? "Table verified" : "Apply SQL DDL in Supabase SQL Editor")}
                className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                  exists
                    ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                    : "border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E]"
                }`}
              >
                {exists ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#15803D]" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#9A5B00]" />
                )}
                <span className="truncate font-mono text-[11px]">{table}</span>
              </div>
            );
          })}
        </div>

        {showSql && sqlText && (
          <div className="mt-4">
            <pre className="max-h-72 overflow-auto rounded-xl border border-[#E5E2F5] bg-[#16132B] p-4 font-mono text-[11px] leading-relaxed text-[#E5E2F5]">
              {sqlText}
            </pre>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="field w-40"
          aria-label="Filter by delivery wave"
          value={waveFilter}
          onChange={(e) => setWaveFilter(e.target.value)}
        >
          <option value="all">All Waves</option>
          <option value="1">Wave 1</option>
          <option value="2">Wave 2</option>
          <option value="3">Wave 3</option>
          <option value="4">Wave 4</option>
        </select>

        <select
          className="field w-48"
          aria-label="Filter by capability kind"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="all">All Kinds</option>
          <option value="permission">Permissions ({permissionCount})</option>
          <option value="feature">App Features ({featureCount})</option>
          <option value="access_tier">Access Tier ({tierCount})</option>
        </select>

        <select
          className="field w-52"
          aria-label="Filter by Meta approval status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">All Meta Statuses</option>
          <option value="approved_live">Approved Live</option>
          <option value="dev_only">Dev / Sandbox Only</option>
          <option value="pending_review">Pending Review</option>
          <option value="not_submitted">Not Submitted</option>
        </select>
      </div>

      {/* Registry Table */}
      <div className="overflow-x-auto rounded-2xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th># / Wave</th>
              <th>Capability</th>
              <th>Verification Checklist (100% Gate)</th>
              <th>Code & Meta Review</th>
              <th>Test Asset Alias & Reviewer Notes</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {filtered.map(({ spec, entry, score }) => {
              const busy = savingCode === spec.code;
              return (
                <tr key={spec.code} className="align-top">
                  <td className="whitespace-nowrap">
                    <div className="font-mono text-xs font-bold text-[#16132B]">
                      #{String(spec.index).padStart(2, "0")}
                    </div>
                    <div className="mt-1 inline-block rounded bg-[#F2EEFE] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#4C26DC]">
                      Wave {spec.wave} · {spec.kind.replace("_", " ")}
                    </div>
                  </td>
                  <td className="min-w-[230px]">
                    <div className="font-mono text-xs font-bold text-[#16132B]">{spec.code}</div>
                    <div className="mt-0.5 text-xs font-semibold text-[#16132B]">{spec.label}</div>
                    <p className="mt-1 text-[11px] leading-snug text-[#524E6E]">
                      {spec.businessPurpose}
                    </p>
                    <div className="mt-1.5 text-[11px] font-semibold text-[#6039F5] tabular-nums">
                      Readiness: {score.total}/{score.max} ({score.ready ? "Ready" : "Incomplete"})
                    </div>
                  </td>
                  <td className="min-w-[210px]">
                    <div className="grid grid-cols-1 gap-1.5 text-xs">
                      {(
                        [
                          ["uiVerified", "UI workflow verified"],
                          ["serverGateVerified", "Server gate enforced"],
                          ["positiveTestPassed", "Positive test passed"],
                          ["negativeTestPassed", "Negative gate test passed"],
                          ["evidenceReady", "Screencast evidence ready"],
                        ] as const
                      ).map(([field, label]) => (
                        <label
                          key={field}
                          className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#16132B]"
                        >
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={Boolean(entry[field])}
                            onChange={(e) =>
                              void patchCapability(spec.code, { [field]: e.target.checked })
                            }
                            className="h-3.5 w-3.5 accent-[#6039F5]"
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </td>
                  <td className="min-w-[180px] space-y-2">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-[#524E6E]">
                        Code Review
                      </label>
                      <select
                        disabled={busy}
                        value={entry.codeReviewStatus}
                        onChange={(e) =>
                          void patchCapability(spec.code, {
                            codeReviewStatus: e.target
                              .value as Meta29ApprovalEntry["codeReviewStatus"],
                          })
                        }
                        className="mt-0.5 w-full rounded-lg border border-[#C6C0DE] bg-white px-2 py-1 text-xs"
                      >
                        <option value="pending">Pending</option>
                        <option value="verified">Verified</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-[#524E6E]">
                        Meta App Review
                      </label>
                      <select
                        disabled={busy}
                        value={entry.externalMetaStatus}
                        onChange={(e) =>
                          void patchCapability(spec.code, {
                            externalMetaStatus: e.target
                              .value as Meta29ApprovalEntry["externalMetaStatus"],
                          })
                        }
                        className="mt-0.5 w-full rounded-lg border border-[#C6C0DE] bg-white px-2 py-1 text-xs"
                      >
                        <option value="dev_only">Dev / Sandbox Only</option>
                        <option value="pending_review">Pending Review</option>
                        <option value="approved_live">Approved Live</option>
                        <option value="not_submitted">Not Submitted</option>
                      </select>
                    </div>
                  </td>
                  <td className="min-w-[230px] space-y-2">
                    <input
                      type="text"
                      placeholder="Sanitized test asset alias"
                      value={aliasDraft[spec.code] ?? ""}
                      onChange={(e) =>
                        setAliasDraft((prev) => ({ ...prev, [spec.code]: e.target.value }))
                      }
                      className="w-full rounded-lg border border-[#C6C0DE] px-2.5 py-1 text-xs"
                    />
                    <textarea
                      rows={2}
                      placeholder="Reviewer notes or rejection feedback..."
                      value={notesDraft[spec.code] ?? ""}
                      onChange={(e) =>
                        setNotesDraft((prev) => ({ ...prev, [spec.code]: e.target.value }))
                      }
                      className="w-full rounded-lg border border-[#C6C0DE] px-2.5 py-1 text-xs"
                    />
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void patchCapability(spec.code, {
                          sanitizedTestAssetAlias: aliasDraft[spec.code] ?? "",
                          reviewerNotes: notesDraft[spec.code] ?? "",
                        })
                      }
                      className="btn btn-ghost btn-sm"
                    >
                      {busy ? "Saving…" : "Save"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {!loading && filtered.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-sm text-[#524E6E]">
                  No capabilities match the selected wave/kind/status filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
