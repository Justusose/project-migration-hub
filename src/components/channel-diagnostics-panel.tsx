import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Loader2,
  RefreshCw,
  XCircle,
} from "lucide-react";
import type {
  DiagnosticChannelKey,
  DiagnosticLevel,
  UnifiedChannelDiagnosticRow,
  UnifiedFourChannelDiagnosticsReport,
} from "@/lib/channel-diagnostics";

interface ChannelDiagnosticsPanelProps {
  report: UnifiedFourChannelDiagnosticsReport | null | undefined;
  isLoading: boolean;
  isRefreshing: boolean;
  error?: string | null | undefined;
  onRunFullCheck: () => void;
  onAction: (row: UnifiedChannelDiagnosticRow) => void;
}

function StatusText({ level, text }: { level: DiagnosticLevel; text?: string }) {
  if (level === "healthy") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#027A48] whitespace-nowrap">
        <CheckCircle2 size={13} aria-hidden="true" />
        <span>{text ?? "Healthy"}</span>
      </span>
    );
  }
  if (level === "warning") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#8A5300] whitespace-nowrap">
        <AlertTriangle size={13} aria-hidden="true" />
        <span>{text ?? "Action needed"}</span>
      </span>
    );
  }
  if (level === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B42318] whitespace-nowrap">
        <XCircle size={13} aria-hidden="true" />
        <span>{text ?? "Error"}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#524E6E] whitespace-nowrap">
      <CircleSlash size={13} aria-hidden="true" />
      <span>{text ?? "Not connected"}</span>
    </span>
  );
}

function formatCheckedTime(iso?: string): string {
  if (!iso) return "Not checked";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Not checked";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function channelOrderIndex(ch: DiagnosticChannelKey): number {
  if (ch === "facebook") return 0;
  if (ch === "instagram") return 1;
  if (ch === "whatsapp") return 2;
  return 3;
}

export function ChannelDiagnosticsPanel({
  report,
  isLoading,
  isRefreshing,
  error,
  onRunFullCheck,
  onAction,
}: ChannelDiagnosticsPanelProps) {
  const [filter, setFilter] = useState<"all" | "attention">("all");

  const sortedRows = useMemo(() => {
    const list = [...(report?.channels ?? [])];
    list.sort((a, b) => channelOrderIndex(a.channel) - channelOrderIndex(b.channel));
    return list;
  }, [report?.channels]);

  const attentionCount = useMemo(
    () => sortedRows.filter((r) => r.overallStatus === "error" || r.overallStatus === "warning").length,
    [sortedRows],
  );

  const visibleRows = useMemo(() => {
    if (filter === "attention") {
      return sortedRows.filter((r) => r.overallStatus === "error" || r.overallStatus === "warning");
    }
    return sortedRows;
  }, [filter, sortedRows]);

  return (
    <section
      aria-label="Unified 4-channel diagnostics"
      className="rounded-xl border border-[#E5E2F5] bg-white"
    >
      <div className="flex flex-col gap-3 border-b border-[#E5E2F5] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-[#16132B]">Channel diagnostics</h3>
          <p className="mt-0.5 text-xs text-[#524E6E]">
            Live readiness across Facebook, Instagram, WhatsApp, and TikTok
            {report?.checkedAt ? (
              <>
                {" "}
                <span aria-hidden="true">·</span>{" "}
                <span className="font-mono tabular-nums">
                  Updated {formatCheckedTime(report.checkedAt)}
                </span>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Filter channel diagnostics"
            className="inline-flex items-center gap-1 rounded-lg bg-[#F7F6FC] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filter === "all"}
              onClick={() => setFilter("all")}
              className={`min-h-[30px] rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                filter === "all"
                  ? "bg-white text-[#16132B] shadow-sm"
                  : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              All ({sortedRows.length || 4})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === "attention"}
              onClick={() => setFilter("attention")}
              className={`min-h-[30px] rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                filter === "attention"
                  ? "bg-white text-[#16132B] shadow-sm"
                  : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              Needs attention ({attentionCount})
            </button>
          </div>

          <button
            type="button"
            onClick={onRunFullCheck}
            disabled={isRefreshing}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#4C26DC] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#3B1AB5] disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            {isRefreshing ? (
              <Loader2 size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={13} aria-hidden="true" />
            )}
            <span>{isRefreshing ? "Checking…" : "Run full check"}</span>
          </button>
        </div>
      </div>

      {report?.encryptionWarning && (
        <div
          role="alert"
          className="border-b border-[#FEDF89] bg-[#FFFAEB] px-5 py-2.5 text-xs text-[#8A5300]"
        >
          <span className="font-semibold">Encryption key notice</span>
          <span aria-hidden="true"> · </span>
          <span>{report.encryptionWarning}</span>
        </div>
      )}

      {report && !report.storageReady && (
        <div
          role="alert"
          className="border-b border-[#FECDCA] bg-[#FEF3F2] px-5 py-2.5 text-xs text-[#B42318]"
        >
          <span className="font-semibold">Server database unavailable</span>
          <span aria-hidden="true"> · </span>
          <span>
            Server storage credentials are not configured on this host, so channel reads and sends
            cannot complete.
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border-b border-[#FECDCA] bg-[#FEF3F2] px-5 py-2.5 text-xs text-[#B42318]"
        >
          <span>{error}</span>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[780px] text-left text-xs">
          <thead>
            <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-[11px] font-semibold text-[#524E6E]">
              <th className="px-5 py-2.5">Channel</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5">Token</th>
              <th className="px-3 py-2.5">Webhooks (24h)</th>
              <th className="px-3 py-2.5">Outbound</th>
              <th className="px-5 py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F2EEFE]">
            {isLoading && !report ? (
              [0, 1, 2, 3].map((idx) => (
                <tr key={idx}>
                  <td className="px-5 py-3.5">
                    <div className="h-3.5 w-28 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="h-3.5 w-20 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="h-3.5 w-28 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="h-3.5 w-28 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                  <td className="px-3 py-3.5">
                    <div className="h-3.5 w-24 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="ml-auto h-7 w-20 animate-pulse rounded bg-[#F2EEFE]" />
                  </td>
                </tr>
              ))
            ) : visibleRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-5 py-6 text-center text-xs text-[#524E6E]">
                  All connected channels look healthy right now.
                </td>
              </tr>
            ) : (
              visibleRows.map((row) => (
                <tr key={row.channel} className="align-top transition-colors hover:bg-[#FAF9FE]">
                  <td className="px-5 py-3.5">
                    <p className="font-semibold text-[#16132B]">{row.label}</p>
                    <p className="mt-0.5 text-[11px] text-[#524E6E]">{row.configuration.detail}</p>
                  </td>
                  <td className="px-3 py-3.5">
                    <StatusText level={row.overallStatus} />
                    <p className="mt-0.5 max-w-[190px] text-[11px] text-[#524E6E] break-words">
                      {row.liveApi.detail}
                    </p>
                  </td>
                  <td className="px-3 py-3.5">
                    <StatusText
                      level={row.token.status}
                      text={
                        row.token.decryptFailed
                          ? "Unreadable"
                          : row.token.status === "healthy"
                            ? "Valid"
                            : row.token.status === "disconnected"
                              ? "None"
                              : row.token.status === "error"
                                ? "Invalid"
                                : "Review"
                      }
                    />
                    <p className="mt-0.5 max-w-[180px] text-[11px] text-[#524E6E] break-words">
                      {row.token.detail}
                    </p>
                  </td>
                  <td className="px-3 py-3.5">
                    <StatusText
                      level={row.webhooks.status}
                      text={
                        row.webhooks.stats24h.okCount > 0
                          ? `${row.webhooks.stats24h.okCount} ok`
                          : row.webhooks.stats24h.failedCount > 0
                            ? `${row.webhooks.stats24h.failedCount} failed`
                            : row.webhooks.status === "disconnected"
                              ? "Off"
                              : "Quiet"
                      }
                    />
                    <p className="mt-0.5 max-w-[190px] font-mono text-[11px] text-[#524E6E] tabular-nums break-words">
                      {row.webhooks.detail}
                    </p>
                  </td>
                  <td className="px-3 py-3.5">
                    <StatusText
                      level={row.outbound.status}
                      text={
                        row.outbound.status === "healthy"
                          ? "Ready"
                          : row.outbound.status === "error"
                            ? "Blocked"
                            : row.outbound.status === "disconnected"
                              ? "Off"
                              : "Limited"
                      }
                    />
                    <p className="mt-0.5 max-w-[160px] text-[11px] text-[#524E6E] break-words">
                      {row.outbound.detail}
                    </p>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    {row.actionLabel && row.recommendedAction !== "none" ? (
                      <button
                        type="button"
                        onClick={() => onAction(row)}
                        className="inline-flex min-h-[32px] items-center rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] transition-colors hover:bg-[#F7F6FC] whitespace-nowrap shrink-0"
                      >
                        {row.actionLabel}
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#524E6E]">No action needed</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
