/**
 * Delivery of operational alert emails to staff.
 * Sending is enabled once the project's email sender domain is verified;
 * until then every send reports `email_not_configured` and alerts stay in-app.
 */
export interface OpsEmail {
  to: string;
  kind: "alert" | "recovered";
  idempotencyKey: string;
  data: { area: string; title: string; detail: string; severity: string; startedAt: string; link: string };
}
export type OpsEmailResult = { sent: true } | { sent: false; reason: string };
export type OpsEmailSender = (e: OpsEmail) => Promise<OpsEmailResult>;

let sender: OpsEmailSender = async () => ({ sent: false, reason: "email_not_configured" });
export function setOpsEmailSender(s: OpsEmailSender) {
  sender = s;
}
export function sendOpsEmail(e: OpsEmail): Promise<OpsEmailResult> {
  return sender(e).catch((err: unknown) => ({ sent: false as const, reason: err instanceof Error ? err.message.slice(0, 120) : "send_failed" }));
}
