import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, Lock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  parseAuthUrlFeedback,
  rememberAuthenticatedSession,
  resolveAuthenticatedSession,
} from "@/lib/auth-session";
import { AuthLayout } from "@/components/auth-panel";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Reset your password · selliboo" },
      { name: "description", content: "Choose a new password for your selliboo account." },
      { property: "og:title", content: "Reset your password · selliboo" },
      { property: "og:description", content: "Choose a new password for your selliboo account." },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const navigate = useNavigate();
  const [pw, setPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const urlFeedback = parseAuthUrlFeedback(window.location.href);
    if (urlFeedback) {
      setMsg(urlFeedback.error);
      return;
    }
    resolveAuthenticatedSession()
      .then((auth) => {
        if (auth.session) rememberAuthenticatedSession(auth.session);
      })
      .catch(() => undefined);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg("");
    if (pw.length < 8) {
      setMsg("Use at least 8 characters.");
      return;
    }
    if (pw !== confirmPw) {
      setMsg("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) {
        setMsg(error.message);
        return;
      }
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData.session) rememberAuthenticatedSession(sessionData.session);
      void navigate({ to: "/dashboard", replace: true });
    } catch {
      setMsg("Could not update password right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const inputClass =
    "min-h-[48px] w-full rounded-xl border border-[#C6C0DE] bg-white pl-10 pr-12 text-base text-[#16132B] placeholder:text-[#8E89A8] transition-colors hover:border-[#9E95C7] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15";

  return (
    <AuthLayout
      eyebrow="Account Security"
      title="Choose a fresh password for your shop."
      subtitle="Update your password and get straight back to managing orders and customer conversations."
      points={[
        "Minimum 8 characters for strong account protection",
        "Your chats, catalog, and payment records stay safe",
      ]}
      top={
        <span>
          Remembered it?{" "}
          <Link to="/signin" search={{}} className="font-semibold text-[#6039F5] hover:underline">
            Back to sign in
          </Link>
        </span>
      }
    >
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">
          Choose a new password
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
          Enter and confirm your new selliboo password below.
        </p>

        <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="np" className="text-sm font-semibold text-[#16132B]">
                New password
              </label>
              <span
                className={`inline-flex items-center gap-1 text-xs font-medium ${
                  pw.length >= 8 ? "text-[#15803D]" : "text-[#524E6E]"
                }`}
              >
                {pw.length >= 8 && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>8+ characters</span>
              </span>
            </div>
            <div className="relative">
              <Lock
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                aria-hidden="true"
              />
              <input
                id="np"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                placeholder="Create a new password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                className={inputClass}
              />
              <button
                type="button"
                onClick={() => setShow(!show)}
                aria-label={show ? "Hide password" : "Show password"}
                className="absolute right-1.5 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#6039F5]"
              >
                {show ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="np-confirm" className="text-sm font-semibold text-[#16132B]">
              Confirm new password
            </label>
            <div className="relative">
              <Lock
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                aria-hidden="true"
              />
              <input
                id="np-confirm"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                placeholder="Re-enter your new password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          {msg && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-3 text-sm text-[#B42318]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{msg}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-2 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span>{busy ? "Saving…" : "Save new password"}</span>
            {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </button>
        </form>
      </div>
    </AuthLayout>
  );
}
