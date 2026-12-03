import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { CheckCircle2, LogOut, Mail, RefreshCw, Send, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { fetchMyAppeals, formatDateTime, submitMyAppeal } from "@/lib/admin";

export const Route = createFileRoute("/account-suspended")({
  head: () => ({
    meta: [
      { title: "Account paused · selliboo" },
      {
        name: "description",
        content: "This selliboo workspace has been paused by the platform team.",
      },
      { property: "og:title", content: "Account paused · selliboo" },
      {
        property: "og:description",
        content: "This selliboo workspace has been paused by the platform team.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Suspended,
});

function Suspended() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const appealsQuery = useQuery({
    queryKey: ["account", "myAppeals"],
    queryFn: fetchMyAppeals,
  });

  const appeals = appealsQuery.data?.appeals ?? [];
  const suspensionReason = appealsQuery.data?.suspensionReason ?? "";
  const isStillSuspended = appealsQuery.data?.suspended ?? true;

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await qc.cancelQueries();
      qc.clear();
      await supabase.auth.signOut();
      void navigate({ to: "/signin", replace: true });
    } finally {
      setSigningOut(false);
    }
  }

  async function handleSubmitAppeal(e: FormEvent) {
    e.preventDefault();
    const clean = message.trim();
    if (clean.length < 10) {
      toast.error("Please write at least 10 characters explaining your request.");
      return;
    }
    setSubmitting(true);
    try {
      await submitMyAppeal(clean);
      setMessage("");
      toast.success("Appeal submitted for platform review.");
      await appealsQuery.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not submit appeal.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F7F6FC] px-4 py-10">
      <div className="w-full max-w-lg rounded-2xl border border-[#E5E2F5] bg-white p-7 sm:p-8">
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#FEF2F2] text-[#991B1B]">
            <ShieldAlert size={24} aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-bold text-[#16132B]">
            {isStillSuspended ? "Your workspace is paused" : "Your workspace is active again"}
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[#524E6E]">
            {isStillSuspended
              ? "The selliboo platform team has paused this workspace, dashboard writes, and its public storefront. Submit a reactivation appeal below or contact support."
              : "Your workspace suspension has been lifted. You can return to your dashboard immediately."}
          </p>
        </div>

        {suspensionReason && (
          <div className="mt-5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-left text-xs text-[#991B1B]">
            <p className="font-bold">Platform review note</p>
            <p className="mt-1 leading-relaxed">{suspensionReason}</p>
          </div>
        )}

        {isStillSuspended ? (
          <form onSubmit={(e) => void handleSubmitAppeal(e)} className="mt-6 space-y-3 text-left">
            <label htmlFor="appeal-msg" className="block text-sm font-semibold text-[#16132B]">
              Submit a reactivation appeal
            </label>
            <textarea
              id="appeal-msg"
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Explain what happened or share verification details so our team can review your workspace…"
              className="w-full rounded-xl border border-[#7A7499] p-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
            />
            <button
              type="submit"
              disabled={submitting || message.trim().length < 10}
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-55"
            >
              <Send size={15} aria-hidden="true" />
              <span>{submitting ? "Sending appeal…" : "Submit appeal"}</span>
            </button>
          </form>
        ) : (
          <div className="mt-6">
            <button
              type="button"
              onClick={() => void navigate({ to: "/dashboard" })}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC]"
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>Return to dashboard</span>
            </button>
          </div>
        )}

        {appeals.length > 0 && (
          <div className="mt-6 border-t border-[#ECE9F8] pt-5 text-left">
            <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
              Previous appeals
            </p>
            <div className="mt-2.5 divide-y divide-[#F1EFF9] rounded-xl border border-[#E5E2F5]">
              {appeals.map((a) => (
                <div key={a.id} className="px-3.5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-bold uppercase ${
                        a.status === "approved"
                          ? "text-[#065F46]"
                          : a.status === "rejected"
                            ? "text-[#991B1B]"
                            : "text-[#92400E]"
                      }`}
                    >
                      {a.status}
                    </span>
                    <span className="text-[#524E6E] tabular-nums">
                      {formatDateTime(a.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-[#16132B]">{a.appealMessage}</p>
                  {a.resolutionNotes && (
                    <p className="mt-1 text-[#524E6E]">Review note: {a.resolutionNotes}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-6 flex flex-col gap-2 border-t border-[#ECE9F8] pt-5">
          <a
            href="mailto:info@selliboo.com.ng?subject=Workspace%20Suspension%20Review"
            className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            <Mail size={14} aria-hidden="true" />
            <span>Email support (info@selliboo.com.ng)</span>
          </a>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void appealsQuery.refetch()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Check status</span>
            </button>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void handleSignOut()}
              className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#524E6E] hover:text-[#16132B] disabled:opacity-50"
            >
              <LogOut size={13} aria-hidden="true" />
              <span>{signingOut ? "Signing out…" : "Sign out"}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
