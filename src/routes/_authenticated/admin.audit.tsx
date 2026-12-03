import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AdminShell, LoadState } from "@/components/admin-shell";
import { supabase } from "@/integrations/supabase/client";
import { useAdminUsers } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/audit")({
  head: () => ({
    meta: [
      { title: "Activity log · selliboo admin" },
      { name: "description", content: "Every change made by platform admins." },
      { property: "og:title", content: "Activity log · selliboo admin" },
      { property: "og:description", content: "Every change made by platform admins." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Audit,
});

function Audit() {
  const users = useAdminUsers();
  const log = useQuery({
    queryKey: ["admin", "audit"],
    queryFn: async () => {
      const { data, error } = await supabase.from("admin_audit_log").select("*").order("created_at", { ascending: false }).limit(300);
      if (error) throw error;
      return data ?? [];
    },
  });
  const emails = new Map((users.data ?? []).map((u) => [u.id, u.email]));
  return (
    <AdminShell title="Activity log" intro="The latest 300 admin actions, newest first.">
      <LoadState loading={log.isLoading} error={log.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>When</th><th>Admin</th><th>Action</th><th>On</th><th>Details</th></tr></thead>
          <tbody>
            {(log.data ?? []).map((e) => (
              <tr key={e.id}>
                <td className="muted text-xs whitespace-nowrap">{new Date(e.created_at).toLocaleString("en-GB")}</td>
                <td className="text-sm">{emails.get(e.admin_id) ?? "—"}</td>
                <td><span className="tag">{e.action.replace(/_/g, " ")}</span></td>
                <td className="text-xs">{e.target_type}</td>
                <td className="muted max-w-[320px] truncate text-xs">{e.details}</td>
              </tr>
            ))}
            {!log.isLoading && (log.data ?? []).length === 0 && <tr><td colSpan={5} className="muted">No admin actions yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
