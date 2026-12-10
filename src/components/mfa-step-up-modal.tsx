import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, ShieldAlert, ShieldCheck, Smartphone, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { rememberAuthenticatedSession } from "@/lib/auth-session";
import { describeMfaProtectedAction, type MfaChallengeDetail } from "@/lib/mfa-security";
import {
  generateMfaRecoveryCodesClient,
  recordSecurityEventClient,
  redeemMfaRecoveryCodeClient,
} from "@/lib/storefront-sync";

interface MfaStepUpModalProps {
  detail: MfaChallengeDetail | null;
  onClose: () => void;
  onVerified: () => void;
}

type ModalMode = "verify" | "enroll" | "recover" | "codes";

export function MfaStepUpModal({ detail, onClose, onVerified }: MfaStepUpModalProps) {
  const [mode, setMode] = useState<ModalMode>("verify");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [factors, setFactors] = useState<Array<{ id: string; friendlyName: string }>>([]);
  const [selectedFactorId, setSelectedFactorId] = useState("");
  const [enrollData, setEnrollData] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [generatedCodes, setGeneratedCodes] = useState<string[]>([]);
  const [copiedCodes, setCopiedCodes] = useState(false);

  async function refreshRememberedSession() {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session) {
        rememberAuthenticatedSession(data.session);
      }
    } catch {
      // Keep current session fallback if storage refresh fails
    }
  }

  async function startEnrollment() {
    setBusy(true);
    setError("");
    try {
      const { data: existing } = await supabase.auth.mfa.listFactors();
      for (const f of existing?.all ?? []) {
        if (f.factor_type === "totp" && (f.status as string) === "unverified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      const { data, error: enrollErr } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "selliboo Authenticator",
      });
      if (enrollErr || !data) {
        setError(enrollErr?.message || "Could not start authenticator setup.");
        return;
      }
      setEnrollData({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setTotpCode("");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!detail) return;
    setError("");
    setTotpCode("");
    setRecoveryPassword("");
    setRecoveryCode("");
    setGeneratedCodes([]);
    setCopiedCodes(false);
    setEnrollData(null);

    if (detail.code === "MFA_IMPERSONATION_FORBIDDEN") {
      return;
    }

    if (detail.code === "MFA_ENROLLMENT_REQUIRED" || !detail.hasEnrolledFactor) {
      setMode("enroll");
      void startEnrollment();
      return;
    }

    setMode("verify");
    setBusy(true);
    void supabase.auth.mfa
      .listFactors()
      .then(({ data, error: listErr }) => {
        if (listErr) {
          setError(listErr.message);
          return;
        }
        const verified = (data?.totp ?? [])
          .filter((f) => f.status === "verified")
          .map((f) => ({
            id: f.id,
            friendlyName: f.friendly_name || "Authenticator app",
          }));
        setFactors(verified);
        if (verified[0]) {
          setSelectedFactorId(verified[0].id);
        } else {
          setMode("enroll");
          void startEnrollment();
        }
      })
      .finally(() => {
        setBusy(false);
      });
  }, [detail]);

  if (!detail) return null;

  const actionLabel = describeMfaProtectedAction(detail.action);

  async function handleVerifyTotp(e: FormEvent) {
    e.preventDefault();
    const clean = totpCode.replace(/\D/g, "");
    if (clean.length !== 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    if (!selectedFactorId) {
      setError("No verified authenticator factor found.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: selectedFactorId,
        code: clean,
      });
      if (verifyErr) {
        setError("Code did not match. Wait for the next 6-digit code and try again.");
        return;
      }
      await refreshRememberedSession();
      onVerified();
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyEnroll(e: FormEvent) {
    e.preventDefault();
    if (!enrollData) return;
    const clean = totpCode.replace(/\D/g, "");
    if (clean.length !== 6) {
      setError("Enter the 6-digit confirmation code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: enrollData.factorId,
        code: clean,
      });
      if (verifyErr) {
        setError("Code did not match. Wait for the next 6-digit code and try again.");
        return;
      }
      await refreshRememberedSession();
      await recordSecurityEventClient("mfa_enabled").catch(() => undefined);
      const codesRes = await generateMfaRecoveryCodesClient().catch(() => null);
      if (codesRes?.codes && codesRes.codes.length > 0) {
        setGeneratedCodes(codesRes.codes);
        setMode("codes");
        return;
      }
      onVerified();
    } finally {
      setBusy(false);
    }
  }

  async function handleRedeemRecovery(e: FormEvent) {
    e.preventDefault();
    if (!recoveryPassword) {
      setError("Enter your account password.");
      return;
    }
    if (recoveryCode.trim().length < 6) {
      setError("Enter one of your unused backup recovery codes.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await redeemMfaRecoveryCodeClient({
        password: recoveryPassword,
        recoveryCode: recoveryCode.trim(),
        unenrollLostFactors: true,
      });
      if (res.error) {
        setError(res.error);
        return;
      }
      await refreshRememberedSession();
      setRecoveryPassword("");
      setRecoveryCode("");
      setMode("enroll");
      await startEnrollment();
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyCodes() {
    if (generatedCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(generatedCodes.join("\n"));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      // Clipboard blocked
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mfa-step-up-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              {detail.code === "MFA_IMPERSONATION_FORBIDDEN" ? (
                <ShieldAlert size={20} aria-hidden="true" />
              ) : (
                <ShieldCheck size={20} aria-hidden="true" />
              )}
            </div>
            <div>
              <h2 id="mfa-step-up-title" className="text-lg font-bold text-[#16132B]">
                {detail.code === "MFA_IMPERSONATION_FORBIDDEN"
                  ? "Support session restricted"
                  : mode === "enroll"
                    ? "Set up two-step verification"
                    : mode === "recover"
                      ? "Recover authenticator access"
                      : mode === "codes"
                        ? "Save your backup recovery codes"
                        : "Verify your identity (2FA)"}
              </h2>
              <p className="mt-0.5 text-sm text-[#524E6E]">
                {detail.code === "MFA_IMPERSONATION_FORBIDDEN"
                  ? "This action requires the account owner's direct two-step verified session."
                  : `Step-up confirmation is required to ${actionLabel}.`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close verification dialog"
            className="rounded-lg p-1.5 text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-[#F5C2BC] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]">
            {error}
          </div>
        )}

        {detail.code === "MFA_IMPERSONATION_FORBIDDEN" && (
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC]"
            >
              Close
            </button>
          </div>
        )}

        {detail.code !== "MFA_IMPERSONATION_FORBIDDEN" && mode === "verify" && (
          <form onSubmit={handleVerifyTotp} className="mt-5 space-y-4">
            {factors.length > 1 && (
              <div>
                <label
                  htmlFor="mfa-modal-factor"
                  className="block text-sm font-semibold text-[#16132B]"
                >
                  Authenticator
                </label>
                <select
                  id="mfa-modal-factor"
                  value={selectedFactorId}
                  onChange={(e) => setSelectedFactorId(e.target.value)}
                  className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-sm"
                >
                  {factors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.friendlyName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="mfa-modal-otp" className="block text-sm font-semibold text-[#16132B]">
                6-digit authenticator code
              </label>
              <input
                id="mfa-modal-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="mt-1.5 w-full min-h-[48px] rounded-lg border border-[#7A7499] bg-white px-4 text-center font-mono text-xl tracking-[0.35em]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setMode("recover");
                }}
                className="text-xs font-semibold text-[#6039F5] hover:underline"
              >
                Lost authenticator? Use a recovery code
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  {busy ? "Verifying…" : "Verify & continue"}
                </button>
              </div>
            </div>
          </form>
        )}

        {detail.code !== "MFA_IMPERSONATION_FORBIDDEN" && mode === "enroll" && (
          <form onSubmit={handleVerifyEnroll} className="mt-5 space-y-4">
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
              {enrollData ? (
                <div className="flex flex-col items-center">
                  <img
                    src={enrollData.qrCode}
                    alt="Authenticator QR code"
                    className="h-36 w-36 rounded-lg bg-white p-2"
                  />
                  <p className="mt-2.5 text-center text-xs text-[#524E6E]">
                    Scan with Google Authenticator, 1Password, or Authy, or copy this key:
                  </p>
                  <code className="mt-1 select-all rounded border border-[#E5E2F5] bg-white px-2.5 py-1 font-mono text-xs text-[#16132B]">
                    {enrollData.secret}
                  </code>
                </div>
              ) : (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#524E6E]">
                  <Smartphone size={16} />
                  <span>Preparing authenticator setup…</span>
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="mfa-modal-enroll-otp"
                className="block text-sm font-semibold text-[#16132B]"
              >
                Enter 6-digit confirmation code
              </label>
              <input
                id="mfa-modal-enroll-otp"
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="000000"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#7A7499] bg-white px-4 text-center font-mono text-xl tracking-[0.35em]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || !enrollData}
                className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {busy ? "Confirming…" : "Enable 2FA & continue"}
              </button>
            </div>
          </form>
        )}

        {detail.code !== "MFA_IMPERSONATION_FORBIDDEN" && mode === "recover" && (
          <form onSubmit={handleRedeemRecovery} className="mt-5 space-y-4">
            <p className="text-xs text-[#524E6E]">
              Enter your current password and one unused backup recovery code. Your lost
              authenticator will be reset so you can pair a new device.
            </p>
            <div>
              <label
                htmlFor="mfa-recover-pw"
                className="block text-sm font-semibold text-[#16132B]"
              >
                Account password
              </label>
              <input
                id="mfa-recover-pw"
                type="password"
                autoComplete="current-password"
                value={recoveryPassword}
                onChange={(e) => setRecoveryPassword(e.target.value)}
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="mfa-recover-code"
                className="block text-sm font-semibold text-[#16132B]"
              >
                One-time recovery code
              </label>
              <input
                id="mfa-recover-code"
                type="text"
                placeholder="XXXX-XXXX"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                className="mt-1.5 w-full min-h-[42px] rounded-lg border border-[#7A7499] bg-white px-3 font-mono text-sm uppercase tracking-wider"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setMode("verify");
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
              >
                <KeyRound size={13} />
                <span>Back to authenticator code</span>
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[42px] rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  {busy ? "Checking…" : "Reset & re-pair 2FA"}
                </button>
              </div>
            </div>
          </form>
        )}

        {detail.code !== "MFA_IMPERSONATION_FORBIDDEN" && mode === "codes" && (
          <div className="mt-5 space-y-4">
            <p className="text-xs text-[#524E6E]">
              Store these single-use backup codes somewhere safe (such as a password manager). Each
              code works once if you lose your authenticator app.
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 font-mono text-xs text-[#16132B]">
              {generatedCodes.map((code) => (
                <div
                  key={code}
                  className="rounded border border-[#E5E2F5] bg-white px-2.5 py-1.5 text-center"
                >
                  {code}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCodes()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                {copiedCodes ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedCodes ? "Copied" : "Copy all codes"}</span>
              </button>
              <button
                type="button"
                onClick={onVerified}
                className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC]"
              >
                Continue &amp; finish action
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
