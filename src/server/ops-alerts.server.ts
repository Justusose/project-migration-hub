import { planAlerts, severityFor, shouldNotify, type ActiveAlert, type CheckResult } from "../lib/health";
import { runHealthChecks } from "./health.server";
import { sendOpsEmail } from "./ops-email.server";
import { listStaff } from "./platform-staff.server";
import { getSupabaseAdminClient } from "./storefront-store.server";
import { logEvent } from "./request-log.server";

const APP_URL = () => process.env["PUBLIC_APP_URL"] || "https://selliboo.com.ng";
let lastKnownRecipients: { email: string; role: string }[] = [];

async function recipientsFor(area: string): Promise<string[]> {
  try {
    const staff = await listStaff();
    lastKnownRecipients = staff.filter((s) => s.status === "active").map((s) => ({ email: s.email, role: s.role }));
  } catch {
    /* database down: fall back to the last list this instance saw */
  }
  return lastKnownRecipients
    .filter((s) => s.role === "super_admin" || (area === "payments" && s.role === "finance"))
    .map((s) => s.email)
    .filter(Boolean);
}

async function notify(kind: "alert" | "recovered", alertKey: string, r: { area: string; title: string; detail: string; severity: string; startedAt: string }) {
  const to = await recipientsFor(r.area);
  if (!to.length) return "no_recipients";
  const hour = new Date().toISOString().slice(0, 13);
  const results = await Promise.all(
    to.map((email) =>
      sendOpsEmail({ to: email, kind, idempotencyKey: `ops-${kind}-${alertKey}-${hour}`, data: { ...r, link: `${APP_URL()}/admin/health` } }),
    ),
  );
  const sent = results.filter((x) => x.sent).length;
  const firstFail = results.find((x) => !x.sent) as { reason: string } | undefined;
  return sent ? `sent:${sent}/${to.length}` : `not_sent:${firstFail?.reason ?? "unknown"}`;
}

export interface MonitorOutcome {
  results: CheckResult[];
  opened: number;
  resolved: number;
  notified: number;
}

/** One monitoring pass: run checks, open/refresh/resolve alerts, email staff. */
export async function runMonitor(): Promise<MonitorOutcome> {
  const results = await runHealthChecks();
  const db = getSupabaseAdminClient();
  const dbDown = results.some((r) => r.area === "database" && r.status === "down");
  const outcome: MonitorOutcome = { results, opened: 0, resolved: 0, notified: 0 };

  if (dbDown || !db) {
    // Can't store alerts; email directly. The per-hour idempotency key limits repeats.
    const r = results[0]!;
    const res = await notify("alert", "database-down", { area: "database", title: r.summary, detail: "Readiness checks cannot reach the database.", severity: "critical", startedAt: new Date().toISOString() });
    if (res.startsWith("sent")) outcome.notified++;
    logEvent("error", "ops.database_down", { notify: res });
    return outcome;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = () => (db as any).from("ops_alerts");
  const { data: activeRows } = await t().select("id, check_key, severity, last_notified_at, first_seen_at").neq("status", "resolved");
  const active = (activeRows ?? []) as (ActiveAlert & { first_seen_at: string })[];
  const plan = planAlerts(results, active);
  const now = new Date().toISOString();

  for (const r of plan.open) {
    const { data: row } = await t()
      .insert({ area: r.area, check_key: r.key, severity: severityFor(r.status), title: r.summary, detail: JSON.stringify(r.metrics ?? {}) })
      .select("id, first_seen_at")
      .single();
    if (!row) continue; // another instance opened it first (unique index)
    outcome.opened++;
    const res = await notify("alert", row.id, { area: r.area, title: r.summary, detail: "", severity: severityFor(r.status), startedAt: row.first_seen_at });
    await t().update({ last_notified_at: now, notify_count: 1, notify_last_result: res }).eq("id", row.id);
    if (res.startsWith("sent")) outcome.notified++;
    logEvent("warn", "ops.alert_opened", { area: r.area, status: r.status, notify: res });
  }

  for (const { id, result } of plan.touch) {
    const a = active.find((x) => x.id === id)!;
    const sev = severityFor(result.status);
    const update: Record<string, unknown> = { last_seen_at: now, title: result.summary, severity: sev, detail: JSON.stringify(result.metrics ?? {}) };
    if (shouldNotify(a.last_notified_at) || (sev === "critical" && a.severity !== "critical")) {
      const res = await notify("alert", id, { area: result.area, title: result.summary, detail: "Still failing.", severity: sev, startedAt: a.first_seen_at });
      update["last_notified_at"] = now;
      update["notify_last_result"] = res;
      if (res.startsWith("sent")) outcome.notified++;
    }
    await t().update(update).eq("id", id);
  }

  for (const a of plan.resolve) {
    await t().update({ status: "resolved", resolved_at: now }).eq("id", a.id);
    outcome.resolved++;
    await notify("recovered", a.id, { area: a.check_key, title: `${a.check_key} recovered`, detail: "", severity: "ok", startedAt: (a as { first_seen_at?: string }).first_seen_at ?? now });
    logEvent("info", "ops.alert_resolved", { key: a.check_key });
  }
  return outcome;
}

export async function listOpsAlerts(limit = 50) {
  const db = getSupabaseAdminClient();
  if (!db) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (db as any).from("ops_alerts").select("*").order("last_seen_at", { ascending: false }).limit(limit);
  return data ?? [];
}

export async function setOpsAlertStatus(id: string, status: "acknowledged" | "resolved", actorId: string) {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error("Database unavailable");
  const patch: Record<string, unknown> = { status };
  if (status === "acknowledged") Object.assign(patch, { acknowledged_by: actorId, acknowledged_at: new Date().toISOString() });
  else patch["resolved_at"] = new Date().toISOString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (db as any).from("ops_alerts").update(patch).eq("id", id).neq("status", "resolved").select("*").maybeSingle();
  if (error) throw new Error("Could not update alert");
  return data;
}
