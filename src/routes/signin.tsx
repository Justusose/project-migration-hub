import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff, Lock, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

function validateSafeRedirect(raw?: unknown): string {
  if (typeof raw !== "string") return "/dashboard";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/dashboard";
  }
  return trimmed;
}

export const Route = createFileRoute("/signin")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search["redirect"] === "string" && search["redirect"].trim()
      ? { redirect: search["redirect"] }
      : {},
  head: () => ({
    meta: [
      { title: "Sign in to Oja" },
      {
        name: "description",
        content:
          "Sign in to Oja to manage your business, inbox, customers, and orders from one place.",
      },
      { property: "og:title", content: "Sign in to Oja" },
      {
        property: "og:description",
        content:
          "Sign in to Oja to manage your business, inbox, customers, and orders from one place.",
      },
    ],
  }),
  component: SignInPage,
});

function SignInPage() {
  const navigate = useNavigate();
  const { redirect: rawRedirect } = Route.useSearch();
  const targetRoute = validateSafeRedirect(rawRedirect);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [resetMsg, setResetMsg] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);

  useEffect(() => {
    let active = true;
    supabase.auth.getUser().then(async ({ data }) => {
      if (!active || !data.user) return;
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (!active) return;
      if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const totp = factors?.totp?.find((f) => f.status === "verified");
        if (totp && active) {
          setMfaFactorId(totp.id);
          return;
        }
      }
      void navigate({ to: targetRoute, replace: true });
    });
    return () => {
      active = false;
    };
  }, [navigate, targetRoute]);

  const emailTrimmed = email.trim();
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed);
  const emailError = tried && !emailValid ? "Enter a valid email address." : "";
  const passwordError = tried && !password ? "Enter your password." : "";

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setTried(true);
    setErrorMsg("");
    setResetMsg("");

    if (!emailValid || !password) return;

    setBusy(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: emailTrimmed,
        password,
      });

      if (error || !data.session) {
        if (error?.message?.toLowerCase().includes("email not confirmed")) {
          setErrorMsg("Check your inbox and confirm your email address before signing in.");
        } else if (error?.message?.toLowerCase().includes("rate")) {
          setErrorMsg("Too many sign-in attempts. Please wait a minute and try again.");
        } else {
          setErrorMsg("That email and password do not match. Check your details and try again.");
        }
        return;
      }

      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const totp = factors?.totp?.find((f) => f.status === "verified");
        if (totp) {
          setMfaFactorId(totp.id);
          setMfaCode("");
          return;
        }
      }

      void navigate({ to: targetRoute, replace: true });
    } catch {
      setErrorMsg("Unable to sign in right now. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!mfaFactorId) return;
    const clean = mfaCode.replace(/\D/g, "");
    if (clean.length !== 6) {
      setErrorMsg("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setErrorMsg("");
    setMfaBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: clean,
      });
      if (error) {
        setErrorMsg("That 6-digit code was incorrect or expired. Try the newest code.");
        return;
      }
      void navigate({ to: targetRoute, replace: true });
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleForgotPassword() {
    setErrorMsg("");
    if (!emailValid) {
      setTried(true);
      setResetMsg("Enter your account email above first, then tap Forgot password again.");
      return;
    }

    setResetBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(emailTrimmed, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        setResetMsg(error.message);
      } else {
        setResetMsg(
          `If an Oja account exists for ${emailTrimmed}, a password reset link is on its way.`,
        );
      }
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div
      className="min-h-screen bg-[#F7FAF8] text-[#0E1B16] lg:grid lg:grid-cols-12"
      style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
    >
      {/* Brand panel — compact banner on mobile/tablet, full-height rail on desktop */}
      <aside className="bg-[#08392C] text-white px-6 py-7 sm:px-10 lg:col-span-5 lg:flex lg:flex-col lg:justify-between lg:px-14 lg:py-12">
        <div className="flex items-center justify-between gap-4">
          <Link
            to="/"
            aria-label="Oja home"
            className="inline-flex items-center gap-2.5 text-white no-underline"
          >
            <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#0B7A5A" />
              <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" />
              <circle cx="25" cy="9" r="3" fill="#F4B63F" />
            </svg>
            <span className="text-2xl font-bold tracking-tight">Oja</span>
          </Link>
          <Link
            to="/signup"
            className="text-sm font-semibold text-[#F4B63F] hover:underline lg:hidden whitespace-nowrap"
          >
            Create account
          </Link>
        </div>

        <div className="mt-6 lg:mt-0 max-w-md">
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight leading-tight text-white [text-wrap:balance]">
            Every WhatsApp and Instagram customer in one workspace.
          </h1>
          <p className="mt-3 text-sm sm:text-base leading-relaxed text-[#D3E4DC]">
            Reply under your own business name and number, verify Paystack orders alongside each
            chat, and keep your team aligned.
          </p>
        </div>

        <div className="hidden lg:flex items-center gap-2.5 text-xs text-[#B4C8BF]">
          <ShieldCheck size={16} className="shrink-0 text-[#F4B63F]" aria-hidden="true" />
          <span>Multi-tenant workspace isolation · Encrypted session</span>
        </div>
      </aside>

      {/* Form column */}
      <main className="flex flex-col justify-center px-5 py-10 sm:px-10 lg:col-span-7 lg:px-16 lg:py-12">
        <div className="mx-auto w-full max-w-[440px]">
          <div className="hidden lg:flex justify-end text-sm text-[#4B5B54]">
            <span>
              New to Oja?{" "}
              <Link to="/signup" className="font-semibold text-[#0B7A5A] hover:underline">
                Create an account
              </Link>
            </span>
          </div>

          <div className="mt-2 lg:mt-10 rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-8 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-medium text-[#4B5B54]">
              <Lock size={14} className="text-[#0B7A5A]" aria-hidden="true" />
              <span>Seller workspace sign in</span>
            </div>

            <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-[#0E1B16]">
              Welcome back
            </h2>
            <p className="mt-1.5 text-sm text-[#4B5B54]">
              Enter your email and password to open your Inbox and orders.
            </p>

            {mfaFactorId ? (
              <form onSubmit={handleVerifyMfa} className="mt-6 space-y-5" noValidate>
                <div>
                  <label htmlFor="si-mfa" className="block text-sm font-semibold text-[#0E1B16]">
                    Two-step verification code
                  </label>
                  <p className="mt-1 text-xs text-[#4B5B54]">
                    Enter the 6-digit code shown in your authenticator app.
                  </p>
                  <input
                    id="si-mfa"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="000000"
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="mt-2 w-full min-h-[48px] rounded-lg border border-[#9DB0A6] bg-white px-3.5 text-center font-mono text-xl tracking-[0.35em] text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/30"
                  />
                </div>

                {errorMsg && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[#F3C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-medium text-[#B42318]"
                  >
                    {errorMsg}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={mfaBusy}
                  className="w-full min-h-[48px] rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:opacity-60"
                >
                  {mfaBusy ? "Verifying…" : "Verify and continue"}
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    await supabase.auth.signOut();
                    setMfaFactorId(null);
                    setMfaCode("");
                    setErrorMsg("");
                  }}
                  className="w-full min-h-[40px] rounded-lg border border-[#DCE6E0] bg-white px-4 text-xs font-semibold text-[#33423B] hover:bg-[#F4F7F5]"
                >
                  Use another account
                </button>
              </form>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
                <div>
                  <label htmlFor="si-email" className="block text-sm font-semibold text-[#0E1B16]">
                    Email address
                  </label>
                  <input
                    id="si-email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="you@yourshop.ng"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    aria-invalid={Boolean(emailError)}
                    aria-describedby={emailError ? "si-email-err" : undefined}
                    className={`mt-1.5 w-full min-h-[46px] rounded-lg border px-3.5 text-base text-[#0E1B16] bg-white focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/30 ${
                      emailError ? "border-[#B42318]" : "border-[#9DB0A6] focus:border-[#0B7A5A]"
                    }`}
                  />
                  {emailError && (
                    <p
                      id="si-email-err"
                      role="alert"
                      className="mt-1.5 text-xs font-medium text-[#B42318]"
                    >
                      {emailError}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="si-pw" className="block text-sm font-semibold text-[#0E1B16]">
                      Password
                    </label>
                    <button
                      type="button"
                      disabled={resetBusy}
                      onClick={() => {
                        void handleForgotPassword();
                      }}
                      className="text-xs font-semibold text-[#0B7A5A] hover:text-[#08392C] hover:underline py-1"
                    >
                      {resetBusy ? "Sending…" : "Forgot password?"}
                    </button>
                  </div>

                  <div className="relative mt-1.5">
                    <input
                      id="si-pw"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      placeholder="Your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      aria-invalid={Boolean(passwordError)}
                      aria-describedby={passwordError ? "si-pw-err" : undefined}
                      className={`w-full min-h-[46px] rounded-lg border pl-3.5 pr-12 text-base text-[#0E1B16] bg-white focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/30 ${
                        passwordError
                          ? "border-[#B42318]"
                          : "border-[#9DB0A6] focus:border-[#0B7A5A]"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-[#4B5B54] hover:text-[#0E1B16]"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>

                  {passwordError && (
                    <p
                      id="si-pw-err"
                      role="alert"
                      className="mt-1.5 text-xs font-medium text-[#B42318]"
                    >
                      {passwordError}
                    </p>
                  )}
                </div>

                {resetMsg && (
                  <p
                    role="status"
                    className="rounded-lg border border-[#CFE0D8] bg-[#F1F7F4] px-3.5 py-2.5 text-xs leading-relaxed text-[#253B32]"
                  >
                    {resetMsg}
                  </p>
                )}

                {errorMsg && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[#F3C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-medium text-[#B42318]"
                  >
                    {errorMsg}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full min-h-[48px] rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:opacity-60"
                >
                  {busy ? "Signing in…" : "Sign in"}
                </button>
              </form>
            )}

            <p className="mt-5 text-center text-xs text-[#4B5B54] lg:hidden">
              New to Oja?{" "}
              <Link to="/signup" className="font-semibold text-[#0B7A5A] hover:underline">
                Create a business account
              </Link>
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
