import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { StaffMfaGate } from "@/components/staff-mfa";
import { acceptStaffInvite } from "@/lib/admin";
import { STAFF_ROLE_LABELS } from "@/lib/admin-permissions";

export const Route = createFileRoute("/_authenticated/staff-invite")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search["token"] === "string" ? { token: search["token"] } : {},
  head: () => ({
    meta: [
      { title: "Accept staff invitation · selliboo" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: StaffInvite,
});

function StaffInvite() {
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [verified, setVerified] = useState(false);
  const onVerified = useCallback(() => setVerified(true), []);
  const accept = useMutation({
    mutationFn: () => acceptStaffInvite(token ?? ""),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "session"] });
      void navigate({ to: "/admin" });
    },
  });

  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="font-display text-2xl font-bold text-[#16132B]">Accept staff invitation</h1>
      {!token ? (
        <p className="mt-4 text-sm text-[#991B1B]">This invitation link is incomplete.</p>
      ) : (
        <div className="mt-6 space-y-6 rounded-xl border border-[#E5E2F5] bg-white p-6">
          <section>
            <h2 className="mb-3 text-sm font-semibold text-[#16132B]">1. Confirm two-step verification</h2>
            <StaffMfaGate onVerified={onVerified} />
          </section>
          <section>
            <h2 className="mb-3 text-sm font-semibold text-[#16132B]">2. Accept access</h2>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!verified || accept.isPending}
              onClick={() => accept.mutate()}
            >
              {accept.isPending ? "Accepting…" : "Accept invitation"}
            </button>
            {accept.isError && (
              <p className="mt-3 text-sm text-[#991B1B]">
                {accept.error instanceof Error ? accept.error.message : "Could not accept the invitation."}
              </p>
            )}
            {accept.data && (
              <p className="mt-3 text-sm text-[#166534]">
                You now have {STAFF_ROLE_LABELS[accept.data.staffRole]} access.
              </p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
