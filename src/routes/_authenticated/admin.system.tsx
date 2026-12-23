import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, Database, Eye, Globe, RotateCw, ShieldAlert, Webhook } from "lucide-react";
import { toast } from "sonner";
import {
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  LoadState,
} from "@/components/admin-shell";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { isMfaRequiredError, type MfaChallengeDetail } from "@/lib/mfa-security";
import {
  adminBackfillPostgres,
  adminVerifyPostgresMigration,
  adminCheckSchemaDrift,
  adminDownloadSchemaDoc,
  adminDrainWebhookQueue,
  adminReplayWebhook,
  adminReplayWebhookQueueJob,
  adminTikTokPropertyAction,
  adminTikTokRegisterWebhook,
  adminUpdateSystemSettings,
  formatDateTime,
  useAdminSession,
  useAdminSystemInfo,
  useAdminTikTokStatus,
  useAdminWebhookDlq,
  useAdminWebhookMetrics,
  useAdminWebhookQueue,
  useAdminWebhooks,
  type AdminGlobalSystemSettings,
  type AdminWebhookEvent,
} from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/system")({
  head: () => ({
    meta: [
      { title: "System, kill switches & webhooks · selliboo admin" },
      {
        name: "description",
        content:
          "Global kill switches, diagnostics, Postgres backfill, and webhook replay console.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: SystemConsole,
});

function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function SystemConsole() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";
  const systemQuery = useAdminSystemInfo();

  const [tab, setTab] = useState<"switches" | "webhooks" | "database" | "tiktok">("switches");
  const [draft, setDraft] = useState<AdminGlobalSystemSettings | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingSwitchesRef = useRef<Partial<AdminGlobalSystemSettings> | null>(null);
  const pendingMfaRetryRef = useRef<(() => void) | null>(null);
  const [ttDomain, setTtDomain] = useState("selliboo.com.ng");
  const [ttWebhookUrl, setTtWebhookUrl] = useState("");
  const [ttLastSignature, setTtLastSignature] = useState<string>("");
  const [ttLastRawDetails, setTtLastRawDetails] = useState<string>("");
  const tiktokQuery = useAdminTikTokStatus(tab === "tiktok");

  // Webhooks filter & drawer
  const [whSubTab, setWhSubTab] = useState<"log" | "queue" | "dlq">("log");
  const [whPage, setWhPage] = useState(1);
  const [whProvider, setWhProvider] = useState("all");
  const [whStatus, setWhStatus] = useState("all");
  const [whQ, setWhQ] = useState("");
  const [selectedWebhook, setSelectedWebhook] = useState<AdminWebhookEvent | null>(null);

  const [queuePage, setQueuePage] = useState(1);
  const [queueStatus, setQueueStatus] = useState("all");
  const [queueEndpoint, setQueueEndpoint] = useState("all");

  const [dlqPage, setDlqPage] = useState(1);
  const [dlqEndpoint, setDlqEndpoint] = useState("all");
  const [dlqIncludeResolved, setDlqIncludeResolved] = useState(false);

  const webhooksQuery = useAdminWebhooks({
    page: whPage,
    pageSize: 25,
    provider: whProvider,
    status: whStatus,
    q: whQ,
  });
  const webhookMetricsQuery = useAdminWebhookMetrics();
  const webhookQueueQuery = useAdminWebhookQueue({
    page: queuePage,
    pageSize: 25,
    status: queueStatus,
    endpoint: queueEndpoint,
  });
  const webhookDlqQuery = useAdminWebhookDlq({
    page: dlqPage,
    pageSize: 25,
    endpoint: dlqEndpoint,
    includeResolved: dlqIncludeResolved,
  });

  useEffect(() => {
    if (systemQuery.data?.settings) {
      setDraft(systemQuery.data.settings);
    }
  }, [systemQuery.data?.settings]);

  useEffect(() => {
    if (tiktokQuery.data?.defaultDomain) {
      setTtDomain((cur) => cur || tiktokQuery.data!.defaultDomain);
    }
    if (tiktokQuery.data?.webhookCallbackUrl) {
      setTtWebhookUrl((cur) => cur || tiktokQuery.data!.webhookCallbackUrl);
    }
  }, [tiktokQuery.data]);

  const saveSwitches = useMutation({
    mutationFn: (next: Partial<AdminGlobalSystemSettings>) => {
      pendingSwitchesRef.current = next;
      return adminUpdateSystemSettings(next);
    },
    onSuccess: () => {
      pendingSwitchesRef.current = null;
      toast.success("Platform system flags updated");
      void qc.invalidateQueries({ queryKey: ["admin", "system"] });
      void qc.invalidateQueries({ queryKey: ["platform", "status"] });
    },
    onError: (e) => {
      if (isMfaRequiredError(e)) {
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Could not save system settings");
    },
  });

  const backfillPg = useMutation({
    mutationFn: (dryRun: boolean) => adminBackfillPostgres({ dryRun }),
    onSuccess: (res) => {
      if (res.available) {
        const touched = Object.keys(res.tableCounts ?? {}).length;
        const prefix = res.dryRun ? "Dry-run preview:" : "Synced";
        toast.success(
          `${prefix} ${res.syncedRows} rows across ${touched} normalized PostgreSQL tables`,
        );
      } else {
        toast.error(res.skippedReason || "Apply the PostgreSQL schema first.");
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "PostgreSQL backfill failed"),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "system"] });
    },
  });

  const verifyPg = useMutation({
    mutationFn: () => adminVerifyPostgresMigration(),
    onSuccess: ({ verification: v }) => {
      if (v.verified) {
        toast.success(`Verified: all ${v.checkedRecords} legacy records are in PostgreSQL`);
      } else {
        const tables = Object.keys(v.missing).join(", ");
        toast.error(
          v.errors[0] ??
            `${v.missingCount} of ${v.checkedRecords} legacy records missing (${tables}). Run the sync again.`,
        );
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Verification failed"),
  });

  const replayWh = useMutation({
    mutationFn: (id: string) => adminReplayWebhook(id),
    onSuccess: (res) => {
      if (res.ok) toast.success(`Replayed: ${res.detail}`);
      else toast.error(`Replay returned ${res.httpStatus}: ${res.detail}`);
      void qc.invalidateQueries({ queryKey: ["admin", "webhooks"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Webhook replay failed"),
  });

  const drainQueue = useMutation({
    mutationFn: () => adminDrainWebhookQueue(),
    onSuccess: (res) => {
      toast.success(
        `Recovered ${res.recovered.recoveredIds.length} stuck · processed ${res.drained.processed} (completed ${res.drained.completed}, DLQ ${res.drained.deadLettered})`,
      );
      void qc.invalidateQueries({ queryKey: ["admin", "webhooks"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Queue drain failed"),
  });

  const replayQueueJob = useMutation({
    mutationFn: ({ jobId, force }: { jobId: string; force?: boolean }) =>
      adminReplayWebhookQueueJob(jobId, Boolean(force)),
    onSuccess: (res) => {
      if (res.ok) toast.success(`Job replayed: ${res.detail}`);
      else toast.error(`Job replay returned ${res.httpStatus}: ${res.detail}`);
      void qc.invalidateQueries({ queryKey: ["admin", "webhooks"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Queue job replay failed"),
  });

  const tiktokProperty = useMutation({
    mutationFn: (params: { action: "add" | "verify"; domain: string }) =>
      adminTikTokPropertyAction(params),
    onSuccess: (res) => {
      if (res.signature) {
        setTtLastSignature(res.signature);
        setTtLastRawDetails("");
      } else if (res.rawDetails) {
        setTtLastRawDetails(res.rawDetails);
      }
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      void qc.invalidateQueries({ queryKey: ["admin", "system", "tiktok"] });
    },
    onError: (e, vars) => {
      if (isMfaRequiredError(e)) {
        pendingMfaRetryRef.current = () => tiktokProperty.mutate(vars);
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "TikTok domain request failed");
    },
  });

  const tiktokWebhook = useMutation({
    mutationFn: (vars: { callbackUrl?: string; eventType: "DIRECT_MESSAGE" | "COMMENT" }) =>
      adminTikTokRegisterWebhook(vars.callbackUrl, vars.eventType),
    onSuccess: (res) => {
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      void qc.invalidateQueries({ queryKey: ["admin", "system", "tiktok"] });
    },
    onError: (e, vars) => {
      if (isMfaRequiredError(e)) {
        pendingMfaRetryRef.current = () => tiktokWebhook.mutate(vars);
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "TikTok webhook registration failed");
    },
  });

  const copyText = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Could not copy automatically — select and copy the text.");
    }
  };

  const sys = systemQuery.data;
  const diag = sys?.diagnostics;
  const dbStatus = sys?.databaseStatus;

  const SWITCHES: ReadonlyArray<{
    key: keyof Pick<
      AdminGlobalSystemSettings,
      | "maintenanceMode"
      | "disableNewSignups"
      | "pauseAiAutoReplies"
      | "pauseSocialPublishing"
      | "pausePaystackCheckouts"
      | "whatsappWebhooksEnabled"
      | "metaWebhooksEnabled"
      | "tiktokWebhooksEnabled"
    >;
    label: string;
    desc: string;
    dangerOnTrue?: boolean;
  }> = [
    {
      key: "maintenanceMode",
      label: "Global maintenance banner",
      desc: "Displays an urgent scheduled maintenance banner inside every merchant dashboard.",
      dangerOnTrue: true,
    },
    {
      key: "disableNewSignups",
      label: "Freeze new workspace signups",
      desc: "Blocks new account provisioning and storefront auto-creation across the platform.",
      dangerOnTrue: true,
    },
    {
      key: "pausePaystackCheckouts",
      label: "Pause Paystack checkouts & upgrades",
      desc: "Halts plan upgrades, credit top-ups, and storefront Paystack checkout initialization.",
      dangerOnTrue: true,
    },
    {
      key: "pauseAiAutoReplies",
      label: "Pause Gemini AI reply drafts",
      desc: "Stops AI reply suggestions & auto-drafts globally while preserving manual Inbox replies.",
      dangerOnTrue: true,
    },
    {
      key: "pauseSocialPublishing",
      label: "Pause scheduled Social Studio publishing",
      desc: "Halts outbound Instagram, Facebook, and TikTok post publishing.",
      dangerOnTrue: true,
    },
    {
      key: "whatsappWebhooksEnabled",
      label: "Accept WhatsApp Cloud API webhooks",
      desc: "When disabled, inbound WhatsApp webhook deliveries return 503 for later retry.",
    },
    {
      key: "metaWebhooksEnabled",
      label: "Accept Meta (Instagram & Facebook) webhooks",
      desc: "Controls ingestion of inbound Instagram/Messenger DMs and comments.",
    },
    {
      key: "tiktokWebhooksEnabled",
      label: "Accept TikTok webhooks",
      desc: "Controls ingestion of inbound TikTok Business events.",
    },
  ];

  const drift = useMutation({
    mutationFn: () => adminCheckSchemaDrift(),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Drift check failed"),
  });
  const downloadDoc = useMutation({
    mutationFn: () => adminDownloadSchemaDoc(),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Download failed"),
  });
  const driftResult = drift.data;

  return (
    <AdminShell
      title="System, kill switches & webhooks"
      intro="Platform-wide circuit breakers, live environment diagnostics, webhook delivery replay console, and PostgreSQL schema migration tools."
    >
      <LoadState loading={systemQuery.isLoading} error={systemQuery.error} />

      <div className="mb-5 flex flex-wrap gap-2">
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "switches"}
          onClick={() => setTab("switches")}
        >
          Kill switches & diagnostics
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "webhooks"}
          onClick={() => setTab("webhooks")}
        >
          Webhook delivery & replay
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "database"}
          onClick={() => setTab("database")}
        >
          PostgreSQL schema & backfill
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "tiktok"}
          onClick={() => setTab("tiktok")}
        >
          TikTok Business API
        </button>
      </div>

      {tab === "switches" && draft && (
        <div className="grid gap-6 lg:grid-cols-12">
          <section className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-7">
            <div className="flex items-center gap-2">
              <ShieldAlert size={18} className="text-[#991B1B]" aria-hidden="true" />
              <h2 className="text-base font-bold text-[#16132B]">
                Circuit breakers & kill switches
              </h2>
            </div>

            <div className="divide-y divide-[#F1EFF9]">
              {SWITCHES.map((sw) => (
                <label
                  key={sw.key}
                  className="flex cursor-pointer items-center justify-between gap-4 py-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#16132B]">{sw.label}</p>
                    <p className="text-xs text-[#524E6E]">{sw.desc}</p>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!isSuperAdmin}
                    checked={Boolean(draft[sw.key])}
                    onChange={(e) => setDraft({ ...draft, [sw.key]: e.target.checked })}
                    className="h-5 w-5 shrink-0 accent-[#6039F5]"
                  />
                </label>
              ))}
            </div>

            <label className="block text-sm font-semibold text-[#16132B]">
              Maintenance banner message
              <input
                disabled={!isSuperAdmin}
                className="field mt-1"
                value={draft.maintenanceMessage}
                onChange={(e) => setDraft({ ...draft, maintenanceMessage: e.target.value })}
              />
            </label>

            {isSuperAdmin && (
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  disabled={saveSwitches.isPending}
                  onClick={() =>
                    saveSwitches.mutate({
                      maintenanceMode: draft.maintenanceMode,
                      maintenanceMessage: draft.maintenanceMessage,
                      disableNewSignups: draft.disableNewSignups,
                      pauseAiAutoReplies: draft.pauseAiAutoReplies,
                      pauseSocialPublishing: draft.pauseSocialPublishing,
                      pausePaystackCheckouts: draft.pausePaystackCheckouts,
                      whatsappWebhooksEnabled: draft.whatsappWebhooksEnabled,
                      metaWebhooksEnabled: draft.metaWebhooksEnabled,
                      tiktokWebhooksEnabled: draft.tiktokWebhooksEnabled,
                    })
                  }
                  className="btn btn-primary"
                >
                  {saveSwitches.isPending ? "Applying…" : "Save circuit breakers"}
                </button>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-5">
            <h2 className="mb-3 text-base font-bold text-[#16132B]">
              Live platform integration diagnostics
            </h2>
            <p className="mb-4 text-xs text-[#524E6E]">
              Server-side readiness check without exposing secret values.
            </p>
            <div className="divide-y divide-[#F1EFF9] text-sm">
              {[
                ["Supabase Service Role", diag?.supabaseServiceRole],
                ["Paystack Secret Key", diag?.paystackConfigured],
                ["Gemini API Key", diag?.geminiConfigured],
                ["Meta App ID & Secret", diag?.metaOAuthConfigured],
                ["WhatsApp Verify Token", diag?.whatsappVerifyConfigured],
                ["TikTok Client Credentials", diag?.tiktokOAuthConfigured],
                ["Persistent Storage Bucket", diag?.persistentStorageConfigured],
                ["HMAC Session Signing Secret", diag?.sessionSigningConfigured],
              ].map(([name, ok]) => (
                <div key={String(name)} className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-[#16132B]">{name}</span>
                  <AdminStatusBadge
                    status={ok ? "ok" : "bad"}
                    label={ok ? "Configured" : "Missing"}
                  />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === "webhooks" && (
        <div className="space-y-4">
          {webhookMetricsQuery.data?.metrics && (
            <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-[#16132B]">
                    Durable Webhook Queue & Reliability
                  </h2>
                  <AdminStatusBadge
                    status={
                      webhookMetricsQuery.data.metrics.storage?.backend === "postgres"
                        ? "ok"
                        : webhookMetricsQuery.data.metrics.storage?.durable
                          ? "warn"
                          : "bad"
                    }
                    label={
                      webhookMetricsQuery.data.metrics.storage?.backend === "postgres"
                        ? "PostgreSQL Durable"
                        : webhookMetricsQuery.data.metrics.storage?.backend === "local_test_file"
                          ? "Local Test Store"
                          : "Storage Unavailable"
                    }
                  />
                  {!webhookMetricsQuery.data.metrics.slo.overallHealthy && (
                    <AdminStatusBadge status="warn" label="SLO Attention" />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={webhookMetricsQuery.isFetching}
                    onClick={() => void webhookMetricsQuery.refetch()}
                    className="btn btn-ghost btn-sm gap-1"
                  >
                    <RotateCw
                      size={12}
                      className={webhookMetricsQuery.isFetching ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                    <span>Refresh</span>
                  </button>
                  {isSuperAdmin && (
                    <button
                      type="button"
                      disabled={drainQueue.isPending}
                      onClick={() => drainQueue.mutate()}
                      className="btn btn-primary btn-sm"
                    >
                      {drainQueue.isPending ? "Draining…" : "Recover & drain queue"}
                    </button>
                  )}
                </div>
              </div>

              {(() => {
                const m = webhookMetricsQuery.data.metrics;
                const failedTotal = m.failedJobsCount ?? m.retryScheduledCount + m.dlqDepth;
                const lastRun = m.lastWorkerExecution;
                return (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Queue depth</p>
                      <p className="font-mono text-base font-bold text-[#16132B] tabular-nums">
                        {m.queueDepth}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        {m.pendingCount} pending · {m.processingCount} active
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Oldest pending job</p>
                      <p
                        className={`font-mono text-base font-bold tabular-nums ${
                          !m.slo.queueAgeHealthy ? "text-[#B42318]" : "text-[#16132B]"
                        }`}
                      >
                        {m.queueDepth > 0 || m.oldestPendingAgeMs > 0
                          ? formatDurationCompact(m.oldestPendingAgeMs)
                          : "None"}
                      </p>
                      <p className="mt-0.5 truncate text-[10px] text-[#524E6E] tabular-nums">
                        {m.oldestPendingAt ? formatDateTime(m.oldestPendingAt) : "Queue idle"}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Processing latency</p>
                      <p
                        className={`font-mono text-base font-bold tabular-nums ${
                          !m.slo.latencyHealthy ? "text-[#D97706]" : "text-[#16132B]"
                        }`}
                      >
                        {m.avgLatencyMs} ms
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        P95 {m.latencyP95Ms} ms · {m.latencySampleCount} samples
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Failed jobs</p>
                      <p
                        className={`font-mono text-base font-bold tabular-nums ${
                          failedTotal > 0 ? "text-[#B42318]" : "text-[#16132B]"
                        }`}
                      >
                        {failedTotal}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        {m.retryScheduledCount} retrying · {m.dlqDepth} DLQ
                      </p>
                    </div>

                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Last successful worker</p>
                      <p className="truncate font-mono text-xs font-bold text-[#16132B] tabular-nums pt-0.5">
                        {lastRun ? formatDateTime(lastRun.finishedAt) : "Not yet run"}
                      </p>
                      <p className="mt-1 truncate text-[10px] text-[#524E6E] tabular-nums">
                        {lastRun
                          ? `${lastRun.trigger} · ${lastRun.durationMs}ms · ${lastRun.processed} jobs · ${lastRun.recoveredCount} recovered`
                          : "Scheduled every 1m via CRON_SECRET"}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Completed</p>
                      <p className="font-mono text-base font-bold text-[#16A34A] tabular-nums">
                        {m.completedTotal}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        {m.crashRecoveredTotal} lease recovered
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Dead-letter vault</p>
                      <p className="font-mono text-base font-bold text-[#B42318] tabular-nums">
                        {m.dlqDepth}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        {m.dlqMovedTotal} lifetime moved
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-2.5">
                      <p className="text-[11px] text-[#524E6E]">Deduped</p>
                      <p className="font-mono text-base font-bold text-[#6039F5] tabular-nums">
                        {m.duplicateTotal}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#524E6E] tabular-nums">
                        {Math.round(m.duplicateRate * 100)}% dedupe rate
                      </p>
                    </div>
                  </div>
                );
              })()}

              {webhookMetricsQuery.data.metrics.activeAlerts.length > 0 && (
                <div className="space-y-1.5">
                  {webhookMetricsQuery.data.metrics.activeAlerts.map((alert) => (
                    <div
                      key={alert.id}
                      className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
                    >
                      <span className="font-semibold uppercase">{alert.severity}</span> ·{" "}
                      {alert.message} ({alert.count})
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="tabbtn"
              aria-pressed={whSubTab === "log"}
              onClick={() => setWhSubTab("log")}
            >
              Delivery Log
            </button>
            <button
              type="button"
              className="tabbtn"
              aria-pressed={whSubTab === "queue"}
              onClick={() => setWhSubTab("queue")}
            >
              PostgreSQL Queue ({webhookMetricsQuery.data?.metrics.queueDepth ?? 0})
            </button>
            <button
              type="button"
              className="tabbtn"
              aria-pressed={whSubTab === "dlq"}
              onClick={() => setWhSubTab("dlq")}
            >
              Dead-Letter Vault ({webhookMetricsQuery.data?.metrics.dlqDepth ?? 0})
            </button>
          </div>

          {whSubTab === "log" && (
            <>
              <div className="flex flex-wrap gap-3">
                <input
                  className="field max-w-sm"
                  placeholder="Search event type, slug, summary or error"
                  aria-label="Search webhook events"
                  value={whQ}
                  onChange={(e) => {
                    setWhQ(e.target.value);
                    setWhPage(1);
                  }}
                />
                <select
                  className="field w-40"
                  aria-label="Filter provider"
                  value={whProvider}
                  onChange={(e) => {
                    setWhProvider(e.target.value);
                    setWhPage(1);
                  }}
                >
                  <option value="all">All providers</option>
                  <option value="paystack">Paystack</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="meta">Meta</option>
                  <option value="tiktok">TikTok</option>
                </select>
                <select
                  className="field w-36"
                  aria-label="Filter delivery status"
                  value={whStatus}
                  onChange={(e) => {
                    setWhStatus(e.target.value);
                    setWhPage(1);
                  }}
                >
                  <option value="all">All statuses</option>
                  <option value="ok">OK</option>
                  <option value="failed">Failed</option>
                  <option value="skipped">Skipped</option>
                </select>
              </div>

              <LoadState loading={webhooksQuery.isLoading} error={webhooksQuery.error} />

              <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
                <table>
                  <thead>
                    <tr>
                      <th>Received</th>
                      <th>Provider</th>
                      <th>Event</th>
                      <th>Summary</th>
                      <th>Status</th>
                      <th>Replays</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {(webhooksQuery.data?.events ?? []).map((w) => (
                      <tr key={w.id}>
                        <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                          {formatDateTime(w.createdAt)}
                        </td>
                        <td className="capitalize font-semibold">{w.provider}</td>
                        <td className="font-mono text-xs">{w.eventType}</td>
                        <td className="max-w-[260px] truncate text-xs text-[#524E6E]">
                          {w.payloadSummary}
                        </td>
                        <td>
                          <AdminStatusBadge
                            status={
                              w.status === "ok" ? "ok" : w.status === "failed" ? "bad" : "warn"
                            }
                            label={`${w.status} (${w.httpStatus})`}
                          />
                        </td>
                        <td className="font-mono text-xs tabular-nums">{w.replayCount}</td>
                        <td className="whitespace-nowrap text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedWebhook(w)}
                            className="btn btn-ghost btn-sm mr-2 gap-1"
                          >
                            <Eye size={13} aria-hidden="true" />
                            <span>Payload</span>
                          </button>
                          {isSuperAdmin && (
                            <button
                              type="button"
                              disabled={replayWh.isPending}
                              onClick={() => replayWh.mutate(w.id)}
                              className="btn btn-ghost btn-sm gap-1"
                            >
                              <RotateCw size={13} aria-hidden="true" />
                              <span>Replay</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!webhooksQuery.isLoading &&
                      (webhooksQuery.data?.events ?? []).length === 0 && (
                        <tr>
                          <td colSpan={7}>
                            <AdminEmptyState message="No webhook deliveries logged yet." />
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
              <AdminPaginationBar
                pagination={webhooksQuery.data?.pagination}
                onPageChange={setWhPage}
              />
            </>
          )}

          {whSubTab === "queue" && (
            <>
              <div className="flex flex-wrap gap-3">
                <select
                  className="field w-44"
                  aria-label="Filter queue status"
                  value={queueStatus}
                  onChange={(e) => {
                    setQueueStatus(e.target.value);
                    setQueuePage(1);
                  }}
                >
                  <option value="all">All job statuses</option>
                  <option value="pending">Pending</option>
                  <option value="processing">Processing</option>
                  <option value="retry_scheduled">Retry scheduled</option>
                  <option value="completed">Completed</option>
                  <option value="dead_letter">Dead letter</option>
                </select>
                <select
                  className="field w-40"
                  aria-label="Filter queue endpoint"
                  value={queueEndpoint}
                  onChange={(e) => {
                    setQueueEndpoint(e.target.value);
                    setQueuePage(1);
                  }}
                >
                  <option value="all">All endpoints</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="meta">Meta</option>
                  <option value="instagram">Instagram</option>
                  <option value="tiktok">TikTok</option>
                  <option value="paystack">Paystack</option>
                </select>
              </div>

              <LoadState loading={webhookQueueQuery.isLoading} error={webhookQueueQuery.error} />

              <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
                <table>
                  <thead>
                    <tr>
                      <th>Received</th>
                      <th>Endpoint</th>
                      <th>Event & store</th>
                      <th>Attempts</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {(webhookQueueQuery.data?.items ?? []).map((job) => (
                      <tr key={job.id}>
                        <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                          {formatDateTime(job.receivedAt)}
                        </td>
                        <td className="text-xs">
                          <span className="font-semibold capitalize text-[#16132B]">
                            {job.endpoint}
                          </span>
                          <div className="font-mono text-[11px] text-[#524E6E]">{job.provider}</div>
                        </td>
                        <td className="max-w-[280px] text-xs">
                          <div className="font-mono text-[#16132B]">
                            {job.eventKind}
                            {job.tenantSlug ? ` · ${job.tenantSlug}` : ""}
                          </div>
                          <div className="truncate text-[#524E6E]">{job.payloadSummary}</div>
                          {job.lastError && (
                            <div className="truncate text-[11px] text-[#B42318]">
                              {job.lastError}
                            </div>
                          )}
                        </td>
                        <td className="font-mono text-xs tabular-nums">
                          {job.attempts}/{job.maxAttempts}
                        </td>
                        <td>
                          <AdminStatusBadge
                            status={
                              job.status === "completed"
                                ? "ok"
                                : job.status === "dead_letter"
                                  ? "bad"
                                  : "warn"
                            }
                            label={job.status}
                          />
                        </td>
                        <td className="whitespace-nowrap text-right">
                          {isSuperAdmin && (
                            <button
                              type="button"
                              disabled={replayQueueJob.isPending || !job.rawPayloadAvailable}
                              onClick={() =>
                                replayQueueJob.mutate({
                                  jobId: job.id,
                                  force: job.status === "completed",
                                })
                              }
                              className="btn btn-ghost btn-sm gap-1"
                            >
                              <RotateCw size={13} aria-hidden="true" />
                              <span>Replay</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!webhookQueueQuery.isLoading &&
                      (webhookQueueQuery.data?.items ?? []).length === 0 && (
                        <tr>
                          <td colSpan={6}>
                            <AdminEmptyState message="No webhook queue jobs match these filters." />
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
              <AdminPaginationBar
                pagination={webhookQueueQuery.data?.pagination}
                onPageChange={setQueuePage}
              />
            </>
          )}

          {whSubTab === "dlq" && (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <select
                  className="field w-40"
                  aria-label="Filter DLQ endpoint"
                  value={dlqEndpoint}
                  onChange={(e) => {
                    setDlqEndpoint(e.target.value);
                    setDlqPage(1);
                  }}
                >
                  <option value="all">All endpoints</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="meta">Meta</option>
                  <option value="instagram">Instagram</option>
                  <option value="tiktok">TikTok</option>
                  <option value="paystack">Paystack</option>
                </select>
                <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
                  <input
                    type="checkbox"
                    checked={dlqIncludeResolved}
                    onChange={(e) => {
                      setDlqIncludeResolved(e.target.checked);
                      setDlqPage(1);
                    }}
                    className="h-4 w-4 accent-[#6039F5]"
                  />
                  <span>Include resolved</span>
                </label>
              </div>

              <LoadState loading={webhookDlqQuery.isLoading} error={webhookDlqQuery.error} />

              <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
                <table>
                  <thead>
                    <tr>
                      <th>Dead-lettered</th>
                      <th>Endpoint</th>
                      <th>Event & store</th>
                      <th>Error</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {(webhookDlqQuery.data?.items ?? []).map((item) => (
                      <tr key={item.id}>
                        <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                          {formatDateTime(item.deadLetteredAt)}
                        </td>
                        <td className="text-xs">
                          <span className="font-semibold capitalize text-[#16132B]">
                            {item.endpoint}
                          </span>
                          <div className="font-mono text-[11px] text-[#524E6E]">
                            {item.attempts}/{item.maxAttempts} attempts
                          </div>
                        </td>
                        <td className="max-w-[240px] text-xs">
                          <div className="font-mono text-[#16132B]">
                            {item.eventKind}
                            {item.tenantSlug ? ` · ${item.tenantSlug}` : ""}
                          </div>
                          <div className="truncate text-[#524E6E]">{item.payloadSummary}</div>
                        </td>
                        <td className="max-w-[260px] truncate text-xs text-[#B42318]">
                          {item.lastError}
                        </td>
                        <td>
                          <AdminStatusBadge
                            status={item.resolvedAt ? "ok" : "bad"}
                            label={item.resolvedAt ? "Resolved" : "Open"}
                          />
                        </td>
                        <td className="whitespace-nowrap text-right">
                          {isSuperAdmin && (
                            <button
                              type="button"
                              disabled={replayQueueJob.isPending || !item.rawPayloadAvailable}
                              onClick={() =>
                                replayQueueJob.mutate({
                                  jobId: item.jobId,
                                  force: true,
                                })
                              }
                              className="btn btn-ghost btn-sm gap-1"
                            >
                              <RotateCw size={13} aria-hidden="true" />
                              <span>Replay job</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!webhookDlqQuery.isLoading &&
                      (webhookDlqQuery.data?.items ?? []).length === 0 && (
                        <tr>
                          <td colSpan={6}>
                            <AdminEmptyState message="Dead-letter vault is empty." />
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
              <AdminPaginationBar
                pagination={webhookDlqQuery.data?.pagination}
                onPageChange={setDlqPage}
              />
            </>
          )}
        </div>
      )}

      {tab === "database" && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Database size={18} className="text-[#6039F5]" aria-hidden="true" />
                <div>
                  <h2 className="text-base font-bold text-[#16132B]">
                    Enterprise PostgreSQL table readiness
                  </h2>
                  <p className="text-xs text-[#524E6E]">
                    Enterprise data uses Postgres-first writes with durable Storage fallback until
                    these SQL tables are provisioned.
                    {dbStatus?.supabaseHost ? (
                      <>
                        {" "}
                        Connected project:{" "}
                        <span className="font-mono font-semibold text-[#16132B]">
                          {dbStatus.supabaseHost}
                        </span>
                      </>
                    ) : null}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={systemQuery.isFetching}
                  onClick={() => void systemQuery.refetch()}
                  className="btn btn-ghost btn-sm gap-1.5"
                >
                  <RotateCw
                    size={13}
                    className={systemQuery.isFetching ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  <span>{systemQuery.isFetching ? "Checking…" : "Re-check status"}</span>
                </button>
                {isSuperAdmin && (
                  <>
                    <button
                      type="button"
                      disabled={backfillPg.isPending}
                      onClick={() => backfillPg.mutate(true)}
                      className="btn btn-ghost btn-sm"
                    >
                      {backfillPg.isPending ? "Running…" : "Dry-run preview"}
                    </button>
                    <button
                      type="button"
                      disabled={backfillPg.isPending}
                      onClick={() => backfillPg.mutate(false)}
                      className="btn btn-primary btn-sm"
                    >
                      {backfillPg.isPending ? "Syncing…" : "Sync Storage → Postgres"}
                    </button>
                    <button
                      type="button"
                      disabled={verifyPg.isPending}
                      onClick={() => verifyPg.mutate()}
                      className="btn btn-ghost btn-sm"
                    >
                      {verifyPg.isPending ? "Verifying…" : "Verify migration"}
                    </button>
                  </>
                )}
              </div>
            </div>

            {typeof dbStatus?.totalCount === "number" && (
              <div className="mt-4 flex flex-wrap items-center gap-2 border-y border-[#F1EFF9] py-3 text-xs">
                <span className="font-semibold text-[#16132B] tabular-nums">
                  {dbStatus.readyCount ?? 0} / {dbStatus.totalCount} tables ready
                </span>
                {dbStatus.strictMode && (
                  <AdminStatusBadge status="ok" label="PostgreSQL only — JSON fallback off" />
                )}
                {dbStatus.domains &&
                  (
                    [
                      ["Core", dbStatus.domains.core],
                      ["Enterprise", dbStatus.domains.enterprise],
                      ["Storefront", dbStatus.domains.storefront],
                      ["Meta", dbStatus.domains.meta],
                      ["Webhooks", dbStatus.domains.webhooks],
                    ] as const
                  ).map(([label, d]) => (
                    <span
                      key={label}
                      className="rounded-md border border-[#E5E2F5] bg-[#FAF9FE] px-2 py-0.5 font-mono text-[11px] text-[#35314E] tabular-nums"
                    >
                      {label}: {d.ready}/{d.total}
                    </span>
                  ))}
              </div>
            )}

            {(() => {
              const errEntries = Object.entries(dbStatus?.tableErrors ?? {});
              if (errEntries.length === 0) return null;
              const sampleError = errEntries[0]?.[1] || "";
              const isSchemaCacheStale =
                sampleError.includes("PGRST205") ||
                sampleError.toLowerCase().includes("schema cache");
              const isPermissionError =
                sampleError.includes("42501") ||
                sampleError.toLowerCase().includes("permission denied");
              return (
                <div className="mt-4 rounded-xl border border-[#F59E0B] bg-[#FEF3C7] p-4 text-xs text-[#92400E]">
                  <p className="font-bold">
                    {isSchemaCacheStale
                      ? "PostgREST schema cache needs a reload"
                      : isPermissionError
                        ? "Supabase service_role table permissions needed"
                        : `PostgreSQL probe error (${errEntries[0]?.[0]})`}
                  </p>
                  <p className="mt-1 leading-relaxed">
                    {isSchemaCacheStale
                      ? `Tables exist or were just created on ${dbStatus?.supabaseHost || "Supabase"}, but PostgREST has not reloaded its schema cache yet. Run the SQL snippet below in that project's SQL Editor and click Re-check status.`
                      : `${sampleError}${
                          dbStatus?.supabaseHost
                            ? ` (Verify you applied the Enterprise Schema SQL on ${dbStatus.supabaseHost}.)`
                            : ""
                        }`}
                  </p>
                  {(isSchemaCacheStale || isPermissionError) && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      <code className="rounded bg-[#16132B] px-2.5 py-1.5 font-mono text-[11px] text-[#D8FA78]">
                        GRANT USAGE ON SCHEMA public TO service_role; GRANT ALL ON ALL TABLES IN
                        SCHEMA public TO service_role; NOTIFY pgrst, &apos;reload schema&apos;;
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(
                            "GRANT USAGE ON SCHEMA public TO service_role;\nGRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;\nNOTIFY pgrst, 'reload schema';",
                          );
                          toast.success("Schema reload SQL copied");
                        }}
                        className="btn btn-ghost btn-sm bg-white"
                      >
                        Copy reload SQL
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(dbStatus?.tables ?? {}).map(([tbl, ready]) => {
                const tblErr = dbStatus?.tableErrors?.[tbl];
                return (
                  <div
                    key={tbl}
                    title={tblErr || undefined}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#ECE9F8] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-semibold text-[#16132B]">{tbl}</p>
                      {!ready && tblErr && (
                        <p className="truncate font-mono text-[10px] text-[#92400E]">{tblErr}</p>
                      )}
                    </div>
                    <AdminStatusBadge
                      status={ready ? "ok" : "warn"}
                      label={ready ? "Ready" : "Fallback"}
                    />
                  </div>
                );
              })}
            </div>
          </section>

          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[#16132B]">Schema drift check</h2>
                <p className="text-xs text-[#6B6880]">
                  Compares this database with the structure produced by the official migration files.
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={downloadDoc.isPending}
                  onClick={() => downloadDoc.mutate()}
                >
                  Download schema documentation
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={drift.isPending}
                  onClick={() => drift.mutate()}
                >
                  {drift.isPending ? "Checking…" : "Check for drift"}
                </button>
              </div>
            </div>
            {driftResult && !driftResult.ok && (
              <p className="text-sm text-red-700">{driftResult.error}</p>
            )}
            {driftResult && driftResult.ok && (
              <div className="space-y-2 text-sm">
                <AdminStatusBadge
                  status={driftResult.inSync ? "ok" : "warn"}
                  label={driftResult.inSync ? "In sync" : "Drift detected"}
                />
                <p className="text-xs text-[#6B6880]">
                  Schema version: live {driftResult.liveVersion ?? "none"}, expected{" "}
                  {driftResult.expectedVersion ?? "none"}
                </p>
                {(["tables", "columns", "functions", "policies"] as const).map((k) =>
                  driftResult.missing[k].length || driftResult.unexpected[k].length ? (
                    <div key={k} className="rounded-lg bg-[#F7F6FC] p-3 text-xs">
                      <p className="font-semibold capitalize">{k}</p>
                      {driftResult.missing[k].length > 0 && (
                        <p className="break-words">Missing: {driftResult.missing[k].join(", ")}</p>
                      )}
                      {driftResult.unexpected[k].length > 0 && (
                        <p className="break-words">
                          Not in migrations: {driftResult.unexpected[k].join(", ")}
                        </p>
                      )}
                    </div>
                  ) : null,
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === "tiktok" && (
        <div className="space-y-6">
          <LoadState loading={tiktokQuery.isLoading} error={tiktokQuery.error} />

          {tiktokQuery.data && !tiktokQuery.data.configured && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#991B1B]">
              <strong>TikTok Business credentials missing:</strong> Set{" "}
              <code className="font-mono">TIKTOK_BUSINESS_APP_ID</code> and{" "}
              <code className="font-mono">TIKTOK_BUSINESS_APP_SECRET</code> in Vercel environment
              variables and redeploy.
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Globe size={18} className="text-[#6039F5]" aria-hidden="true" />
                  <div>
                    <h2 className="text-base font-bold text-[#16132B]">
                      Domain ownership verification
                    </h2>
                    <p className="text-xs text-[#524E6E]">
                      Required once for all merchants so TikTok Business API can pull media from
                      Social Studio.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={tiktokQuery.isFetching}
                  onClick={() => void tiktokQuery.refetch()}
                  className="btn btn-ghost btn-sm gap-1"
                >
                  <RotateCw
                    size={12}
                    className={tiktokQuery.isFetching ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  <span>Refresh</span>
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-3">
                <label className="block flex-1 min-w-[200px] text-xs font-semibold text-[#16132B]">
                  Root domain
                  <input
                    className="field mt-1 font-mono"
                    value={ttDomain}
                    disabled={!isSuperAdmin}
                    onChange={(e) => setTtDomain(e.target.value)}
                    placeholder="selliboo.com.ng"
                  />
                </label>
                {isSuperAdmin && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={
                        tiktokProperty.isPending ||
                        !tiktokQuery.data?.configured ||
                        !ttDomain.trim()
                      }
                      onClick={() =>
                        tiktokProperty.mutate({ action: "add", domain: ttDomain.trim() })
                      }
                      className="btn btn-primary btn-sm"
                    >
                      {tiktokProperty.isPending && tiktokProperty.variables?.action === "add"
                        ? "Adding…"
                        : "Register domain"}
                    </button>
                    <button
                      type="button"
                      disabled={
                        tiktokProperty.isPending ||
                        !tiktokQuery.data?.configured ||
                        !ttDomain.trim()
                      }
                      onClick={() =>
                        tiktokProperty.mutate({ action: "verify", domain: ttDomain.trim() })
                      }
                      className="btn btn-ghost btn-sm"
                    >
                      {tiktokProperty.isPending && tiktokProperty.variables?.action === "verify"
                        ? "Verifying…"
                        : "Verify DNS TXT"}
                    </button>
                  </div>
                )}
              </div>

              {ttLastSignature && (
                <div className="rounded-lg border border-[#DDD6FE] bg-[#FAF9FE] p-3 text-xs space-y-2">
                  <p className="font-semibold text-[#16132B]">
                    Add this DNS TXT record on <span className="font-mono">{ttDomain}</span> (host:{" "}
                    <span className="font-mono">@</span>), then click{" "}
                    <strong>Verify DNS TXT</strong>:
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 overflow-x-auto rounded bg-[#16132B] px-3 py-2 font-mono text-[11px] text-[#D8FA78]">
                      {ttLastSignature}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyText("DNS TXT record", ttLastSignature)}
                      className="btn btn-ghost btn-sm gap-1 shrink-0"
                    >
                      <Copy size={13} aria-hidden="true" />
                      <span>Copy</span>
                    </button>
                  </div>
                </div>
              )}

              {!ttLastSignature && (ttLastRawDetails || tiktokQuery.data?.propertiesResult.rawDetails) && (
                <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs space-y-2">
                  <p className="font-semibold text-[#92400E]">
                    TikTok response details (sanitized — no secrets):
                  </p>
                  <pre className="max-h-56 overflow-auto rounded bg-[#16132B] p-3 font-mono text-[11px] text-[#D8FA78]">
                    {ttLastRawDetails || tiktokQuery.data?.propertiesResult.rawDetails}
                  </pre>
                </div>
              )}

              {tiktokQuery.data?.propertiesResult && !tiktokQuery.data.propertiesResult.ok && (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                  {tiktokQuery.data.propertiesResult.message}
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-[#F1EFF9]">
                <table>
                  <thead>
                    <tr>
                      <th>Domain</th>
                      <th>Status</th>
                      <th>DNS TXT record</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(tiktokQuery.data?.propertiesResult.properties ?? []).map((prop) => (
                      <tr key={`${prop.propertyType}-${prop.url}`}>
                        <td className="font-mono text-xs font-semibold text-[#16132B]">
                          {prop.url}
                        </td>
                        <td>
                          <AdminStatusBadge
                            status={
                              prop.status === 1 ? "ok" : prop.status === 2 ? "bad" : "warn"
                            }
                            label={prop.statusLabel}
                          />
                        </td>
                        <td className="text-xs">
                          {prop.signature ? (
                            <div className="flex items-center gap-2">
                              <code className="max-w-[220px] truncate font-mono text-[11px] text-[#35314E]">
                                {prop.signature}
                              </code>
                              <button
                                type="button"
                                onClick={() => void copyText("DNS TXT record", prop.signature!)}
                                className="btn btn-ghost btn-sm gap-1"
                              >
                                <Copy size={12} aria-hidden="true" />
                                <span>Copy</span>
                              </button>
                            </div>
                          ) : (
                            <span className="text-[#524E6E]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {!tiktokQuery.isLoading &&
                      (tiktokQuery.data?.propertiesResult.properties ?? []).length === 0 && (
                        <tr>
                          <td colSpan={3}>
                            <AdminEmptyState message="No domains registered on this TikTok Business app yet." />
                          </td>
                        </tr>
                      )}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-5">
              <div className="flex items-center gap-2.5">
                <Webhook size={18} className="text-[#6039F5]" aria-hidden="true" />
                <div>
                  <h2 className="text-base font-bold text-[#16132B]">
                    Inbox &amp; comment webhooks
                  </h2>
                  <p className="text-xs text-[#524E6E]">
                    Subscribes this app to <code className="font-mono">DIRECT_MESSAGE</code> and{" "}
                    <code className="font-mono">COMMENT</code> events.
                  </p>
                </div>
              </div>

              <div className="divide-y divide-[#F1EFF9] text-sm">
                <div className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-[#16132B]">TIKTOK_MESSAGING_ENABLED</span>
                  <AdminStatusBadge
                    status={tiktokQuery.data?.messagingEnabled ? "ok" : "warn"}
                    label={tiktokQuery.data?.messagingEnabled ? "Enabled" : "Off"}
                  />
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-[#16132B]">DIRECT_MESSAGE webhook</span>
                  <AdminStatusBadge
                    status={tiktokQuery.data?.webhookResult.registered ? "ok" : "warn"}
                    label={
                      tiktokQuery.data?.webhookResult.registered ? "Registered" : "Not registered"
                    }
                  />
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <span className="font-medium text-[#16132B]">COMMENT webhook</span>
                  <AdminStatusBadge
                    status={tiktokQuery.data?.commentWebhookResult?.registered ? "ok" : "warn"}
                    label={
                      tiktokQuery.data?.commentWebhookResult?.registered
                        ? "Registered"
                        : "Not registered"
                    }
                  />
                </div>
              </div>

              {tiktokQuery.data?.requestedScopes &&
                tiktokQuery.data.requestedScopes.length > 0 && (
                  <div className="rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold text-[#16132B]">
                        Requested OAuth scopes ({tiktokQuery.data.requestedScopes.length})
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            "TikTok scopes",
                            tiktokQuery.data!.requestedScopes!.join(","),
                          )
                        }
                        className="inline-flex items-center gap-1 font-semibold text-[#6039F5] hover:underline"
                      >
                        <Copy size={12} aria-hidden="true" />
                        Copy
                      </button>
                    </div>
                    <p className="break-words font-mono text-[11px] leading-relaxed text-[#524E6E]">
                      {tiktokQuery.data.requestedScopes.join(", ")}
                    </p>
                    <p className="text-[11px] text-[#524E6E]">
                      Every scope above must be approved on your TikTok for Business app, or TikTok
                      will block login with a <code className="font-mono">scope</code> error.
                    </p>
                  </div>
                )}

              {(tiktokQuery.data?.webhookResult.callbackUrl ||
                tiktokQuery.data?.commentWebhookResult?.callbackUrl) && (
                <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-3 text-xs space-y-1.5">
                  {tiktokQuery.data?.webhookResult.callbackUrl && (
                    <div>
                      <p className="text-[#524E6E]">Active DM callback URL</p>
                      <p className="mt-0.5 break-all font-mono font-semibold text-[#16132B]">
                        {tiktokQuery.data.webhookResult.callbackUrl}
                      </p>
                    </div>
                  )}
                  {tiktokQuery.data?.commentWebhookResult?.callbackUrl && (
                    <div>
                      <p className="text-[#524E6E]">Active Comment callback URL</p>
                      <p className="mt-0.5 break-all font-mono font-semibold text-[#16132B]">
                        {tiktokQuery.data.commentWebhookResult.callbackUrl}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {tiktokQuery.data?.webhookResult && !tiktokQuery.data.webhookResult.ok && (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                  <strong>DM webhook:</strong> {tiktokQuery.data.webhookResult.message}
                </div>
              )}
              {tiktokQuery.data?.commentWebhookResult &&
                !tiktokQuery.data.commentWebhookResult.ok && (
                  <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                    <strong>Comment webhook:</strong>{" "}
                    {tiktokQuery.data.commentWebhookResult.message}
                  </div>
                )}

              {!tiktokQuery.data?.webhookResult.registered &&
                tiktokQuery.data?.webhookResult.rawDetails && (
                  <div className="rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] p-3 text-xs">
                    <p className="font-semibold text-[#16132B]">
                      TikTok DM webhook response (sanitized):
                    </p>
                    <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-[#524E6E]">
                      {tiktokQuery.data.webhookResult.rawDetails}
                    </pre>
                  </div>
                )}

              <label className="block text-xs font-semibold text-[#16132B]">
                Callback URL
                <input
                  className="field mt-1 font-mono"
                  value={ttWebhookUrl}
                  disabled={!isSuperAdmin}
                  onChange={(e) => setTtWebhookUrl(e.target.value)}
                  placeholder="https://www.selliboo.com.ng/api/webhooks/tiktok"
                />
              </label>

              {isSuperAdmin && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={tiktokWebhook.isPending || !tiktokQuery.data?.configured}
                    onClick={() => {
                      const trimmed = ttWebhookUrl.trim();
                      tiktokWebhook.mutate({
                        ...(trimmed ? { callbackUrl: trimmed } : {}),
                        eventType: "DIRECT_MESSAGE",
                      });
                    }}
                    className="btn btn-primary w-full"
                  >
                    {tiktokWebhook.isPending &&
                    tiktokWebhook.variables?.eventType === "DIRECT_MESSAGE"
                      ? "Registering…"
                      : "Register DM webhook"}
                  </button>
                  <button
                    type="button"
                    disabled={tiktokWebhook.isPending || !tiktokQuery.data?.configured}
                    onClick={() => {
                      const trimmed = ttWebhookUrl.trim();
                      tiktokWebhook.mutate({
                        ...(trimmed ? { callbackUrl: trimmed } : {}),
                        eventType: "COMMENT",
                      });
                    }}
                    className="btn btn-secondary w-full"
                  >
                    {tiktokWebhook.isPending && tiktokWebhook.variables?.eventType === "COMMENT"
                      ? "Registering…"
                      : "Register Comment webhook"}
                  </button>
                </div>
              )}

              <div className="rounded-lg border border-[#F1EFF9] bg-[#FAF9FE] p-3 text-xs text-[#524E6E] space-y-1">
                <p className="font-semibold text-[#16132B]">If Inbox is still empty:</p>
                <p>
                  1. Check the <strong>Webhooks</strong> tab filtered to <strong>TikTok</strong> to
                  see whether events are arriving or failing signature / account matching.
                </p>
                <p>
                  2. Ensure <code className="font-mono">TIKTOK_MESSAGING_ENABLED=true</code> is set
                  in Vercel and reconnect TikTok in <strong>Settings → Channels</strong> (Account
                  Holder mode) so the token includes <code className="font-mono">message.list.*</code>.
                </p>
                <p>
                  3. Confirm the callback URL uses your canonical non-redirecting host (no 307/308
                  redirect between apex and <code className="font-mono">www</code>).
                </p>
              </div>
            </section>
          </div>
        </div>
      )}

      {selectedWebhook && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => setSelectedWebhook(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Webhook payload inspector"
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full max-w-lg overflow-y-auto bg-white p-6 space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-bold text-[#16132B]">
                  {selectedWebhook.provider.toUpperCase()} · {selectedWebhook.eventType}
                </h2>
                <p className="text-xs text-[#524E6E] tabular-nums">
                  {formatDateTime(selectedWebhook.createdAt)} · HTTP {selectedWebhook.httpStatus}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedWebhook(null)}
                className="btn btn-ghost btn-sm"
              >
                Close
              </button>
            </div>

            {selectedWebhook.errorMessage && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
                {selectedWebhook.errorMessage}
              </div>
            )}

            <pre className="overflow-auto rounded-xl bg-[#16132B] p-4 font-mono text-xs text-[#D8FA78]">
              {selectedWebhook.rawPayload || selectedWebhook.payloadSummary}
            </pre>

            {isSuperAdmin && (
              <button
                type="button"
                disabled={replayWh.isPending}
                onClick={() => replayWh.mutate(selectedWebhook.id)}
                className="btn btn-primary w-full gap-1.5"
              >
                <RotateCw size={14} aria-hidden="true" />
                <span>Replay this webhook</span>
              </button>
            )}
          </div>
        </div>
      )}

      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => {
          setMfaChallenge(null);
          pendingSwitchesRef.current = null;
          pendingMfaRetryRef.current = null;
        }}
        onVerified={() => {
          const next = pendingSwitchesRef.current;
          const retry = pendingMfaRetryRef.current;
          pendingSwitchesRef.current = null;
          pendingMfaRetryRef.current = null;
          setMfaChallenge(null);
          if (next) saveSwitches.mutate(next);
          else if (retry) retry();
        }}
      />
    </AdminShell>
  );
}
