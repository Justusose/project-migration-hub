import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

type Phase =
  | { kind: "loading" }
  | { kind: "verified" }
  | { kind: "enroll"; factorId: string; qr: string; secret: string }
  | { kind: "challenge"; factorId: string }
  | { kind: "error"; message: string };

/**
 * Two-step verification for platform staff (authenticator app, TOTP).
 * Staff access on the server requires a session verified this way (aal2).
 */
export function StaffMfaGate({ onVerified }: { onVerified: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let alive = true;
    void (async () => {
      const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (!alive) return;
      if (aal.data?.currentLevel === "aal2") {
        setPhase({ kind: "verified" });
        onVerified();
        return;
      }
      const factors = await supabase.auth.mfa.listFactors();
      if (!alive) return;
      if (factors.error) {
        setPhase({ kind: "error", message: "Could not load your verification settings." });
        return;
      }
      const verified = factors.data.totp.find((f) => f.status === "verified");
      if (verified) {
        setPhase({ kind: "challenge", factorId: verified.id });
        return;
      }
      for (const f of factors.data.all) {
        if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const enrolled = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `selliboo staff ${new Date().toISOString().slice(0, 10)}`,
      });
      if (!alive) return;
      if (enrolled.error || !enrolled.data) {
        setPhase({ kind: "error", message: "Could not start authenticator setup. Try again shortly." });
        return;
      }
      setPhase({
        kind: "enroll",
        factorId: enrolled.data.id,
        qr: enrolled.data.totp.qr_code,
        secret: enrolled.data.totp.secret,
      });
    })();
    return () => {
      alive = false;
    };
  }, [onVerified]);

  async function verify(factorId: string) {
    setBusy(true);
    setErr("");
    const res = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (res.error) {
      setErr("That code didn't work. Check your authenticator app and try again.");
      return;
    }
    setPhase({ kind: "verified" });
    onVerified();
  }

  if (phase.kind === "loading") return <p className="text-sm text-[#524E6E]">Checking verification…</p>;
  if (phase.kind === "verified") return <p className="text-sm text-[#166534]">Verified.</p>;
  if (phase.kind === "error") return <p className="text-sm text-[#991B1B]">{phase.message}</p>;

  const factorId = phase.factorId;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void verify(factorId);
      }}
    >
      {phase.kind === "enroll" ? (
        <div className="space-y-3">
          <p className="text-sm text-[#524E6E]">
            Scan this code with an authenticator app (Google Authenticator, Microsoft Authenticator,
            1Password), then enter the 6-digit code it shows.
          </p>
          <img src={phase.qr} alt="Authenticator setup code" className="h-44 w-44 rounded-lg border border-[#E5E2F5] bg-white p-2" />
          <p className="text-xs text-[#524E6E]">
            Can't scan? Enter this key: <code className="break-all font-mono text-[#16132B]">{phase.secret}</code>
          </p>
        </div>
      ) : (
        <p className="text-sm text-[#524E6E]">Enter the 6-digit code from your authenticator app.</p>
      )}
      <label className="block text-sm font-semibold">
        Verification code
        <input
          className="field mt-1 w-40 tracking-widest"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        />
      </label>
      {err && <p className="text-sm text-[#991B1B]">{err}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>
        {busy ? "Verifying…" : "Verify"}
      </button>
    </form>
  );
}
