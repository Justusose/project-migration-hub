import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import {
  clearRememberedAuthSession,
  formatSignInError,
  parseAuthUrlFeedback,
  rememberAuthenticatedSession,
  resolveAuthenticatedSession,
} from "@/lib/auth-session";
import { redeemMfaRecoveryCodeClient } from "@/lib/storefront-sync";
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
  const router = useRouter();
  const target = safe(Route.useSearch().redirect);
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [canResendConfirmation, setCanResendConfirmation] = useState(false);
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [useRecoveryMode, setUseRecoveryMode] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const submittingRef = useRef(false);

  const checkMfaOrEnterWorkspace = useCallback(async () => {
    try {
      const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalData?.nextLevel === "aal2" && aalData.currentLevel !== "aal2") {
        const { data: factorsData } = await supabase.auth.mfa.listFactors();
        const verifiedTotp = (factorsData?.totp ?? []).find((f) => f.status === "verified");
        if (verifiedTotp) {
          setMfaFactorId(verifiedTotp.id);
          setTotpCode("");
          return false;
        }
      }
    } catch {
      // Proceed if MFA check is unavailable for accounts without MFA
    }

    await router.navigate({ href: target, replace: true });
    if (typeof window !== "undefined" && window.location.pathname === "/signin") {
      setErr(
        "Your session could not be verified. Check that cookies and site storage are allowed in your browser, then try again.",
      );
      return false;
    }
    return true;
  }, [router, target]);

  useEffect(() => {
    let active = true;

    if (typeof window !== "undefined") {
      const urlFeedback = parseAuthUrlFeedback(window.location.href);
      if (urlFeedback) {
        setErr(urlFeedback.error);
        setCanResendConfirmation(urlFeedback.isExpiredOrInvalidLink);
      }
    }

    resolveAuthenticatedSession()
      .then(async (auth) => {
        if (!active || !auth.user) return;
        await checkMfaOrEnterWorkspace();
      })
      .catch(() => undefined);

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY") {
        void router.navigate({ to: "/reset-password", replace: true });
        return;
      }
      if (
        (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") &&
        session?.user &&
        !submittingRef.current
      ) {
        rememberAuthenticatedSession(session);
        void checkMfaOrEnterWorkspace();
      }
    });

    return () => {
      active = false;
      authSub.subscription.unsubscribe();
    };
  }, [checkMfaOrEnterWorkspace, router]);

  const e = email.trim();
  const okE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const eErr = tried && !okE ? "Enter a valid email address." : "";
  const pErr = tried && !pw ? "Enter your password." : "";

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setTried(true);
    setErr("");
    setInfo("");
    setCanResendConfirmation(false);
    if (!okE || !pw) return;
    setBusy(true);
    submittingRef.current = true;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: e,
        password: pw,
      });
      if (error || !data.session) {
        const mapped = formatSignInError(error);
        setErr(mapped.message);
        setCanResendConfirmation(mapped.canResendConfirmation);
        return;
      }

      rememberAuthenticatedSession(data.session);
      try {
        const { data: persisted } = await supabase.auth.getSession();
        if (!persisted.session && data.session.refresh_token) {
          await supabase.auth.setSession({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
          });
        }
      } catch {
        // Fallback memory session remains active for restricted iframe environments
      }

      await checkMfaOrEnterWorkspace();
    } catch {
      setErr("Unable to sign in right now. Check your connection and try again.");
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  async function submitMfa(ev: FormEvent) {
    ev.preventDefault();
    if (!mfaFactorId) return;
    const cleanCode = totpCode.replace(/\D/g, "");
    if (cleanCode.length !== 6) {
      setErr("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setErr("");
    setBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: cleanCode,
      });
      if (error) {
        setErr("That 6-digit code did not match. Wait for the next code and try again.");
        return;
      }
      const { data: refreshed } = await supabase.auth.getSession();
      if (refreshed.session) rememberAuthenticatedSession(refreshed.session);
      await router.navigate({ href: target, replace: true });
    } catch {
      setErr("Could not verify your two-step code right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submitRecoveryCode(ev: FormEvent) {
    ev.preventDefault();
    const effectivePw = recoveryPassword || pw;
    if (!effectivePw) {
      setErr("Enter your account password to verify your recovery code.");
      return;
    }
    if (recoveryCode.trim().length < 6) {
      setErr("Enter one of your unused backup recovery codes.");
      return;
    }
    setErr("");
    setBusy(true);
    try {
      const res = await redeemMfaRecoveryCodeClient({
        password: effectivePw,
        recoveryCode: recoveryCode.trim(),
        unenrollLostFactors: true,
      });
      if (res.error) {
        setErr(res.error);
        return;
      }
      await supabase.auth.refreshSession().catch(() => undefined);
      const { data: refreshed } = await supabase.auth.getSession();
      if (refreshed.session) rememberAuthenticatedSession(refreshed.session);
      setMfaFactorId(null);
      setUseRecoveryMode(false);
      await router.navigate({ href: "/settings/security", replace: true });
    } catch {
      setErr("Could not verify your backup recovery code right now.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelMfa() {
    clearRememberedAuthSession();
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    setMfaFactorId(null);
    setTotpCode("");
    setUseRecoveryMode(false);
    setRecoveryCode("");
    setRecoveryPassword("");
    setErr("");
  }

  async function resendConfirmation() {
    setErr("");
    setInfo("");
    if (!okE) {
      setTried(true);
      setErr("Enter your account email address above first so we know where to send the link.");
      return;
    }
    setResendBusy(true);
    try {
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: e,
        options: {
          emailRedirectTo: `${window.location.origin}/dashboard`,
        },
      });
      if (error) {
        const mapped = formatSignInError(error);
        setErr(mapped.message);
      } else {
        setCanResendConfirmation(false);
        setInfo(`We sent a new confirmation link to ${e}. Open it to activate your workspace.`);
      }
    } catch {
      setErr("Could not resend the confirmation email right now. Please try again.");
    } finally {
      setResendBusy(false);
    }
  }

  async function forgot() {
    setErr("");
    setInfo("");
    setCanResendConfirmation(false);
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
      activeTab="signin"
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
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#EFEBFB] whitespace-nowrap"
        >
          Create account
        </Link>
      }
    >
      {mfaFactorId ? (
        <div>
          <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-[#F2EEFE] text-[#6039F5]">
            {useRecoveryMode ? (
              <KeyRound className="h-5 w-5" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <h2 className="mt-4 text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">
            {useRecoveryMode ? "Recover account access" : "Two-step verification"}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
            {useRecoveryMode
              ? "Enter one unused backup recovery code to unlock access and pair a new authenticator."
              : "Enter the 6-digit code from your authenticator app to open your workspace."}
          </p>

          {useRecoveryMode ? (
            <form onSubmit={submitRecoveryCode} noValidate className="mt-6 flex flex-col gap-4">
              {!pw && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-sm font-semibold text-[#16132B]" htmlFor="si-rec-pw">
                    Account password
                  </label>
                  <input
                    id="si-rec-pw"
                    type="password"
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={recoveryPassword}
                    onChange={(ev) => setRecoveryPassword(ev.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-[#C6C0DE] bg-white px-4 text-base text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15"
                  />
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label className="text-sm font-semibold text-[#16132B]" htmlFor="si-rec-code">
                  One-time recovery code
                </label>
                <input
                  id="si-rec-code"
                  type="text"
                  placeholder="XXXX-XXXX"
                  value={recoveryCode}
                  onChange={(ev) => setRecoveryCode(ev.target.value.toUpperCase())}
                  className="min-h-[50px] w-full rounded-xl border border-[#C6C0DE] bg-white px-4 text-center font-mono text-lg uppercase tracking-[0.2em] text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15"
                />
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

              <button
                type="submit"
                disabled={busy}
                className="mt-1 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>{busy ? "Verifying…" : "Use recovery code & set up new 2FA"}</span>
                {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setErr("");
                  setUseRecoveryMode(false);
                }}
                className="min-h-[42px] rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-4 text-sm font-semibold text-[#524E6E] hover:text-[#16132B]"
              >
                Back to authenticator code
              </button>
            </form>
          ) : (
            <form onSubmit={submitMfa} noValidate className="mt-6 flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-sm font-semibold text-[#16132B]" htmlFor="si-totp">
                  Authenticator code
                </label>
                <input
                  id="si-totp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={totpCode}
                  onChange={(ev) => setTotpCode(ev.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="min-h-[50px] w-full rounded-xl border border-[#C6C0DE] bg-white px-4 text-center font-mono text-xl tracking-[0.35em] text-[#16132B] placeholder:text-[#8E89A8] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15"
                />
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

              <button
                type="submit"
                disabled={busy}
                className="mt-1 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>{busy ? "Verifying…" : "Verify & enter workspace"}</span>
                {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
              </button>

              <button
                type="button"
                onClick={() => {
                  setErr("");
                  setUseRecoveryMode(true);
                }}
                className="text-center text-xs font-semibold text-[#6039F5] hover:underline"
              >
                Lost your authenticator? Use a backup recovery code
              </button>

              <button
                type="button"
                onClick={() => void cancelMfa()}
                className="min-h-[42px] rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-4 text-sm font-semibold text-[#524E6E] hover:text-[#16132B]"
              >
                Use a different account
              </button>
            </form>
          )}
        </div>
      ) : (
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
                  className="min-h-[44px] px-1 text-xs font-semibold text-[#6039F5] hover:underline disabled:opacity-60 sm:text-sm"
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
                  className="absolute right-1 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#6039F5]"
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
                className="flex flex-col gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-3 text-sm text-[#B42318]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{err}</span>
                </div>
                {canResendConfirmation && (
                  <button
                    type="button"
                    disabled={resendBusy}
                    onClick={() => void resendConfirmation()}
                    className="self-start rounded-lg border border-[#FDA29B] bg-white px-3 py-1.5 text-xs font-semibold text-[#B42318] transition-colors hover:bg-[#FFF5F4] disabled:opacity-60"
                  >
                    {resendBusy ? "Sending confirmation link…" : "Resend confirmation email"}
                  </button>
                )}
              </div>
            )}

            {info && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-[#DFD8FC] bg-[#F7F6FC] px-3.5 py-3 text-sm text-[#16132B]"
              >
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#6039F5]"
                  aria-hidden="true"
                />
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
      )}
    </AuthLayout>
  );
}
