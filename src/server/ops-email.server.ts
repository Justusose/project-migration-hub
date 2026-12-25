/**
 * Delivery of operational alert emails to staff.
 *
 * Uses Resend HTTP API automatically when `RESEND_API_KEY` and `OPS_EMAIL_FROM`
 * (or `RESEND_FROM_EMAIL`) are configured. Until then every send reports
 * `email_not_configured` and alerts stay in-app. Call `setOpsEmailSender` to
 * plug in a custom provider or test double.
 */
export interface OpsEmail {
  to: string;
  kind: "alert" | "recovered";
  idempotencyKey: string;
  data: {
    area: string;
    title: string;
    detail: string;
    severity: string;
    startedAt: string;
    link: string;
  };
}
export type OpsEmailResult = { sent: true } | { sent: false; reason: string };
export type OpsEmailSender = (e: OpsEmail) => Promise<OpsEmailResult>;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function buildOpsEmailPayload(e: OpsEmail): {
  subject: string;
  text: string;
  html: string;
} {
  const prefix = e.kind === "recovered" ? "[RESOLVED]" : `[${e.data.severity.toUpperCase()}]`;
  const subject = `${prefix} selliboo ${e.data.area}: ${e.data.title}`.slice(0, 160);
  const safeLink = isSafeHttpUrl(e.data.link) ? e.data.link : "";
  const lines = [
    `${prefix} ${e.data.title}`,
    `Area: ${e.data.area}`,
    `Severity: ${e.data.severity}`,
    `Started: ${e.data.startedAt}`,
    "",
    e.data.detail,
    ...(safeLink ? ["", `Open: ${safeLink}`] : []),
  ];
  const html = [
    `<div style="font-family:system-ui,-apple-system,sans-serif;color:#16132B;max-width:560px">`,
    `<h2 style="margin:0 0 8px;font-size:18px">${escapeHtml(prefix)} ${escapeHtml(e.data.title)}</h2>`,
    `<p style="margin:0 0 12px;color:#524E6E;font-size:13px">Area: <strong>${escapeHtml(e.data.area)}</strong> &middot; Severity: <strong>${escapeHtml(e.data.severity)}</strong> &middot; Started: ${escapeHtml(e.data.startedAt)}</p>`,
    `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;white-space:pre-line">${escapeHtml(e.data.detail)}</p>`,
    safeLink
      ? `<p style="margin:0"><a href="${escapeHtml(safeLink)}" style="display:inline-block;padding:10px 16px;background:#6039F5;color:#fff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600">View in Admin Health</a></p>`
      : "",
    `</div>`,
  ].join("");
  return { subject, text: lines.join("\n"), html };
}

export async function sendResendOpsEmail(e: OpsEmail): Promise<OpsEmailResult> {
  const apiKey = (process.env["RESEND_API_KEY"] || "").trim();
  const from = (process.env["OPS_EMAIL_FROM"] || process.env["RESEND_FROM_EMAIL"] || "").trim();
  if (!apiKey || !from) {
    return { sent: false, reason: "email_not_configured" };
  }
  const { subject, text, html } = buildOpsEmailPayload(e);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": e.idempotencyKey.slice(0, 128),
    },
    body: JSON.stringify({
      from,
      to: [e.to],
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; name?: string };
    const reason = (body.message || body.name || `http_${res.status}`).slice(0, 120);
    return { sent: false, reason };
  }
  return { sent: true };
}

let sender: OpsEmailSender = sendResendOpsEmail;

export function setOpsEmailSender(s: OpsEmailSender) {
  sender = s;
}

export function resetOpsEmailSender() {
  sender = sendResendOpsEmail;
}

export function sendOpsEmail(e: OpsEmail): Promise<OpsEmailResult> {
  return sender(e).catch((err: unknown) => ({
    sent: false as const,
    reason: err instanceof Error ? err.message.slice(0, 120) : "send_failed",
  }));
}
