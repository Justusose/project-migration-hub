import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, Unplug } from "lucide-react";
import { toast } from "sonner";
import {
  AdminCsvButton,
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  ConfirmActionModal,
  LoadState,
  StatCard,
} from "@/components/admin-shell";
import { AdminMeta29Panel } from "@/components/admin-meta-29-panel";
import {
  adminCheckChannelHealth,
  adminDisconnectChannel,
  formatDate,
  useAdminChannelsPage,
  type AdminChannelRow,
} from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/channels")({
  head: () => ({
    meta: [
      { title: "Social channels · selliboo admin" },
      {
        name: "description",
        content:
          "Health checks, disconnect controls, and Meta App Review readiness registry for merchant channels.",
      },
      { property: "og:title", content: "Social channels · selliboo admin" },
      {
        property: "og:description",
        content:
          "Health checks, disconnect controls, and Meta App Review readiness registry for merchant channels.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Channels,
});

const PLATFORMS = ["whatsapp", "instagram", "facebook", "tiktok"] as const;

function Channels() {
  const qc = useQueryClient();
  const [adminTab, setAdminTab] = useState<"channels" | "meta29">("channels");
  const [page, setPage] = useState(1);
  const [platform, setPlatform] = useState("all");
  const [q, setQ] = useState("");
  const [checkingKey, setCheckingKey] = useState<string | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<AdminChannelRow | null>(null);

  const channelsQuery = useAdminChannelsPage({ page, pageSize: 25, q, platform });
  const list = channelsQuery.data?.channels ?? [];
  const pagination = channelsQuery.data?.pagination;

  const checkHealth = useMutation({
    mutationFn: async (row: AdminChannelRow) => {
      setCheckingKey(`${row.userId}:${row.platform}`);
      return adminCheckChannelHealth(row.userId, row.platform);
    },
    onSuccess: (res, row) => {
      const detail = res.health?.detail || "Health check completed";
      if (res.health?.status === "error") {
        toast.error(`${row.platform}: ${detail}`);
      } else {
        toast.success(`${row.platform}: ${detail}`);
      }
      void qc.invalidateQueries({ queryKey: ["admin", "channels"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not check channel health"),
    onSettled: () => setCheckingKey(null),
  });

  const disconnect = useMutation({
    mutationFn: (row: AdminChannelRow) => adminDisconnectChannel(row.userId, row.platform),
    onSuccess: (_, row) => {
      toast.success(`Disconnected ${row.platform} for ${row.merchantName}`);
      setDisconnectTarget(null);
      void qc.invalidateQueries({ queryKey: ["admin", "channels"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not disconnect channel"),
  });

  const soon = Date.now() + 7 * 864e5;
  const expiring = (iso: string | null) => !!iso && new Date(iso).getTime() < soon;

  return (
    <AdminShell
      title="Social channels & Meta Readiness"
      intro="WhatsApp, Instagram, Facebook and TikTok connections plus live Meta App Review capability readiness. Access tokens are never exposed."
      action={<AdminCsvButton resource="channels" />}
    >
      <div className="mb-6 flex flex-wrap items-center gap-2 border-b border-[#E5E2F5] pb-3">
        <button
          type="button"
          onClick={() => setAdminTab("channels")}
          className={`min-h-[38px] rounded-xl px-4 text-xs font-bold transition-colors ${
            adminTab === "channels"
              ? "bg-[#16132B] text-white"
              : "border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
          }`}
        >
          Connected Channels
        </button>
        <button
          type="button"
          onClick={() => setAdminTab("meta29")}
          className={`min-h-[38px] rounded-xl px-4 text-xs font-bold transition-colors ${
            adminTab === "meta29"
              ? "bg-[#6039F5] text-white"
              : "border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
          }`}
        >
          Meta App Review &amp; Postgres Readiness
        </button>
      </div>

      {adminTab === "meta29" ? (
        <AdminMeta29Panel />
      ) : (
        <>
          <div className="mb-6 flex flex-wrap gap-3">
            {PLATFORMS.map((p) => (
              <StatCard
                key={p}
                label={p[0]!.toUpperCase() + p.slice(1)}
                value={list.filter((c) => c.platform === p && c.status === "connected").length}
                hint="on current page"
              />
            ))}
            <StatCard
              label="Expiring soon"
              value={list.filter((c) => expiring(c.tokenExpiresAt)).length}
              hint="Tokens expiring within 7 days"
            />
          </div>

          <div className="mb-4 flex flex-wrap gap-3">
            <input
              className="field max-w-xs"
              placeholder="Search merchant or handle"
              aria-label="Search channels"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
              }}
            />
            <select
              className="field w-48"
              aria-label="Filter by platform"
              value={platform}
              onChange={(e) => {
                setPlatform(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">All platforms</option>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p[0]!.toUpperCase() + p.slice(1)}
                </option>
              ))}
            </select>
          </div>

          <LoadState loading={channelsQuery.isLoading} error={channelsQuery.error} />

          <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
            <table>
              <thead>
                <tr>
                  <th>Merchant</th>
                  <th>Platform</th>
                  <th>Account</th>
                  <th>Connection</th>
                  <th>Last health</th>
                  <th>Token expiry</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((c) => {
                  const rowKey = `${c.userId}:${c.platform}`;
                  const isChecking = checkingKey === rowKey;
                  return (
                    <tr key={`${c.id}_${rowKey}`}>
                      <td>
                        <Link
                          to="/admin/merchants/$userId"
                          params={{ userId: c.userId }}
                          className="font-medium text-[#16132B] hover:text-[#6039F5]"
                        >
                          {c.merchantName}
                        </Link>
                      </td>
                      <td className="capitalize font-semibold text-[#16132B]">{c.platform}</td>
                      <td>
                        <p className="text-sm text-[#16132B]">{c.accountName || "—"}</p>
                        <p className="font-mono text-xs text-[#524E6E]">{c.accountId}</p>
                      </td>
                      <td>
                        <AdminStatusBadge
                          status={c.status === "connected" ? "ok" : "bad"}
                          label={`${c.status} · ${c.connectionMode}`}
                        />
                      </td>
                      <td>
                        {c.healthStatus ? (
                          <div>
                            <AdminStatusBadge
                              status={
                                c.healthStatus === "healthy"
                                  ? "ok"
                                  : c.healthStatus === "error"
                                    ? "bad"
                                    : "warn"
                              }
                              label={c.healthStatus}
                            />
                            {c.healthDetail && (
                              <p className="mt-1 max-w-[240px] truncate text-xs text-[#524E6E]">
                                {c.healthDetail}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-[#524E6E]">Not checked</span>
                        )}
                      </td>
                      <td className="text-xs text-[#524E6E] tabular-nums">
                        {c.tokenExpiresAt ? (
                          <AdminStatusBadge
                            status={expiring(c.tokenExpiresAt) ? "warn" : "neutral"}
                            label={formatDate(c.tokenExpiresAt)}
                          />
                        ) : (
                          "No expiry"
                        )}
                      </td>
                      <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                        {formatDate(c.updatedAt)}
                      </td>
                      <td className="whitespace-nowrap text-right">
                        <button
                          type="button"
                          disabled={isChecking}
                          onClick={() => checkHealth.mutate(c)}
                          className="btn btn-ghost btn-sm mr-2 gap-1.5"
                        >
                          <Activity size={14} aria-hidden="true" />
                          <span>{isChecking ? "Checking…" : "Health check"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDisconnectTarget(c)}
                          className="btn btn-ghost btn-sm gap-1.5 text-[#991B1B]"
                        >
                          <Unplug size={14} aria-hidden="true" />
                          <span>Disconnect</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {!channelsQuery.isLoading && list.length === 0 && (
                  <tr>
                    <td colSpan={8}>
                      <AdminEmptyState
                        message="No social accounts match these filters."
                        onReset={() => {
                          setPlatform("all");
                          setQ("");
                          setPage(1);
                        }}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <AdminPaginationBar pagination={pagination} onPageChange={setPage} />

          <ConfirmActionModal
            open={disconnectTarget !== null}
            destructive
            pending={disconnect.isPending}
            title={
              disconnectTarget
                ? `Disconnect ${disconnectTarget.platform} for ${disconnectTarget.merchantName}?`
                : "Disconnect channel"
            }
            description="This clears stored channel credentials and disconnects automated messaging for this merchant until they reconnect."
            confirmLabel="Disconnect channel"
            onCancel={() => setDisconnectTarget(null)}
            onConfirm={() => {
              if (disconnectTarget) disconnect.mutate(disconnectTarget);
            }}
          />
        </>
      )}
    </AdminShell>
  );
}
