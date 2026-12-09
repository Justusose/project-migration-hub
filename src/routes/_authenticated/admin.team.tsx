import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminEmptyState, AdminShell, AdminStatusBadge, LoadState } from "@/components/admin-shell";
import {
  adminChangeStaff,
  adminInviteStaff,
  adminRevokeStaffInvite,
  formatDate,
  useAdminSession,
  useAdminTeam,
  type AdminStaffMember,
} from "@/lib/admin";
import {
  hasPermission,
  ROLE_PERMISSIONS,
  STAFF_ROLE_LABELS,
  STAFF_ROLES,
  type StaffRole,
} from "@/lib/admin-permissions";

export const Route = createFileRoute("/_authenticated/admin/team")({
  head: () => ({
    meta: [
      { title: "Staff access · selliboo admin" },
      { name: "description", content: "Invite, suspend and revoke platform staff." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Team,
});

type StaffAction = "suspend" | "reactivate" | "revoke" | "change_role";
const ACTION_LABELS: Record<StaffAction, string> = {
  suspend: "Suspend",
  reactivate: "Reactivate",
  revoke: "Revoke",
  change_role: "Change role",
};

const PERMISSION_LABELS: Record<string, string> = {
  "platform.read": "View admin pages",
  "merchants.moderate": "Moderate merchants, orders, products",
  "merchants.impersonate": "Open time-limited support sessions",
  "finance.read": "View payments and ledger",
  "finance.manage": "Refunds, credits, plans and pricing",
  "platform.manage": "System, webhooks, broadcasts, exports",
  "staff.manage": "Invite, suspend and revoke staff",
};

function Team() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const canManage = hasPermission(session?.staffRole, "staff.manage");
  const team = useAdminTeam();

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("support");
  const [reason, setReason] = useState("");
  const [inviteUrl, setInviteUrl] = useState("");
  const [pending, setPending] = useState<{ member: AdminStaffMember; action: StaffAction } | null>(null);
  const [changeReason, setChangeReason] = useState("");
  const [newRole, setNewRole] = useState<StaffRole>("support");

  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "team"] });

  const invite = useMutation({
    mutationFn: () => adminInviteStaff({ email: email.trim(), role, reason: reason.trim() }),
    onSuccess: (res) => {
      setInviteUrl(res.inviteUrl);
      setEmail("");
      setReason("");
      toast.success("Invitation created");
      refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not create invitation"),
  });

  const cancelInvite = useMutation({
    mutationFn: (id: string) => adminRevokeStaffInvite(id),
    onSuccess: () => {
      toast.success("Invitation cancelled");
      refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not cancel invitation"),
  });

  const change = useMutation({
    mutationFn: () => {
      if (!pending) throw new Error("Nothing selected");
      return adminChangeStaff(pending.member.userId, {
        action: pending.action,
        reason: changeReason.trim(),
        ...(pending.action === "change_role" ? { role: newRole } : {}),
      });
    },
    onSuccess: () => {
      toast.success("Staff access updated — takes effect on their next request");
      setPending(null);
      setChangeReason("");
      refresh();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update access"),
  });

  const staff = team.data?.staff ?? [];
  const invites = team.data?.invites ?? [];

  return (
    <AdminShell
      title="Staff access"
      intro="Staff access comes only from this list. Every staff member must use two-step verification, and suspending or revoking someone takes effect on their very next request."
    >
      {!canManage && (
        <div className="mb-4 rounded-xl border border-[#E5E2F5] bg-white px-4 py-3 text-xs text-[#524E6E]">
          View only. Only Super Admins can invite, suspend or revoke staff.
        </div>
      )}

      {canManage && (
        <form
          className="mb-4 grid gap-3 rounded-xl border border-[#E5E2F5] bg-white p-5 md:grid-cols-[1fr_auto_1fr_auto] md:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            invite.mutate();
          }}
        >
          <label className="text-sm font-semibold">
            Email
            <input type="email" required className="field mt-1 w-full" placeholder="staff@selliboo.com.ng" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="text-sm font-semibold">
            Role
            <select className="field mt-1 w-44" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
              {STAFF_ROLES.map((r) => (
                <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-semibold">
            Reason
            <input required minLength={5} className="field mt-1 w-full" placeholder="Why they need access" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary" disabled={invite.isPending}>
            {invite.isPending ? "Inviting…" : "Create invitation"}
          </button>
        </form>
      )}

      {inviteUrl && (
        <div className="mb-6 rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] p-4 text-sm">
          <p className="font-semibold text-[#166534]">Send this one-time link to the invited person (valid 72 hours):</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1 text-xs">{inviteUrl}</code>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { void navigator.clipboard.writeText(inviteUrl); toast.success("Link copied"); }}>
              Copy
            </button>
          </div>
          <p className="mt-2 text-xs text-[#524E6E]">They must sign in with that exact email and set up two-step verification to accept.</p>
        </div>
      )}

      <LoadState loading={team.isLoading} error={team.error} />

      <div className="mb-6 overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr><th>Staff member</th><th>Role</th><th>Status</th><th>Since</th><th /></tr>
          </thead>
          <tbody>
            {staff.map((m) => {
              const self = m.userId === session?.userId;
              const actions: StaffAction[] =
                m.status === "active" ? ["change_role", "suspend", "revoke"] : m.status === "suspended" ? ["reactivate", "revoke"] : [];
              return (
                <tr key={m.userId}>
                  <td>
                    <span className="font-medium text-[#16132B]">{m.email || m.userId}</span>
                    {self && <span className="ml-2"><AdminStatusBadge status="neutral" label="You" /></span>}
                    {m.emergencyExpiresAt && (
                      <span className="ml-2"><AdminStatusBadge status="warn" label={`Emergency until ${formatDate(m.emergencyExpiresAt)}`} /></span>
                    )}
                    {m.reason && <div className="text-xs text-[#524E6E]">{m.reason}</div>}
                  </td>
                  <td><AdminStatusBadge status={m.role === "super_admin" ? "ok" : "neutral"} label={STAFF_ROLE_LABELS[m.role]} /></td>
                  <td>
                    <AdminStatusBadge
                      status={m.status === "active" ? "ok" : m.status === "suspended" ? "warn" : "bad"}
                      label={m.status === "active" ? "Active" : m.status === "suspended" ? "Suspended" : "Revoked"}
                    />
                  </td>
                  <td className="text-xs tabular-nums text-[#524E6E]">{formatDate(m.createdAt)}</td>
                  <td className="text-right whitespace-nowrap">
                    {canManage && !self && actions.map((a) => (
                      <button
                        key={a}
                        type="button"
                        className={`btn btn-ghost btn-sm ${a === "revoke" || a === "suspend" ? "text-[#991B1B]" : ""}`}
                        onClick={() => { setPending({ member: m, action: a }); setNewRole(m.role); setChangeReason(""); }}
                      >
                        {ACTION_LABELS[a]}
                      </button>
                    ))}
                  </td>
                </tr>
              );
            })}
            {!team.isLoading && staff.length === 0 && (
              <tr><td colSpan={5}><AdminEmptyState message="No staff accounts yet." /></td></tr>
            )}
          </tbody>
        </table>
      </div>

      {invites.length > 0 && (
        <div className="mb-6 overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
          <table>
            <thead><tr><th>Pending invitation</th><th>Role</th><th>Expires</th><th /></tr></thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <td><span className="font-medium text-[#16132B]">{i.email}</span><div className="text-xs text-[#524E6E]">{i.reason}</div></td>
                  <td>{STAFF_ROLE_LABELS[i.role]}</td>
                  <td className="text-xs tabular-nums text-[#524E6E]">{formatDate(i.expiresAt)}</td>
                  <td className="text-right">
                    {canManage && (
                      <button type="button" className="btn btn-ghost btn-sm text-[#991B1B]" disabled={cancelInvite.isPending} onClick={() => cancelInvite.mutate(i.id)}>
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5">
        <h2 className="mb-3 text-sm font-semibold text-[#16132B]">What each role can do</h2>
        <div className="grid gap-4 md:grid-cols-4">
          {STAFF_ROLES.map((r) => (
            <div key={r}>
              <p className="text-sm font-semibold text-[#16132B]">{STAFF_ROLE_LABELS[r]}</p>
              <ul className="mt-1 space-y-0.5 text-xs text-[#524E6E]">
                {ROLE_PERMISSIONS[r].map((p) => <li key={p}>• {PERMISSION_LABELS[p]}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {pending && (
        <div role="dialog" aria-modal="true" aria-label={`${ACTION_LABELS[pending.action]} staff access`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form
            className="w-full max-w-md space-y-4 rounded-xl bg-white p-6"
            onSubmit={(e) => { e.preventDefault(); change.mutate(); }}
          >
            <h2 className="font-display text-lg font-bold text-[#16132B]">
              {ACTION_LABELS[pending.action]} · {pending.member.email || pending.member.userId}
            </h2>
            <p className="text-sm text-[#524E6E]">
              {pending.action === "revoke"
                ? "Revocation is permanent. They lose access on their next request and need a new invitation to return."
                : pending.action === "suspend"
                  ? "They lose access on their next request and any support sessions they opened are ended."
                  : pending.action === "reactivate"
                    ? "Restores their previous role."
                    : "Their permissions change on their next request."}
            </p>
            {pending.action === "change_role" && (
              <label className="block text-sm font-semibold">
                New role
                <select className="field mt-1 w-full" value={newRole} onChange={(e) => setNewRole(e.target.value as StaffRole)}>
                  {STAFF_ROLES.map((r) => <option key={r} value={r}>{STAFF_ROLE_LABELS[r]}</option>)}
                </select>
              </label>
            )}
            <label className="block text-sm font-semibold">
              Reason (recorded in the audit log)
              <textarea required minLength={5} className="field mt-1 w-full" rows={3} value={changeReason} onChange={(e) => setChangeReason(e.target.value)} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setPending(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={change.isPending}>
                {change.isPending ? "Saving…" : ACTION_LABELS[pending.action]}
              </button>
            </div>
          </form>
        </div>
      )}
    </AdminShell>
  );
}
