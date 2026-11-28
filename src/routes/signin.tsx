import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, Lock, Mail } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AuthLayout } from "@/components/auth-panel";
import verifiedPaymentImg from "@/assets/images/06_Verified_Payment.webp";

function safe(raw?: unknown): string {
  if (typeof raw !== "string") return "/dashboard";
  const t = raw.trim();
  return !t.startsWith("/") || t.startsWith("//") || t.includes("\\") ? "/dashboard" : t;
}

const DESC =
  "Sign in to selliboo to manage your chats, orders, payments and customers from one place.";

export const Route = createFileRoute("/signin")({
  validateSearch: (s: Record<string, unknown>): { redirect?: string } =>
    typeof s["redirect"] === "string" && s["redirect"].trim() ? { redirect: s["redirect"] } : {},
  head: () => ({
    meta: [
      { title: "Sign in · selliboo" },
      { name: "description", content: DESC },
      { property: "og:title", content: "Sign in · selliboo" },
      { property: "og:description", content: DESC },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SignIn,
});

function SignIn() {
  const navigate = useNavigate();
  const target = safe(Route.useSearch().redirect);
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");

  useEffect(() => {
    let a = true;
    supabase.auth.getUser().then(({ data }) => {
      if (a && data.user) void navigate({ to: target, replace: true });
    });
    return () => {
      a = false;
    };
  }, [navigate, target]);

  const e = email.trim();
  const okE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const eErr = tried && !okE ? "Enter a valid email address." : "";
  const pErr = tried && !pw ? "Enter your password." : "";

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setTried(true);
    setErr("");
    setInfo("");
    if (!okE || !pw) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: e,
        password: pw,
      });
      if (error || !data.session) {
        const m = error?.message?.toLowerCase() ?? "";
        setErr(
          m.includes("not confirmed")
            ? "Check your inbox and confirm your email address before signing in."
            : m.includes("rate")
              ? "Too many attempts. Please wait a minute and try again."
              : "That email and password do not match. Check your details and try again.",
        );
        return;
      }
      void navigate({ to: target, replace: true });
    } catch {
      setErr("Unable to sign in right now. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function forgot() {
    setErr("");
    setInfo("");
    if (!okE) {
      setTried(true);
      setInfo("Enter your account email above first, then tap Forgot password again.");
      return;
    }
    setResetBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(e, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        setErr(error.message);
      } else {
        setInfo(`If a selliboo account exists for ${e}, a password reset link is on its way.`);
      }
    } catch {
      setErr("Could not send reset link right now. Please try again.");
    } finally {
      setResetBusy(false);
    }
  }

  const inputClass = (bad: boolean) =>
    `min-h-[48px] w-full rounded-xl border bg-white pl-10 pr-3.5 text-base text-[#16132B] placeholder:text-[#8E89A8] transition-colors focus:outline-none focus:ring-3 ${
      bad
        ? "border-[#B42318] focus:border-[#B42318] focus:ring-[#B42318]/15"
        : "border-[#C6C0DE] hover:border-[#9E95C7] focus:border-[#6039F5] focus:ring-[#6039F5]/15"
    }`;

  return (
    <AuthLayout
      eyebrow="Seller Workspace"
      title="Welcome back. Your orders are waiting."
      subtitle="Every customer DM, verified transfer, and pending follow-up stays synced right where you left it."
      points={[
        "See who has paid, without opening your bank app",
        "Approve replies and follow-ups in one tap",
        "Every WhatsApp and Instagram chat in one inbox",
      ]}
      showcaseImage={verifiedPaymentImg}
      showcaseAlt="selliboo payment confirmation showing bank-verified settlement"
      top={
        <span>
          New to selliboo?{" "}
          <Link to="/signup" className="font-semibold text-[#6039F5] hover:underline">
            Create a free account
          </Link>
        </span>
      }
      mobileSwitch={
        <Link
          to="/signup"
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#EFEBFB] whitespace-nowrap"
        >
          Create account
        </Link>
      }
    >
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">Sign in</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
          Pick up right where your chats and orders left off.
        </p>

        <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-4 sm:mt-7">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-semibold text-[#16132B]" htmlFor="si-email">
              Email address
            </label>
            <div className="relative">
              <Mail
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                aria-hidden="true"
              />
              <input
                id="si-email"
                className={inputClass(!!eErr)}
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="you@yourshop.com"
                value={email}
                onChange={(x) => setEmail(x.target.value)}
                aria-invalid={!!eErr}
              />
            </div>
            {eErr && (
              <p className="text-xs font-medium text-[#B42318]" role="alert">
                {eErr}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-[#16132B]" htmlFor="si-pw">
                Password
              </label>
              <button
                type="button"
                onClick={forgot}
                disabled={resetBusy}
                className="min-h-[32px] text-xs font-semibold text-[#6039F5] hover:underline disabled:opacity-60 sm:text-sm"
              >
                {resetBusy ? "Sending reset…" : "Forgot password?"}
              </button>
            </div>
            <div className="relative">
              <Lock
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                aria-hidden="true"
              />
              <input
                id="si-pw"
                className={`${inputClass(!!pErr)} pr-12`}
                type={show ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Enter your password"
                value={pw}
                onChange={(x) => setPw(x.target.value)}
                aria-invalid={!!pErr}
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
            {pErr && (
              <p className="text-xs font-medium text-[#B42318]" role="alert">
                {pErr}
              </p>
            )}
          </div>

          {err && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-3 text-sm text-[#B42318]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{err}</span>
            </div>
          )}

          {info && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#DFD8FC] bg-[#F7F6FC] px-3.5 py-3 text-sm text-[#16132B]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#6039F5]" aria-hidden="true" />
              <span>{info}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-2 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <span>{busy ? "Signing in…" : "Sign in to workspace"}</span>
            {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-[#524E6E] lg:hidden">
          New to selliboo?{" "}
          <Link to="/signup" className="font-semibold text-[#6039F5] hover:underline">
            Create a free account
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}
