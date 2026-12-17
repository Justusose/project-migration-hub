import { useMemo, useRef, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Trash2, UserPlus, Users } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { OptionMenu } from "@/components/inbox-ui";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { supabase } from "@/integrations/supabase/client";
import { getInitials } from "@/lib/inbox-helpers";
import type { MfaChallengeDetail } from "@/lib/mfa-security";
import { fetchInboxWorkspace, saveStaffTeam } from "@/lib/storefront-sync";
import type { InboxStaffMember } from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/inbox_/team")({
  head: () => ({
    meta: [
      { title: "Team & Assignments · Inbox · selliboo" },
      {
        name: "description",
        content: "Manage staff members who handle and reply to customer conversations.",
      },
    ],
  }),
  component: InboxTeamPage,
});

function InboxTeamPage() {
  const qc = useQueryClient();
  const [staffName, setStaffName] = useState("");
  const [staffRole, setStaffRole] = useState("Sales rep");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingRetryRef = useRef<(() => Promise<void>) | null>(null);

  const { data: workspaceData, isLoading } = useQuery({
    queryKey: ["inboxWorkspace"],
    queryFn: fetchInboxWorkspace,
  });

  const { data: convs = [] } = useQuery({
    queryKey: ["conversations"],
    queryFn: async () => {
      const { data, error } = await supabase.from("conversations").select("id,mode");
      if (error) throw error;
      return data;
    },
  });

  const staffList: InboxStaffMember[] = useMemo(
    () => workspaceData?.workspace?.staff ?? [],
    [workspaceData?.workspace?.staff],
  );
  const threadMeta = useMemo(
    () => workspaceData?.workspace?.threadMeta ?? {},
    [workspaceData?.workspace?.threadMeta],
  );

  const assignmentCounts = useMemo(() => {
    const counts = new Map<string, { total: number; open: number }>();
    let unassigned = 0;
    for (const c of convs) {
      const meta = threadMeta[c.id];
      const assignedId = meta?.assignedToId;
      const status = meta?.statusLabel ?? (c.mode === "you" ? "needs_action" : "handled");
      const isOpen = status !== "handled";
      if (assignedId) {
        const cur = counts.get(assignedId) ?? { total: 0, open: 0 };
        counts.set(assignedId, {
          total: cur.total + 1,
          open: cur.open + (isOpen ? 1 : 0),
        });
      } else {
        unassigned++;
      }
    }
    return { counts, unassigned };
  }, [convs, threadMeta]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? "" : cur)), 3000);
  };

  async function submitTeamChange(
    next: InboxStaffMember[],
    successMsg: string,
    clearInput: boolean,
  ) {
    setSaving(true);
    try {
      const res = await saveStaffTeam(next);
      if (res.mfaDetail) {
        pendingRetryRef.current = () => submitTeamChange(next, successMsg, clearInput);
        setMfaChallenge(res.mfaDetail);
        return;
      }
      if (res.error) {
        showNotice(res.error);
        return;
      }
      if (clearInput) setStaffName("");
      await qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      showNotice(successMsg);
    } finally {
      setSaving(false);
    }
  }

  async function handleAddStaff(e: FormEvent) {
    e.preventDefault();
    const cleanName = staffName.trim();
    if (!cleanName) return;
    const next: InboxStaffMember[] = [
      ...staffList,
      {
        id: `st_${Date.now().toString(36)}`,
        name: cleanName,
        role: staffRole.trim() || "Staff",
      },
    ];
    await submitTeamChange(next, `${cleanName} added to team`, true);
  }

  async function handleRemoveStaff(member: InboxStaffMember) {
    const next = staffList.filter((s) => s.id !== member.id);
    await submitTeamChange(next, `${member.name} removed`, false);
  }

  return (
    <AppShell
      title="Team & assignments"
      intro="Organize staff assignment labels to route chats and track open workload across your Inbox."
      compactHeader
      inlineHeaderAction
      headerAction={
        <Link
          to="/inbox"
          aria-label="Back to Inbox"
          title="Back to Inbox"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </Link>
      }
    >
      <div className="mx-auto max-w-2xl space-y-5">
        {notice && (
          <div
            role="status"
            className="rounded-xl bg-[#16132B] px-4 py-2.5 text-xs font-medium text-white"
          >
            {notice}
          </div>
        )}

        {/* Compact Metrics */}
        <section aria-label="Team summary" className="grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-3">
            <p className="text-[11px] font-semibold text-[#524E6E]">Team labels</p>
            <p className="mt-0.5 text-lg font-bold text-[#16132B] tabular-nums">
              {isLoading ? "—" : staffList.length}
            </p>
          </div>
          <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-3">
            <p className="text-[11px] font-semibold text-[#524E6E]">Total chats</p>
            <p className="mt-0.5 text-lg font-bold text-[#16132B] tabular-nums">{convs.length}</p>
          </div>
          <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-3">
            <p className="text-[11px] font-semibold text-[#524E6E]">Unassigned</p>
            <p className="mt-0.5 text-lg font-bold text-[#4C26DC] tabular-nums">
              {assignmentCounts.unassigned}
            </p>
          </div>
        </section>

        {/* Add Team Member Form */}
        <form
          onSubmit={(e) => void handleAddStaff(e)}
          className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5"
        >
          <div>
            <h2 className="text-sm font-bold text-[#16132B]">Add team label</h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Team labels are managed by you (single-owner workspace) to track assignment and workload.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              placeholder="Staff name (e.g. Tunde)"
              aria-label="Staff name"
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              className="field"
            />
            <input
              type="text"
              placeholder="Role (e.g. Sales rep, Dispatch)"
              aria-label="Staff role"
              value={staffRole}
              onChange={(e) => setStaffRole(e.target.value)}
              className="field"
            />
          </div>
          <button
            type="submit"
            disabled={saving || !staffName.trim()}
            className="btn btn-primary w-full gap-2 sm:w-auto"
          >
            <UserPlus size={15} aria-hidden="true" />
            <span>{saving ? "Adding…" : "Add team label"}</span>
          </button>
        </form>

        {/* Staff List */}
        <section
          aria-label="Current team members"
          className="overflow-hidden rounded-2xl border border-[#E5E2F5] bg-white"
        >
          <div className="border-b border-[#F1EFF9] px-4 py-3 sm:px-5">
            <h2 className="text-sm font-bold text-[#16132B]">Active labels ({staffList.length})</h2>
          </div>

          {isLoading ? (
            <div className="space-y-2.5 p-4">
              {[1, 2].map((i) => (
                <div key={i} className="h-14 animate-pulse rounded-xl bg-[#F7F6FC]" />
              ))}
            </div>
          ) : staffList.length === 0 ? (
            <div className="p-8 text-center">
              <Users size={26} className="mx-auto text-[#6039F5]" aria-hidden="true" />
              <p className="mt-2.5 text-sm font-semibold text-[#16132B]">No team labels yet</p>
              <p className="mt-1 text-xs text-[#524E6E]">
                Add sales or dispatch labels above to assign chats inside Inbox.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#F1EFF9]">
              {staffList.map((member) => {
                const stats = assignmentCounts.counts.get(member.id) ?? { total: 0, open: 0 };
                return (
                  <div
                    key={member.id}
                    className="flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        aria-hidden="true"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#F2EEFE] text-xs font-bold text-[#4C26DC]"
                      >
                        {getInitials(member.name)}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#16132B]">
                          {member.name}
                        </p>
                        <p className="mt-0.5 text-xs text-[#524E6E]">
                          <span>{member.role}</span>
                          <span aria-hidden="true" className="mx-1.5 text-[#9B95B8]">
                            ·
                          </span>
                          <span className="font-mono tabular-nums">
                            {stats.open} open · {stats.total} total
                          </span>
                        </p>
                      </div>
                    </div>

                    <OptionMenu
                      label={`Options for ${member.name}`}
                      items={[
                        {
                          id: "remove",
                          label: "Remove member",
                          icon: <Trash2 size={15} />,
                          tone: "danger",
                          onSelect: () => {
                            void handleRemoveStaff(member);
                          },
                        },
                      ]}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => {
          setMfaChallenge(null);
          pendingRetryRef.current = null;
        }}
        onVerified={() => {
          const next = pendingRetryRef.current;
          setMfaChallenge(null);
          pendingRetryRef.current = null;
          if (next) void next();
        }}
      />
    </AppShell>
  );
}
