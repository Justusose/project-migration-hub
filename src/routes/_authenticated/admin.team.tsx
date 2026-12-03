import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminShell, LoadState } from "@/components/admin-shell";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, logAdminAction, useAdminUsers } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/team")({
  head: () => ({
    meta: [
      { title: "Admin team · selliboo admin" },
      { name: "description", content: "Give or remove Super Admin and moderator access." },
      { property: "og:title", content: "Admin team · selliboo admin" },
      { property: "og:description", content: "Give or remove Super Admin and moderator access." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Team,
});

type Role = "admin" | "moderator";

function Team() {
  const qc = useQueryClient();
  const users = useAdminUsers();
  const me = useQuery({ queryKey: ["me"], queryFn: async () => (await supabase.auth.getUser()).data.user?.id ?? null });
  const roles = useQuery({
    queryKey: ["admin", "roles"],
    queryFn: async () => {
      const { data, error } = await supabase.from("user_roles").select("*").in("role", ["admin", "moderator"]).order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("admin");
  const emails = new Map((users.data ?? []).map((u) => [u.id, u.email]));

  const add = useMutation({
    mutationFn: async () => {
      const target = (users.data ?? []).find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
      if (!target) throw new Error("No selliboo account uses that email. They need to sign up first.");
      const { error } = await supabase.from("user_roles").insert({ user_id: target.id, role });
      if (error) throw new Error(error.code === "23505" ? "They already have this role." : error.message);
      await logAdminAction("grant_role", "user", target.id, role);
    },
    onSuccess: () => { toast.success("Access granted"); setEmail(""); void qc.invalidateQueries({ queryKey: ["admin", "roles"] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not add"),
  });
  const remove = useMutation({
    mutationFn: async ({ id, userId, r }: { id: string; userId: string; r: string }) => {
      const { error } = await supabase.from("user_roles").delete().eq("id", id);
      if (error) throw error;
      await logAdminAction("revoke_role", "user", userId, r);
    },
    onSuccess: () => { toast.success("Access removed"); void qc.invalidateQueries({ queryKey: ["admin", "roles"] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not remove"),
  });

  return (
    <AdminShell title="Admin team" intro="People who can manage the whole platform. Only give this to staff you trust.">
      <form className="card mb-6 flex flex-wrap items-end gap-3 p-5" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <label className="text-sm font-semibold">
          Email of an existing account
          <input type="email" required className="field mt-1 w-72" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="text-sm font-semibold">
          Role
          <select className="field mt-1 w-40" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="admin">Super Admin</option>
            <option value="moderator">Moderator</option>
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={add.isPending}>Give access</button>
      </form>
      <LoadState loading={roles.isLoading} error={roles.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Email</th><th>Role</th><th>Since</th><th /></tr></thead>
          <tbody>
            {(roles.data ?? []).map((r) => (
              <tr key={r.id}>
                <td>{emails.get(r.user_id) ?? r.user_id}{r.user_id === me.data && <span className="tag ml-2">You</span>}</td>
                <td>{r.role === "admin" ? "Super Admin" : "Moderator"}</td>
                <td className="muted text-xs">{formatDate(r.created_at)}</td>
                <td>
                  {r.user_id !== me.data && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (window.confirm("Remove this access?")) remove.mutate({ id: r.id, userId: r.user_id, r: r.role }); }}>Remove</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
