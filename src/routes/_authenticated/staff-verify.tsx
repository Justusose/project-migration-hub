import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { StaffMfaGate } from "@/components/staff-mfa";

export const Route = createFileRoute("/_authenticated/staff-verify")({
  head: () => ({
    meta: [
      { title: "Staff verification · selliboo" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: StaffVerify,
});

function StaffVerify() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const done = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["admin", "session"] });
    void navigate({ to: "/admin" });
  }, [navigate, qc]);
  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="font-display text-2xl font-bold text-[#16132B]">Two-step verification</h1>
      <p className="mb-6 mt-2 text-sm text-[#524E6E]">
        Platform staff accounts must confirm a second step before using admin tools.
      </p>
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-6">
        <StaffMfaGate onVerified={done} />
      </div>
    </main>
  );
}
