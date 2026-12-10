import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { clearRememberedAuthSession } from "@/lib/auth-session";
import type { MfaChallengeDetail, MfaStatusSnapshot } from "@/lib/mfa-security";
import {
  fetchMfaStatusSnapshot,
  generateMfaRecoveryCodesClient,
  markSecurityNotificationsReadClient,
  recordSecurityEventClient,
  revokeSecuritySessionsClient,
} from "@/lib/storefront-sync";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";

interface SecuritySubPageProps {
  sessionContext?:
    | {
        email: string;
        userAgent: string;
        ipHint: string;
        serverTime: string;
      }
    | undefined;
  onToast: (msg: string) => void;
}

function summarizeUserAgent(ua: string): string {
  const lower = ua.toLowerCase();
  const browser = lower.includes("edg")
    ? "Microsoft Edge"
    : lower.includes("chrome")
      ? "Google Chrome"
      : lower.includes("safari")
        ? "Safari"
        : lower.includes("firefox")
          ? "Firefox"
          : "Web browser";
  const os =
    lower.includes("iphone") || lower.includes("ipad")
      ? "iOS"
      : lower.includes("android")
        ? "Android"
        : lower.includes("mac")
          ? "macOS"
          : lower.includes("windows")
            ? "Windows"
            : lower.includes("linux")
              ? "Linux"
              : "Desktop";
  return `${browser} on ${os}`;
}

export function SecuritySubPage({ sessionContext, onToast }: SecuritySubPageProps) {
  const navigate = useNavigate();
  const qc = useQueryClient();

  // Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);

  // Sessions state
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<string>("");

  // 2FA (TOTP MFA) & assurance snapshot state
  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaSnapshot, setMfaSnapshot] = useState<MfaStatusSnapshot | null>(null);
  const [verifiedFactors, setVerifiedFactors] = useState<
    Array<{ id: string; friendly_name?: string | undefined; created_at: string }>
  >([]);
  const [enrollData, setEnrollData] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);

  // Recovery codes & alerts
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [alertsBusy, setAlertsBusy] = useState(false);

  // Step-up modal state
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingActionRef = useRef<(() => Promise<void>) | null>(null);

  async function loadSecurityState() {
    setMfaLoading(true);
    try {
      const [{ data: sess }, { data: factors }, snapshotRes] = await Promise.all([
        supabase.auth.getSession(),
        supabase.auth.mfa.listFactors(),
        fetchMfaStatusSnapshot().catch(() => ({ snapshot: undefined })),
      ]);
      if (sess.session?.expires_at) {
        setSessionExpiresAt(new Date(sess.session.expires_at * 1000).toLocaleString());
      }
      const verified = (factors?.totp ?? [])
        .filter((f) => f.status === "verified")
        .map((f) => ({
          id: f.id,
          friendly_name: f.friendly_name,
          created_at: f.created_at,
        }));
      setVerifiedFactors(verified);
      if (snapshotRes.snapshot) {
        setMfaSnapshot(snapshotRes.snapshot);
      }
    } finally {
      setMfaLoading(false);
    }
  }

  useEffect(() => {
    void loadSecurityState();
  }, []);

  function openStepUp(detail: MfaChallengeDetail, retryFn: () => Promise<void>) {
    pendingActionRef.current = retryFn;
    setMfaChallenge(detail);
  }

  async function executePasswordUpdate() {
    setPwBusy(true);
    try {
      const email = sessionContext?.email;
      if (email) {
        const { error: reauthErr } = await supabase.auth.signInWithPassword({
          email,
          password: currentPassword,
        });
        if (reauthErr) {
          onToast("Current password is incorrect.");
          return;
        }
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        onToast(error.message);
        return;
      }
      await recordSecurityEventClient("password_changed").catch(() => undefined);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await loadSecurityState();
      onToast("Password updated and other browser sessions signed out.");
    } finally {
      setPwBusy(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (!currentPassword) {
      onToast("Enter your current password to verify it is you.");
      return;
    }
    if (newPassword.length < 8) {
      onToast("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      onToast("New password and confirmation do not match.");
      return;
    }

    if (verifiedFactors.length > 0 && mfaSnapshot?.currentAal !== "aal2") {
      openStepUp(
        {
          error: "Confirm with two-step verification before updating your password.",
          code: "MFA_ASSURANCE_REQUIRED",
          requiredAal: "aal2",
          currentAal: "aal1",
          action: "credential_change",
          hasEnrolledFactor: true,
        },
        executePasswordUpdate,
      );
      return;
    }

    await executePasswordUpdate();
  }

  async function handleSignOutOtherDevices() {
    setSessionBusy(true);
    try {
      const res = await revokeSecuritySessionsClient("others");
      if (res.mfaDetail) {
        openStepUp(res.mfaDetail, handleSignOutOtherDevices);
        return;
      }
      if (res.error) {
        onToast(res.error);
        return;
      }
      await supabase.auth.signOut({ scope: "others" }).catch(() => undefined);
      await loadSecurityState();
      onToast("Signed out all other devices.");
    } finally {
      setSessionBusy(false);
    }
  }

  async function handleSignOutAllDevices() {
    setSessionBusy(true);
    try {
      const res = await revokeSecuritySessionsClient("global");
      if (res.mfaDetail) {
        openStepUp(res.mfaDetail, handleSignOutAllDevices);
        return;
      }
      if (res.error) {
        onToast(res.error);
        return;
      }
      await qc.cancelQueries();
      qc.clear();
      clearRememberedAuthSession();
      await supabase.auth.signOut({ scope: "global" });
      void navigate({ to: "/signin", replace: true });
    } finally {
      setSessionBusy(false);
    }
  }

  async function handleStartMfaEnroll() {
    setMfaBusy(true);
    try {
      const { data: existing } = await supabase.auth.mfa.listFactors();
      for (const f of existing?.all ?? []) {
        if (f.factor_type === "totp" && (f.status as string) === "unverified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }

      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "selliboo Authenticator",
      });
      if (error || !data) {
        onToast(error?.message || "Could not start two-step setup.");
        return;
      }
      setEnrollData({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setTotpCode("");
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleVerifyMfaEnroll(e: FormEvent) {
    e.preventDefault();
    if (!enrollData) return;
    const clean = totpCode.replace(/\D/g, "");
    if (clean.length !== 6) {
      onToast("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setMfaBusy(true);
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({
        factorId: enrollData.factorId,
        code: clean,
      });
      if (error) {
        onToast("Code did not match. Wait for the next 6-digit code and try again.");
        return;
      }
      setEnrollData(null);
      setTotpCode("");
      await recordSecurityEventClient("mfa_enabled").catch(() => undefined);
      const codesRes = await generateMfaRecoveryCodesClient().catch(() => null);
      if (codesRes?.codes && codesRes.codes.length > 0) {
        setFreshRecoveryCodes(codesRes.codes);
      }
      await loadSecurityState();
      onToast("Two-step login enabled. Save your backup recovery codes below.");
    } finally {
      setMfaBusy(false);
    }
  }

  async function executeDisableMfa(factorId: string) {
    setMfaBusy(true);
    try {
      const ev = await recordSecurityEventClient("mfa_disabled");
      if (ev.mfaDetail) {
        openStepUp(ev.mfaDetail, () => executeDisableMfa(factorId));
        return;
      }
      if (ev.error) {
        onToast(ev.error);
        return;
      }
      const { error } = await supabase.auth.mfa.unenroll({ factorId });
      if (error) {
        onToast(error.message);
        return;
      }
      setFreshRecoveryCodes([]);
      await loadSecurityState();
      onToast("Two-step login disabled.");
    } finally {
      setMfaBusy(false);
    }
  }

  async function handleDisableMfa(factorId: string) {
    if (mfaSnapshot?.currentAal !== "aal2") {
      openStepUp(
        {
          error: "Verify with your authenticator app before turning off two-step login.",
          code: "MFA_ASSURANCE_REQUIRED",
          requiredAal: "aal2",
          currentAal: "aal1",
          action: "credential_change",
          hasEnrolledFactor: true,
        },
        () => executeDisableMfa(factorId),
      );
      return;
    }
    await executeDisableMfa(factorId);
  }

  async function handleGenerateRecoveryCodes() {
    setRecoveryBusy(true);
    try {
      const res = await generateMfaRecoveryCodesClient();
      if (res.mfaDetail) {
        openStepUp(res.mfaDetail, handleGenerateRecoveryCodes);
        return;
      }
      if (res.error || !res.codes) {
        onToast(res.error || "Could not generate backup codes.");
        return;
      }
      setFreshRecoveryCodes(res.codes);
      await loadSecurityState();
      onToast("New one-time recovery codes generated. Previous codes are invalidated.");
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function handleCopyRecoveryCodes() {
    if (freshRecoveryCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(freshRecoveryCodes.join("\n"));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      onToast("Copy failed. Select and copy the codes manually.");
    }
  }

  async function handleMarkNotificationsRead() {
    setAlertsBusy(true);
    try {
      const res = await markSecurityNotificationsReadClient();
      if (res.error) {
        onToast(res.error);
        return;
      }
      await loadSecurityState();
    } finally {
      setAlertsBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Password section */}
      <form
        onSubmit={handleChangePassword}
        className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
            <KeyRound size={18} aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Password</h2>
            <p className="mt-0.5 text-sm text-[#524E6E]">
              Use a strong password you do not reuse on any other website.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="sec-cur-pw" className="block text-sm font-semibold text-[#16132B]">
              Current password
            </label>
            <div className="relative mt-1.5">
              <input
                id="sec-cur-pw"
                type={showPw ? "text" : "password"}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white pl-3 pr-10 text-sm"
              />
              <button
                type="button"
                aria-label={showPw ? "Hide passwords" : "Show passwords"}
                onClick={() => setShowPw((v) => !v)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-[#524E6E]"
              >
                {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="sec-new-pw" className="block text-sm font-semibold text-[#16132B]">
              New password
            </label>
            <input
              id="sec-new-pw"
              type={showPw ? "text" : "password"}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
            />
          </div>

          <div>
            <label htmlFor="sec-conf-pw" className="block text-sm font-semibold text-[#16132B]">
              Confirm new password
            </label>
            <input
              id="sec-conf-pw"
              type={showPw ? "text" : "password"}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="mt-1.5 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
            />
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="submit"
            disabled={pwBusy}
            className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
          >
            {pwBusy ? "Updating…" : "Update password"}
          </button>
        </div>
      </form>

      {/* Two-step login (AAL2 required for sensitive changes) */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <Smartphone size={18} aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-[#16132B]">Two-step login (2FA)</h2>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                {verifiedFactors.length > 0 ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#4C26DC]">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>
                      Active (
                      {mfaSnapshot?.currentAal === "aal2" ? "AAL2 verified" : "Step-up ready"})
                    </span>
                  </span>
                ) : (
                  <span className="text-xs font-medium text-[#B42318]">
                    Required for refunds, payouts, roles &amp; live ads
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                Protects sign-in and sensitive actions like refunds, payout changes, team role
                edits, and high-budget ads with a 6-digit authenticator code.
              </p>
            </div>
          </div>

          {!mfaLoading && verifiedFactors.length === 0 && !enrollData && (
            <button
              type="button"
              disabled={mfaBusy}
              onClick={() => void handleStartMfaEnroll()}
              className="min-h-[42px] shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              {mfaBusy ? "Preparing…" : "Set up two-step login"}
            </button>
          )}
        </div>

        {enrollData && (
          <form
            onSubmit={handleVerifyMfaEnroll}
            className="mt-5 grid grid-cols-1 gap-5 border-t border-[#F2EEFE] pt-5 sm:grid-cols-2 sm:items-center"
          >
            <div className="flex flex-col items-center rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
              <img
                src={enrollData.qrCode}
                alt="Authenticator QR code"
                className="h-40 w-40 rounded-lg bg-white p-2"
              />
              <p className="mt-2.5 text-center text-xs text-[#524E6E]">
                Scan with your authenticator app, or enter this key manually:
              </p>
              <code className="mt-1 select-all rounded border border-[#E5E2F5] bg-white px-2.5 py-1 font-mono text-xs text-[#16132B]">
                {enrollData.secret}
              </code>
            </div>

            <div className="space-y-3">
              <label
                htmlFor="mfa-verify-code"
                className="block text-sm font-semibold text-[#16132B]"
              >
                Enter 6-digit confirmation code
              </label>
              <input
                id="mfa-verify-code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="w-full min-h-[46px] rounded-lg border border-[#7A7499] bg-white px-3.5 text-center font-mono text-lg tracking-[0.35em]"
              />
              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={mfaBusy}
                  className="min-h-[42px] rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  {mfaBusy ? "Verifying…" : "Verify & enable"}
                </button>
                <button
                  type="button"
                  onClick={() => setEnrollData(null)}
                  className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        )}

        {verifiedFactors.length > 0 && (
          <div className="mt-4 divide-y divide-[#F2EEFE] border-t border-[#F2EEFE]">
            {verifiedFactors.map((factor) => (
              <div
                key={factor.id}
                className="flex flex-wrap items-center justify-between gap-3 pt-4"
              >
                <div className="flex items-center gap-2.5 text-sm">
                  <CheckCircle2 size={16} className="text-[#6039F5]" />
                  <span className="font-semibold text-[#16132B]">
                    {factor.friendly_name || "Authenticator app"}
                  </span>
                  <span className="text-xs text-[#524E6E] tabular-nums">
                    · Added {new Date(factor.created_at).toLocaleDateString()}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={mfaBusy}
                  onClick={() => void handleDisableMfa(factor.id)}
                  className="min-h-[38px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                >
                  Turn off
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Backup recovery codes sub-panel */}
        <div className="mt-5 border-t border-[#F2EEFE] pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#16132B]">Backup recovery codes</h3>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                {mfaSnapshot && mfaSnapshot.recoveryCodesTotal > 0
                  ? `${mfaSnapshot.recoveryCodesRemaining} of ${mfaSnapshot.recoveryCodesTotal} unused one-time codes available.`
                  : "Generate single-use recovery codes in case you lose access to your authenticator device."}
              </p>
            </div>
            <button
              type="button"
              disabled={recoveryBusy || verifiedFactors.length === 0}
              onClick={() => void handleGenerateRecoveryCodes()}
              className="min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
            >
              {recoveryBusy
                ? "Generating…"
                : mfaSnapshot && mfaSnapshot.recoveryCodesTotal > 0
                  ? "Rotate recovery codes"
                  : "Generate recovery codes"}
            </button>
          </div>

          {freshRecoveryCodes.length > 0 && (
            <div className="mt-4 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#16132B]">
                  Shown once only — copy and store these recovery codes securely:
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopyRecoveryCodes()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 py-1.5 text-xs font-semibold text-[#16132B]"
                >
                  {copiedCodes ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedCodes ? "Copied" : "Copy all"}</span>
                </button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-xs text-[#16132B] sm:grid-cols-5">
                {freshRecoveryCodes.map((code) => (
                  <div
                    key={code}
                    className="rounded border border-[#E5E2F5] bg-white px-2 py-1.5 text-center"
                  >
                    {code}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Active Sessions */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <Laptop size={18} aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#16132B]">Active sessions</h2>
              <p className="mt-0.5 text-sm text-[#524E6E]">
                Review your current browser session and revoke access on lost or shared devices.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-[#16132B]">
              {summarizeUserAgent(sessionContext?.userAgent || navigator.userAgent)} · This device
            </p>
            <p className="mt-0.5 text-xs text-[#524E6E] tabular-nums">
              {sessionContext?.email || "Signed-in account"}
              {sessionContext?.ipHint ? ` · IP ${sessionContext.ipHint}` : ""}
              {sessionExpiresAt ? ` · Token refreshes before ${sessionExpiresAt}` : ""}
            </p>
          </div>
          <span className="text-xs font-semibold text-[#4C26DC]">
            {mfaSnapshot?.currentAal === "aal2"
              ? "AAL2 verified session"
              : "Current session (AAL1)"}
          </span>
        </div>

        <div className="mt-4 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={sessionBusy}
            onClick={() => void handleSignOutOtherDevices()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
          >
            <ShieldAlert size={15} aria-hidden="true" />
            <span>Sign out all other devices</span>
          </button>
          <button
            type="button"
            disabled={sessionBusy}
            onClick={() => void handleSignOutAllDevices()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-[#E5B8B2] bg-white px-4 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
          >
            <LogOut size={15} aria-hidden="true" />
            <span>Sign out everywhere</span>
          </button>
        </div>
      </div>

      {/* Security Notifications */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <Bell size={18} aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-[#16132B]">Security activity &amp; alerts</h2>
                {mfaSnapshot && mfaSnapshot.unreadNotificationsCount > 0 && (
                  <span className="rounded-full bg-[#FEF3F2] px-2.5 py-0.5 text-xs font-semibold text-[#B42318]">
                    {mfaSnapshot.unreadNotificationsCount} unread
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-sm text-[#524E6E]">
                Audit trail of 2FA changes, blocked step-up checks, refunds, role updates, and
                session revocations.
              </p>
            </div>
          </div>

          {mfaSnapshot && mfaSnapshot.unreadNotificationsCount > 0 && (
            <button
              type="button"
              disabled={alertsBusy}
              onClick={() => void handleMarkNotificationsRead()}
              className="min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
            >
              Mark all read
            </button>
          )}
        </div>

        <div className="mt-4 space-y-2.5">
          {!mfaSnapshot || mfaSnapshot.notifications.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[#E5E2F5] px-4 py-6 text-center text-xs text-[#524E6E]">
              No security notifications recorded yet.
            </p>
          ) : (
            mfaSnapshot.notifications.slice(0, 12).map((item) => (
              <div
                key={item.id}
                className={`rounded-xl border px-4 py-3 text-sm ${
                  item.readAt === null
                    ? "border-[#DFD8FC] bg-[#F7F6FC]"
                    : "border-[#E5E2F5] bg-white"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#16132B]">{item.title}</span>
                  <span className="text-xs text-[#524E6E] tabular-nums">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#524E6E]">{item.body}</p>
              </div>
            ))
          )}
        </div>
      </div>

      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => {
          setMfaChallenge(null);
          pendingActionRef.current = null;
        }}
        onVerified={() => {
          const next = pendingActionRef.current;
          setMfaChallenge(null);
          pendingActionRef.current = null;
          void loadSecurityState();
          if (next) {
            void next();
          }
        }}
      />
    </div>
  );
}
