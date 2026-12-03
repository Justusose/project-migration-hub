import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Megaphone, Send, XCircle } from "lucide-react";
import { toast } from "sonner";
import { AdminEmptyState, AdminShell, AdminStatusBadge, LoadState } from "@/components/admin-shell";
import {
  adminCreateBroadcast,
  adminResolveAppeal,
  adminToggleBroadcast,
  formatDateTime,
  useAdminAppeals,
  useAdminBroadcasts,
  useAdminSession,
  type AdminAppealRecord,
} from "@/lib/admin";
import type { UnifiedPlanId } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/broadcasts")({
  head: () => ({
    meta: [
      { title: "Broadcasts & appeals · selliboo admin" },
      {
        name: "description",
        content: "Publish targeted merchant announcements and resolve suspension appeals.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: BroadcastsAndAppeals,
});

function BroadcastsAndAppeals() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";

  const broadcastsQuery = useAdminBroadcasts();
  const [appealFilter, setAppealFilter] = useState("open");
  const appealsQuery = useAdminAppeals(appealFilter);

  // Broadcast form
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState<"info" | "warning" | "critical">("info");
  const [targetPlan, setTargetPlan] = useState<"all" | UnifiedPlanId>("all");
  const [targetStatus, setTargetStatus] = useState<"all" | "active" | "suspended">("all");
  const [targetUserId, setTargetUserId] = useState("");
  const [dismissible, setDismissible] = useState(true);

  // Appeal resolve dialog
  const [resolving, setResolving] = useState<{
    appeal: AdminAppealRecord;
    decision: "approved" | "rejected";
  } | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState("");

  const publishBroadcast = useMutation({
    mutationFn: () =>
      adminCreateBroadcast({
        title: title.trim(),
        body: body.trim(),
        severity,
        targetPlan,
        targetStatus,
        ...(targetUserId.trim() ? { targetUserId: targetUserId.trim() } : {}),
        dismissible,
      }),
    onSuccess: () => {
      toast.success("Platform broadcast published");
      setTitle("");
      setBody("");
      setTargetUserId("");
      void qc.invalidateQueries({ queryKey: ["admin", "broadcasts"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not publish broadcast"),
  });

  const toggleBroadcast = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      adminToggleBroadcast(id, active),
    onSuccess: () => {
      toast.success("Broadcast visibility updated");
      void qc.invalidateQueries({ queryKey: ["admin", "broadcasts"] });
    },
  });

  const resolveAppeal = useMutation({
    mutationFn: () => {
      if (!resolving) throw new Error("No appeal selected");
      return adminResolveAppeal(resolving.appeal.id, {
        status: resolving.decision,
        resolutionNotes: resolutionNotes.trim(),
      });
    },
    onSuccess: (_, __) => {
      toast.success(
        resolving?.decision === "approved"
          ? "Appeal approved & merchant workspace reactivated"
          : "Appeal rejected",
      );
      setResolving(null);
      setResolutionNotes("");
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not resolve appeal"),
  });

  const broadcasts = broadcastsQuery.data ?? [];
  const appeals = appealsQuery.data ?? [];

  return (
    <AdminShell
      title="Broadcasts & suspension appeals"
      intro="Send targeted announcements directly into merchant dashboards and process workspace reactivation appeals."
    >
      <LoadState
        loading={broadcastsQuery.isLoading || appealsQuery.isLoading}
        error={broadcastsQuery.error ?? appealsQuery.error}
      />

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Suspension Appeals Queue */}
        <section className="space-y-4 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-[#16132B]">Suspension appeals</h2>
            <select
              aria-label="Filter appeal status"
              className="field w-40"
              value={appealFilter}
              onChange={(e) => setAppealFilter(e.target.value)}
            >
              <option value="open">Open appeals</option>
              <option value="all">All appeals</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>

          <div className="space-y-3">
            {appeals.length === 0 && !appealsQuery.isLoading ? (
              <div className="rounded-xl border border-[#E5E2F5] bg-white">
                <AdminEmptyState message="No suspension appeals match that filter." />
              </div>
            ) : (
              appeals.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-[#E5E2F5] bg-white p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <Link
                        to="/admin/merchants/$userId"
                        params={{ userId: a.userId }}
                        className="text-base font-bold text-[#16132B] hover:text-[#6039F5]"
                      >
                        {a.merchantName || a.merchantEmail}
                      </Link>
                      <p className="text-xs text-[#524E6E]">
                        {a.merchantEmail} · Submitted {formatDateTime(a.createdAt)}
                      </p>
                    </div>
                    <AdminStatusBadge
                      status={
                        a.status === "approved" ? "ok" : a.status === "rejected" ? "bad" : "warn"
                      }
                      label={a.status}
                    />
                  </div>

                  {a.suspensionReason && (
                    <p className="text-xs text-[#991B1B]">
                      <strong>Pause reason:</strong> {a.suspensionReason}
                    </p>
                  )}

                  <p className="rounded-lg bg-[#F7F6FC] p-3 text-sm leading-relaxed text-[#16132B]">
                    {a.appealMessage}
                  </p>

                  {a.resolutionNotes && (
                    <p className="text-xs text-[#524E6E]">
                      <strong>Resolution note:</strong> {a.resolutionNotes}
                    </p>
                  )}

                  {a.status === "open" && (
                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setResolutionNotes("");
                          setResolving({ appeal: a, decision: "rejected" });
                        }}
                        className="btn btn-ghost btn-sm gap-1 text-[#991B1B]"
                      >
                        <XCircle size={14} aria-hidden="true" />
                        <span>Reject</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setResolutionNotes("Reviewed and reactivated.");
                          setResolving({ appeal: a, decision: "approved" });
                        }}
                        className="btn btn-primary btn-sm gap-1"
                      >
                        <CheckCircle2 size={14} aria-hidden="true" />
                        <span>Approve & reactivate</span>
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* Broadcast Composer + Active List */}
        <section className="space-y-4 lg:col-span-5">
          {isSuperAdmin && (
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                publishBroadcast.mutate();
              }}
              className="rounded-xl border border-[#E5E2F5] bg-white p-5 space-y-3"
            >
              <div className="flex items-center gap-2">
                <Megaphone size={17} className="text-[#6039F5]" aria-hidden="true" />
                <h2 className="text-base font-bold text-[#16132B]">New targeted broadcast</h2>
              </div>

              <label className="block text-xs font-semibold">
                Banner title
                <input
                  required
                  placeholder="e.g. Paystack bank settlement upgrade tonight"
                  className="field mt-1"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>

              <label className="block text-xs font-semibold">
                Message body
                <textarea
                  required
                  rows={3}
                  placeholder="Write a clear, calm notice shown inside matching merchant dashboards…"
                  className="field mt-1"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>

              <div className="grid grid-cols-3 gap-2">
                <label className="block text-xs font-semibold">
                  Severity
                  <select
                    className="field mt-1"
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value as "info" | "warning" | "critical")}
                  >
                    <option value="info">Info</option>
                    <option value="warning">Warning</option>
                    <option value="critical">Critical</option>
                  </select>
                </label>
                <label className="block text-xs font-semibold">
                  Plan target
                  <select
                    className="field mt-1"
                    value={targetPlan}
                    onChange={(e) => setTargetPlan(e.target.value as "all" | UnifiedPlanId)}
                  >
                    <option value="all">All plans</option>
                    <option value="free">Free</option>
                    <option value="starter">Starter</option>
                    <option value="growth">Growth</option>
                    <option value="pro">Pro</option>
                  </select>
                </label>
                <label className="block text-xs font-semibold">
                  Workspace status
                  <select
                    className="field mt-1"
                    value={targetStatus}
                    onChange={(e) =>
                      setTargetStatus(e.target.value as "all" | "active" | "suspended")
                    }
                  >
                    <option value="all">All</option>
                    <option value="active">Active only</option>
                    <option value="suspended">Suspended only</option>
                  </select>
                </label>
              </div>

              <label className="block text-xs font-semibold">
                Target specific merchant ID (optional)
                <input
                  placeholder="Leave blank to reach all matching workspaces"
                  className="field mt-1 font-mono text-xs"
                  value={targetUserId}
                  onChange={(e) => setTargetUserId(e.target.value)}
                />
              </label>

              <label className="flex items-center gap-2 text-xs font-semibold text-[#16132B]">
                <input
                  type="checkbox"
                  checked={dismissible}
                  onChange={(e) => setDismissible(e.target.checked)}
                  className="h-4 w-4 accent-[#6039F5]"
                />
                <span>Allow merchants to dismiss banner</span>
              </label>

              <button
                type="submit"
                disabled={publishBroadcast.isPending}
                className="btn btn-primary w-full gap-1.5"
              >
                <Send size={14} aria-hidden="true" />
                <span>{publishBroadcast.isPending ? "Publishing…" : "Publish broadcast"}</span>
              </button>
            </form>
          )}

          <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 space-y-3">
            <h2 className="text-base font-bold text-[#16132B]">Broadcast history</h2>
            {broadcasts.length === 0 ? (
              <AdminEmptyState message="No platform broadcasts sent yet." />
            ) : (
              <div className="divide-y divide-[#F1EFF9]">
                {broadcasts.map((b) => (
                  <div key={b.id} className="py-3 text-sm space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-bold text-[#16132B]">{b.title}</p>
                        <p className="text-xs text-[#524E6E]">
                          {b.severity} · plan:{b.targetPlan} · {b.dismissedBy.length} dismissed
                        </p>
                      </div>
                      {isSuperAdmin && (
                        <button
                          type="button"
                          onClick={() => toggleBroadcast.mutate({ id: b.id, active: !b.active })}
                          className="btn btn-ghost btn-sm"
                        >
                          {b.active ? "Active · Hide" : "Hidden · Show"}
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-[#524E6E]">{b.body}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {resolving && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setResolving(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Resolve suspension appeal"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-bold text-[#16132B]">
              {resolving.decision === "approved"
                ? `Approve & reactivate ${resolving.appeal.merchantName}?`
                : `Reject appeal from ${resolving.appeal.merchantName}?`}
            </h2>
            <p className="text-xs text-[#524E6E]">
              {resolving.decision === "approved"
                ? "Approving immediately restores workspace dashboard access, API writes, and public storefront visibility."
                : "The merchant will see your review note on their paused workspace screen."}
            </p>
            <textarea
              rows={3}
              placeholder="Resolution notes visible to merchant & recorded in audit log"
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
              className="field"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResolving(null)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resolveAppeal.isPending}
                onClick={() => resolveAppeal.mutate()}
                className={`min-h-[38px] rounded-lg px-4 text-xs font-semibold text-white ${
                  resolving.decision === "rejected" ? "bg-[#991B1B]" : "bg-[#6039F5]"
                }`}
              >
                {resolveAppeal.isPending ? "Saving…" : "Confirm decision"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
