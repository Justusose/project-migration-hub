import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AdminEmptyState,
  AdminShell,
  AdminStatusBadge,
  ConfirmActionModal,
  LoadState,
} from "@/components/admin-shell";
import {
  adminGrantTeamRole,
  adminRevokeTeamRole,
  formatDate,
  useAdminSession,
  useAdminTeam,
  type AdminRole,
  type AdminTeamRoleRow,
} from "@/lib/admin";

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

function Team() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";
  const rolesQuery = useAdminTeam();

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AdminRole>("moderator");
  const [revokeTarget, setRevokeTarget] = useState<AdminTeamRoleRow | null>(null);

  const add = useMutation({
    mutationFn: () => adminGrantTeamRole(email.trim(), role),
    onSuccess: () => {
      toast.success("Platform role granted");
      setEmail("");
      void qc.invalidateQueries({ queryKey: ["admin", "team"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not grant role"),
  });

  const remove = useMutation({
    mutationFn: (id: string) => adminRevokeTeamRole(id),
    onSuccess: () => {
      toast.success("Access revoked");
      setRevokeTarget(null);
      void qc.invalidateQueries({ queryKey: ["admin", "team"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not remove role"),
  });

  return (
    <AdminShell
      title="Admin team"
      intro="Platform staff roles. Moderators can view pages and moderate orders, products, and channels; only Super Admins manage billing, suspensions, and team roles."
    >
      {!isSuperAdmin && (
        <div className="mb-4 rounded-xl border border-[#E5E2F5] bg-white px-4 py-3 text-xs text-[#524E6E]">
          Signed in as <strong className="text-[#16132B]">Moderator</strong> · View-only mode.
          Granting or revoking staff roles requires Super Admin permission.
        </div>
      )}

      {isSuperAdmin && (
        <form
          className="mb-6 flex flex-wrap items-end gap-3 rounded-xl border border-[#E5E2F5] bg-white p-5"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <label className="text-sm font-semibold">
            Email of an existing account
            <input
              type="email"
              required
              className="field mt-1 w-72"
              placeholder="staff@selliboo.com.ng"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label className="text-sm font-semibold">
            Role
            <select
              className="field mt-1 w-44"
              value={role}
              onChange={(e) => setRole(e.target.value as AdminRole)}
            >
              <option value="moderator">Moderator</option>
              <option value="admin">Super Admin</option>
            </select>
          </label>
          <button type="submit" className="btn btn-primary" disabled={add.isPending}>
            {add.isPending ? "Adding…" : "Give access"}
          </button>
        </form>
      )}

      <LoadState loading={rolesQuery.isLoading} error={rolesQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Since</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(rolesQuery.data ?? []).map((r) => (
              <tr key={r.id}>
                <td>
                  <span className="font-medium text-[#16132B]">{r.email || r.user_id}</span>
                  {r.user_id === session?.userId && (
                    <span className="ml-2">
                      <AdminStatusBadge status="neutral" label="You" />
                    </span>
                  )}
                </td>
                <td>
                  <AdminStatusBadge
                    status={r.role === "admin" ? "ok" : "neutral"}
                    label={r.role === "admin" ? "Super Admin" : "Moderator"}
                  />
                </td>
                <td className="text-xs text-[#524E6E] tabular-nums">{formatDate(r.created_at)}</td>
                <td className="text-right">
                  {isSuperAdmin && r.user_id !== session?.userId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm text-[#991B1B]"
                      onClick={() => setRevokeTarget(r)}
                    >
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!rolesQuery.isLoading && (rolesQuery.data ?? []).length === 0 && (
              <tr>
                <td colSpan={4}>
                  <AdminEmptyState message="No staff role records found in user_roles." />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <ConfirmActionModal
        open={revokeTarget !== null}
        destructive
        pending={remove.isPending}
        title={
          revokeTarget
            ? `Remove ${revokeTarget.role === "admin" ? "Super Admin" : "Moderator"} access for ${
                revokeTarget.email || revokeTarget.user_id
              }?`
            : "Remove role"
        }
        description="They will immediately lose access to /admin/* and server Admin APIs."
        confirmLabel="Remove access"
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (revokeTarget) remove.mutate(revokeTarget.id);
        }}
      />
    </AdminShell>
  );
}
