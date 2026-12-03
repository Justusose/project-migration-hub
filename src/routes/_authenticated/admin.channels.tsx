import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AdminShell, LoadState, StatCard } from "@/components/admin-shell";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, useAdminProfiles } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/channels")({
  head: () => ({
    meta: [
      { title: "Social channels · selliboo admin" },
      { name: "description", content: "Health of every merchant's connected social accounts." },
      { property: "og:title", content: "Social channels · selliboo admin" },
      { property: "og:description", content: "Health of every merchant's connected social accounts." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Channels,
});

const PLATFORMS = ["whatsapp", "instagram", "facebook", "tiktok"] as const;

function Channels() {
  const profiles = useAdminProfiles();
  const channels = useQuery({
    queryKey: ["admin", "channels"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("social_connections")
        .select("id, user_id, platform, account_id, account_name, status, token_expires_at, created_at, updated_at")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });
  const [platform, setPlatform] = useState("all");
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.business_name || p.full_name || "Unnamed"]));
  const all = channels.data ?? [];
  const soon = Date.now() + 7 * 864e5;
  const expiring = (iso: string | null) => !!iso && new Date(iso).getTime() < soon;
  const list = all.filter((c) => platform === "all" || c.platform === platform);

  return (
    <AdminShell title="Social channels" intro="WhatsApp, Instagram, Facebook and TikTok connections across all merchants. Access keys are never shown here.">
      <div className="row mb-6">
        {PLATFORMS.map((p) => (
          <StatCard key={p} label={p[0]!.toUpperCase() + p.slice(1)} value={all.filter((c) => c.platform === p && c.status === "connected").length} hint="connected" />
        ))}
        <StatCard label="Need reconnecting soon" value={all.filter((c) => expiring(c.token_expires_at)).length} hint="Expiring within 7 days" />
      </div>
      <select className="field mb-4 w-48" aria-label="Filter by platform" value={platform} onChange={(e) => setPlatform(e.target.value)}>
        <option value="all">All platforms</option>
        {PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      <LoadState loading={channels.isLoading} error={channels.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Merchant</th><th>Platform</th><th>Account</th><th>Status</th><th>Access expires</th><th>Last update</th></tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id}>
                <td>{names.get(c.user_id) ?? "—"}</td>
                <td className="capitalize">{c.platform}</td>
                <td>{c.account_name || "—"}<div className="muted text-xs">{c.account_id}</div></td>
                <td><span className={c.status === "connected" ? "tag tag-ok" : "tag tag-bad"}>{c.status}</span></td>
                <td>{c.token_expires_at ? <span className={expiring(c.token_expires_at) ? "tag tag-warn" : ""}>{formatDate(c.token_expires_at)}</span> : "No expiry"}</td>
                <td className="muted text-xs">{formatDate(c.updated_at)}</td>
              </tr>
            ))}
            {!channels.isLoading && list.length === 0 && <tr><td colSpan={6} className="muted">No social accounts connected yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
