import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Reset your Oja password" },
      { name: "description", content: "Choose a new password for your Oja account." },
      { property: "og:title", content: "Reset your Oja password" },
      { property: "og:description", content: "Choose a new password for your Oja account." },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const navigate = useNavigate();
  const [pw, setPw] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 8) { setMsg("Use at least 8 characters."); return; }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) { setMsg(error.message); return; }
    navigate({ to: "/dashboard" });
  }
  return (
    <main style={{ maxWidth: 440, margin: "80px auto", padding: "0 24px", fontFamily: "'Inter',system-ui,sans-serif", color: "#0E1B16" }}>
      <h1 style={{ fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: 32, margin: 0 }}>Choose a new password</h1>
      <form onSubmit={submit} style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 14 }}>
        <label htmlFor="np" style={{ fontWeight: 600 }}>New password</label>
        <input id="np" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)}
          style={{ minHeight: 48, border: "1.5px solid #7C8F86", borderRadius: 10, padding: "0 14px", fontSize: 16 }} />
        {msg && <p role="alert" style={{ color: "#B42318", fontSize: 14, margin: 0 }}>{msg}</p>}
        <button type="submit" disabled={busy} style={{ minHeight: 52, borderRadius: 10, border: 0, background: "#0B7A5A", color: "#fff", fontWeight: 600, fontSize: 16, cursor: "pointer" }}>
          {busy ? "Saving…" : "Save password"}
        </button>
      </form>
    </main>
  );
}
