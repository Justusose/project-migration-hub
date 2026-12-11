import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleApiRequest } from "../server/api.server";
import { resetPgProbeCache } from "../server/postgres-db.server";
import {
  WebhookDurabilityError,
  claimDurableWebhookEventIdempotency,
  clearWebhookReliabilityStoreForTests,
  deleteTenantWebhookQueueData,
  drainWebhookQueue,
  enqueueVerifiedWebhookBatch,
  getRedactedWebhookQueueJob,
  getWebhookReliabilityMetrics,
  getWebhookStorageDiagnostics,
  listRedactedWebhookDeadLetters,
  listRedactedWebhookJobAttempts,
  processWebhookQueueJob,
  purgeExpiredWebhookPayloads,
  recordWebhookSecurityReject,
  recoverStuckWebhookJobs,
  renewWebhookJobLease,
  replayVerifiedWebhookJob,
  resetWebhookReliabilityStoreCache,
  setWebhookTestFaultHooks,
} from "../server/webhook-reliability.server";
import { grantStaff } from "./staff-mock";

vi.mock("../server/platform-staff.server", async (orig) =>
  (await import("./staff-mock")).mockedStaffModule(await orig()),
);

type Row = Record<string, unknown>;

const UNIQUE_KEYS: Record<string, string[][]> = {
  webhook_inbox_receipts: [["id"]],
  webhook_queue_jobs: [["id"], ["endpoint", "idempotency_key"]],
  webhook_idempotency_keys: [["endpoint", "idempotency_key"]],
  webhook_job_attempts: [["id"], ["job_id", "attempt_number"]],
  webhook_dead_letters: [["id"], ["job_id"]],
  webhook_reliability_counters: [["scope"]],
  webhook_reliability_alerts: [["id"]],
};

function createWebhookPostgrestMock(options?: { failInsertTable?: string }) {
  const db = new Map<string, Row[]>();
  for (const t of Object.keys(UNIQUE_KEYS)) db.set(t, []);
  let seqCounter = 1;
  const rpcCalls: string[] = [];

  const matchesFilters = (row: Row, params: URLSearchParams): boolean => {
    for (const [k, rawVal] of params.entries()) {
      if (
        k === "select" ||
        k === "order" ||
        k === "limit" ||
        k === "offset" ||
        k === "on_conflict"
      ) {
        continue;
      }
      const val = row[k];
      if (rawVal.startsWith("eq.")) {
        const target = rawVal.slice(3);
        if (target === "true") {
          if (val !== true) return false;
        } else if (target === "false") {
          if (val !== false) return false;
        } else if (String(val ?? "") !== target) {
          return false;
        }
      } else if (rawVal.startsWith("lte.")) {
        const target = rawVal.slice(4);
        if (val === null || val === undefined) return false;
        if (Date.parse(String(val)) > Date.parse(target)) return false;
      } else if (rawVal.startsWith("in.(") && rawVal.endsWith(")")) {
        const items = rawVal
          .slice(4, -1)
          .split(",")
          .map((s) => s.replace(/^"|"$/g, ""));
        if (!items.includes(String(val ?? ""))) return false;
      } else if (rawVal === "is.null") {
        if (val !== null && val !== undefined) return false;
      } else if (rawVal === "not.is.null") {
        if (val === null || val === undefined) return false;
      }
    }
    return true;
  };

  const applyOrder = (rows: Row[], orderParam: string | null): Row[] => {
    if (!orderParam) return rows;
    const [col, dir] = orderParam.split(".");
    if (!col) return rows;
    const desc = dir === "desc";
    return [...rows].sort((a, b) => {
      const av = a[col];
      const bv = b[col];
      if (typeof av === "number" && typeof bv === "number") return desc ? bv - av : av - bv;
      return desc
        ? String(bv ?? "").localeCompare(String(av ?? ""))
        : String(av ?? "").localeCompare(String(bv ?? ""));
    });
  };

  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(urlStr);
    const method = (init?.method || "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const prefer = headers.get("prefer") || "";
    const accept = headers.get("accept") || "";
    const wantSingle = accept.includes("vnd.pgrst.object+json");

    if (url.pathname.includes("/auth/v1/user")) {
      const auth = headers.get("authorization") || "";
      if (auth === "Bearer admin-tok") {
        return new Response(JSON.stringify({ id: "u_admin_1", email: "admin@selliboo.com.ng" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }

    if (url.pathname.includes("/rest/v1/rpc/")) {
      const fn = url.pathname.split("/rest/v1/rpc/")[1] || "";
      rpcCalls.push(fn);
      // Force exercising the direct PostgreSQL unique-constraint + CAS path
      return new Response(
        JSON.stringify({
          code: "PGRST202",
          message: `Could not find the function public.${fn} in the schema cache`,
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }

    if (!url.pathname.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const table = url.pathname.split("/rest/v1/")[1]?.split("?")[0] || "";
    const store = db.get(table);
    if (!store) {
      return new Response(
        JSON.stringify({ code: "PGRST205", message: `Could not find the table public.${table}` }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }

    if (method === "GET") {
      let filtered = store.filter((r) => matchesFilters(r, url.searchParams));
      filtered = applyOrder(filtered, url.searchParams.get("order"));
      const limit = url.searchParams.get("limit");
      if (limit) filtered = filtered.slice(0, Number(limit));
      if (wantSingle) {
        if (filtered.length === 0) {
          return new Response(JSON.stringify({ code: "PGRST116", message: "0 rows returned" }), {
            status: 406,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(structuredClone(filtered[0])), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(structuredClone(filtered)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (method === "POST") {
      if (options?.failInsertTable === table) {
        return new Response(
          JSON.stringify({ code: "53300", message: `Simulated PostgreSQL failure on ${table}` }),
          { status: 500, headers: { "content-type": "application/json" } },
        );
      }
      const rawBody = typeof init?.body === "string" ? init.body : "[]";
      const parsed = JSON.parse(rawBody) as Row | Row[];
      const incoming = Array.isArray(parsed) ? parsed : [parsed];
      const isMerge = prefer.includes("resolution=merge-duplicates");
      const conflictCols = (url.searchParams.get("on_conflict") || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const uniqueSets = UNIQUE_KEYS[table] ?? [];
      const inserted: Row[] = [];

      for (const item of incoming) {
        const row: Row = structuredClone(item);
        if (table === "webhook_queue_jobs" && row["sequence_no"] === undefined) {
          row["sequence_no"] = seqCounter++;
        }
        if (row["version"] === undefined) row["version"] = 1;

        const findDupIndex = (cols: string[]) =>
          store.findIndex((existing) =>
            cols.every((c) => String(existing[c] ?? "") === String(row[c] ?? "")),
          );

        if (isMerge && conflictCols.length > 0) {
          const idx = findDupIndex(conflictCols);
          if (idx >= 0) {
            const prev = store[idx]!;
            const merged = {
              ...prev,
              ...row,
              version: Number(prev["version"] ?? 1) + 1,
            };
            store[idx] = merged;
            inserted.push(structuredClone(merged));
            continue;
          }
        }

        for (const uSet of uniqueSets) {
          if (uSet.every((c) => row[c] !== undefined) && findDupIndex(uSet) >= 0) {
            return new Response(
              JSON.stringify({
                code: "23505",
                message: `duplicate key value violates unique constraint "${table}_${uSet.join("_")}_key"`,
              }),
              { status: 409, headers: { "content-type": "application/json" } },
            );
          }
        }
        store.push(row);
        inserted.push(structuredClone(row));
      }

      if (wantSingle) {
        return new Response(JSON.stringify(inserted[0] ?? null), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(inserted), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }

    if (method === "PATCH") {
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      const patch = JSON.parse(rawBody) as Row;
      const updated: Row[] = [];
      for (let i = 0; i < store.length; i++) {
        const cur = store[i]!;
        if (!matchesFilters(cur, url.searchParams)) continue;
        const next: Row = {
          ...cur,
          ...structuredClone(patch),
          version:
            patch["version"] !== undefined ? patch["version"] : Number(cur["version"] ?? 1) + 1,
        };
        store[i] = next;
        updated.push(structuredClone(next));
      }
      return new Response(JSON.stringify(updated), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (method === "DELETE") {
      const removed: Row[] = [];
      for (let i = store.length - 1; i >= 0; i--) {
        if (matchesFilters(store[i]!, url.searchParams)) {
          removed.push(store[i]!);
          store.splice(i, 1);
        }
      }
      return new Response(JSON.stringify(removed), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(null, { status: 405 });
  };

  return { db, rpcCalls, mockFetch };
}

const SAVED_ENV_KEYS = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "REQUIRE_POSTGRES_PERSISTENCE",
  "VERCEL",
  "NODE_ENV",
  "VITEST",
  "META_TOKEN_ENCRYPTION_KEY",
  "META_APP_SECRET",
  "WHATSAPP_APP_SECRET",
  "PAYSTACK_SECRET_KEY",
  "CRON_SECRET",
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of SAVED_ENV_KEYS) savedEnv[k] = process.env[k];
const originalFetch = globalThis.fetch;

describe("Durable PostgreSQL Webhook Inbox, Deduplication, Leases & Dead-Letter Vault", () => {
  beforeEach(async () => {
    resetPgProbeCache();
    resetWebhookReliabilityStoreCache();
    setWebhookTestFaultHooks({ onPersist: null, onProcess: null });
    process.env["SUPABASE_URL"] = "https://pg-webhook-test.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-role-test-key";
    process.env["META_TOKEN_ENCRYPTION_KEY"] = "webhook-pg-durability-test-key-32!";
    grantStaff("u_admin_1", "super_admin", "admin-tok");
    delete process.env["REQUIRE_POSTGRES_PERSISTENCE"];
    delete process.env["VERCEL"];
    delete process.env["CRON_SECRET"];
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    setWebhookTestFaultHooks({ onPersist: null, onProcess: null });
    resetPgProbeCache();
    resetWebhookReliabilityStoreCache();
    for (const k of SAVED_ENV_KEYS) {
      const v = savedEnv[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await clearWebhookReliabilityStoreForTests().catch(() => undefined);
  });

  it("deduplicates concurrent webhook deliveries at the database layer, encrypts payloads, and writes zero /tmp JSON", async () => {
    const mock = createWebhookPostgrestMock();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    const tmpFile = path.join(os.tmpdir(), "oja-data", "webhook-reliability-store.json");
    fs.rmSync(tmpFile, { force: true });

    const secretText = "Customer paid 45000 NGN with phone +2348099887766";
    const deliveries = await Promise.all(
      Array.from({ length: 5 }, () =>
        enqueueVerifiedWebhookBatch({
          signatureVerified: true,
          endpoint: "meta",
          rawBytesSha256: "abc123sha",
          items: [
            {
              provider: "facebook_page",
              endpoint: "meta",
              appId: "111222333444555",
              assetId: "pg_9001",
              tenantUserId: "11111111-1111-4111-8111-111111111111",
              tenantSlug: "alpha-store",
              eventKind: "dm",
              field: "messages",
              remoteEventId: "mid.concurrent.001",
              fallbackFingerprintSource: { mid: "mid.concurrent.001" },
              conversationKey: "tenant1:facebook:user42",
              verifiedSecretSource: "app_env",
              itemPayload: { text: secretText },
              payloadSummary: "facebook.dm from +2348099887766",
            },
          ],
        }),
      ),
    );

    const totalEnqueued = deliveries.reduce((sum, d) => sum + d.enqueuedJobs.length, 0);
    const totalDups = deliveries.reduce((sum, d) => sum + d.duplicateCount, 0);
    expect(totalEnqueued).toBe(1);
    expect(totalDups).toBe(4);
    expect(deliveries.every((d) => d.storageBackend === "postgres" && d.durablyCommitted)).toBe(
      true,
    );

    const jobRows = mock.db.get("webhook_queue_jobs") ?? [];
    const keyRows = mock.db.get("webhook_idempotency_keys") ?? [];
    const receiptRows = mock.db.get("webhook_inbox_receipts") ?? [];
    expect(jobRows.length).toBe(1);
    expect(keyRows.length).toBe(1);
    expect(receiptRows.length).toBe(5);
    // Raw customer payload must be AES-256-GCM encrypted at rest in PostgreSQL
    expect(String(jobRows[0]?.["encrypted_payload"] ?? "")).toMatch(/^v1\./);
    expect(JSON.stringify(jobRows)).not.toContain(secretText);
    expect(fs.existsSync(tmpFile)).toBe(false);
  });

  it("enforces worker leases, per-conversation ordering, persistent retries, crash recovery, DLQ vault & replay in PostgreSQL", async () => {
    const mock = createWebhookPostgrestMock();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    const baseNow = Date.now() + 1_000;
    const batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint: "whatsapp",
      rawBytesSha256: "wa-sha-1",
      items: [
        {
          provider: "whatsapp_waba",
          endpoint: "whatsapp",
          appId: "555666777888999",
          assetId: "pn_101",
          tenantUserId: "22222222-2222-4222-8222-222222222222",
          tenantSlug: "beta-store",
          eventKind: "message",
          field: "messages",
          remoteEventId: "wamid.1",
          fallbackFingerprintSource: { id: 1 },
          conversationKey: "tenant2:wa:buyer1",
          verifiedSecretSource: "app_env",
          itemPayload: { seq: 1 },
          payloadSummary: "wa message 1",
          maxAttempts: 2,
        },
        {
          provider: "whatsapp_waba",
          endpoint: "whatsapp",
          appId: "555666777888999",
          assetId: "pn_101",
          tenantUserId: "22222222-2222-4222-8222-222222222222",
          tenantSlug: "beta-store",
          eventKind: "message",
          field: "messages",
          remoteEventId: "wamid.2",
          fallbackFingerprintSource: { id: 2 },
          conversationKey: "tenant2:wa:buyer1",
          verifiedSecretSource: "app_env",
          itemPayload: { seq: 2 },
          payloadSummary: "wa message 2",
          maxAttempts: 2,
        },
      ],
    });
    const job1Id = batch.enqueuedJobs[0]!.id;
    const job2Id = batch.enqueuedJobs[1]!.id;

    // Simulate worker 1 crashing mid-job while holding an active 30s lease on job 1
    setWebhookTestFaultHooks({ onProcess: () => "simulate_crash" });
    const crashRes = await processWebhookQueueJob(job1Id, {
      workerId: "worker-a",
      nowMs: baseNow,
      leaseMs: 30_000,
      executor: async () => ({ ingested: 1 }),
    });
    expect(crashRes.crashed).toBe(true);
    expect(crashRes.status).toBe("processing");

    // Lease renewal works strictly with the active lease token
    const rawJob1 = (mock.db.get("webhook_queue_jobs") ?? []).find((r) => r["id"] === job1Id)!;
    const activeToken = String(rawJob1["lease_token"]);
    expect(await renewWebhookJobLease({ jobId: job1Id, leaseToken: "wrong-token" })).toBe(false);
    expect(await renewWebhookJobLease({ jobId: job1Id, leaseToken: activeToken })).toBe(true);
    // Restore deterministic lease expiry for test clock
    rawJob1["locked_until"] = new Date(baseNow + 30_000).toISOString();

    // While job 1 holds active lease on conversation, worker-b MUST NOT double-process job 1 OR jump ahead to job 2!
    setWebhookTestFaultHooks({ onProcess: null });
    const concurrentJob1 = await processWebhookQueueJob(job1Id, {
      workerId: "worker-b",
      nowMs: baseNow + 5_000,
      executor: async () => ({ ingested: 1 }),
    });
    const concurrentJob2 = await processWebhookQueueJob(job2Id, {
      workerId: "worker-b",
      nowMs: baseNow + 5_000,
      executor: async () => ({ ingested: 1 }),
    });
    expect(concurrentJob1.status).toBe("skipped");
    expect(concurrentJob2.status).toBe("skipped");

    // After lease expires, recoverStuckWebhookJobs reclaims job 1 & marks attempt 1 lease_expired
    const recovered = await recoverStuckWebhookJobs(baseNow + 35_000);
    expect(recovered.recoveredIds).toEqual([job1Id]);

    // Attempt 2 fails -> exceeds maxAttempts (2) -> promoted to webhook_dead_letters!
    const failRes = await processWebhookQueueJob(job1Id, {
      workerId: "worker-b",
      nowMs: baseNow + 36_000,
      executor: async () => {
        throw new Error("Downstream outage with token=EAAGsuperSecret123");
      },
    });
    expect(failRes.status).toBe("dead_letter");

    const attempts = await listRedactedWebhookJobAttempts(job1Id);
    expect(attempts.length).toBe(2);
    expect(attempts.map((a) => a.status).sort()).toEqual(["dead_letter", "lease_expired"]);
    expect(JSON.stringify(attempts)).not.toContain("EAAGsuperSecret123");

    const dlqItems = await listRedactedWebhookDeadLetters();
    expect(dlqItems.length).toBe(1);
    expect(dlqItems[0]?.jobId).toBe(job1Id);
    expect(dlqItems[0]?.lastError).not.toContain("EAAGsuperSecret123");

    // Metrics persist across cache reset (simulating a cold-started Vercel instance)
    resetWebhookReliabilityStoreCache();
    const metricsBeforeReplay = await getWebhookReliabilityMetrics(baseNow + 37_000);
    expect(metricsBeforeReplay.storage?.backend).toBe("postgres");
    expect(metricsBeforeReplay.storage?.durable).toBe(true);
    expect(metricsBeforeReplay.enqueuedTotal).toBe(2);
    expect(metricsBeforeReplay.crashRecoveredTotal).toBe(1);
    expect(metricsBeforeReplay.dlqMovedTotal).toBe(1);
    expect(metricsBeforeReplay.dlqDepth).toBe(1);
    expect(metricsBeforeReplay.activeAlerts.some((a) => a.code === "dlq_non_empty")).toBe(true);

    // Replay DLQ job -> resolves webhook_dead_letters & clears dlq_non_empty alert
    const replayRes = await replayVerifiedWebhookJob({
      jobId: job1Id,
      actorEmail: "admin@selliboo.com.ng",
      executor: async () => ({ ingested: 1 }),
    });
    expect(replayRes.ok).toBe(true);
    expect((await listRedactedWebhookDeadLetters()).length).toBe(0);
    expect(
      (await listRedactedWebhookDeadLetters({ includeResolved: true }))[0]?.resolvedAt,
    ).toBeTruthy();

    // Drain remaining job 2 via PostgreSQL worker claim
    const drained = await drainWebhookQueue({
      workerId: "worker-c",
      nowMs: baseNow + 40_000,
      executor: async () => ({ ingested: 1 }),
    });
    expect(drained.completed).toBe(1);
    expect((await getRedactedWebhookQueueJob(job2Id))?.status).toBe("completed");

    // Retention purge clears encrypted_payload from both queue & DLQ and removes expired idempotency keys
    const purged = await purgeExpiredWebhookPayloads(baseNow + 40 * 86_400_000);
    expect(purged.purgedRawPayloads).toBe(2);
    expect(purged.prunedIdempotencyKeys).toBe(2);
    expect((await getRedactedWebhookQueueJob(job1Id))?.rawPayloadAvailable).toBe(false);
    expect((mock.db.get("webhook_dead_letters") ?? [])[0]?.["encrypted_payload"]).toBeNull();

    // Tenant erasure removes all tenant webhook records
    const deleted = await deleteTenantWebhookQueueData("22222222-2222-4222-8222-222222222222");
    expect(deleted.deletedJobs).toBe(2);
    expect((mock.db.get("webhook_dead_letters") ?? []).length).toBe(0);
  });

  it("rolls back idempotency keys and receipt when PostgreSQL job insert fails (never strands partial batch)", async () => {
    const mock = createWebhookPostgrestMock({ failInsertTable: "webhook_queue_jobs" });
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    await expect(
      enqueueVerifiedWebhookBatch({
        signatureVerified: true,
        endpoint: "meta",
        rawBytesSha256: "fail-sha",
        items: [
          {
            provider: "facebook_page",
            endpoint: "meta",
            appId: "111222333444555",
            assetId: "pg_fail",
            tenantUserId: "33333333-3333-4333-8333-333333333333",
            tenantSlug: "gamma",
            eventKind: "dm",
            field: "messages",
            remoteEventId: "mid.rollback.1",
            fallbackFingerprintSource: { id: "rollback" },
            conversationKey: "t3:fb:u1",
            verifiedSecretSource: "app_env",
            itemPayload: { text: "retry me" },
            payloadSummary: "dm rollback test",
          },
        ],
      }),
    ).rejects.toThrow(WebhookDurabilityError);

    expect((mock.db.get("webhook_queue_jobs") ?? []).length).toBe(0);
    expect((mock.db.get("webhook_idempotency_keys") ?? []).length).toBe(0);
    expect((mock.db.get("webhook_inbox_receipts") ?? []).length).toBe(0);
  });

  it("fails closed with 503 for Paystack webhooks on VERCEL=1 when PostgreSQL is unavailable, and deduplicates when ready", async () => {
    process.env["PAYSTACK_SECRET_KEY"] = "ps-test-secret";
    const body = JSON.stringify({
      event: "charge.success",
      data: { id: 998877, reference: "ref_dup_001", amount: 500000 },
    });
    const sig = crypto.createHmac("sha512", "ps-test-secret").update(body).digest("hex");

    // 1) Simulate Vercel without Supabase service key -> must return 503 (never 200!)
    delete process.env["VITEST"];
    process.env["NODE_ENV"] = "production";
    process.env["VERCEL"] = "1";
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    resetPgProbeCache();

    const unavailRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/paystack", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-paystack-signature": sig,
        },
        body,
      }),
    );
    expect(unavailRes?.status).toBe(503);
    expect(unavailRes?.headers.get("retry-after")).toBe("30");

    // 2) With PostgreSQL ready -> commits receipt and deduplicates second delivery
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-role-test-key";
    const mock = createWebhookPostgrestMock();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;
    resetPgProbeCache();

    const first = await claimDurableWebhookEventIdempotency({
      endpoint: "paystack",
      provider: "paystack",
      idempotencyKey: "paystack:charge.success:998877",
      rawBytesSha256: "ps-sha",
    });
    const second = await claimDurableWebhookEventIdempotency({
      endpoint: "paystack",
      provider: "paystack",
      idempotencyKey: "paystack:charge.success:998877",
      rawBytesSha256: "ps-sha",
    });
    expect(first.duplicate).toBe(false);
    expect(first.storageBackend).toBe("postgres");
    expect(second.duplicate).toBe(true);
    expect((mock.db.get("webhook_idempotency_keys") ?? []).length).toBe(1);
    expect((mock.db.get("webhook_inbox_receipts") ?? []).length).toBe(2);
  });

  it("protects /api/internal/webhooks/drain with CRON_SECRET and exposes admin storage, DLQ, and attempt diagnostics", async () => {
    const mock = createWebhookPostgrestMock();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    // Unconfigured CRON_SECRET -> 503
    const noSecret = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/internal/webhooks/drain", { method: "GET" }),
    );
    expect(noSecret?.status).toBe(503);

    process.env["CRON_SECRET"] = "cron-super-secret-value";
    // Wrong token -> 401
    const badAuth = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/internal/webhooks/drain", {
        method: "GET",
        headers: { authorization: "Bearer wrong-token" },
      }),
    );
    expect(badAuth?.status).toBe(401);

    // Valid token -> 200
    const okDrain = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=25", {
        method: "GET",
        headers: { authorization: "Bearer cron-super-secret-value" },
      }),
    );
    expect(okDrain?.status).toBe(200);
    const drainJson = (await okDrain?.json()) as { ok?: boolean; drained?: { processed: number } };
    expect(drainJson.ok).toBe(true);
    expect(drainJson.drained?.processed).toBe(0);

    // Reject counter + alert persist in PostgreSQL
    await recordWebhookSecurityReject({
      endpoint: "meta",
      reason: "missing_secret",
      detail: "META_APP_SECRET unset",
    });
    const storageDiag = await getWebhookStorageDiagnostics(true);
    expect(storageDiag.backend).toBe("postgres");
    expect(storageDiag.durable).toBe(true);

    // Admin diagnostic routes
    const storageRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/webhooks/storage", {
        headers: { authorization: "Bearer admin-tok" },
      }),
    );
    expect(storageRes?.status).toBe(200);
    const dlqRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/webhooks/dlq", {
        headers: { authorization: "Bearer admin-tok" },
      }),
    );
    expect(dlqRes?.status).toBe(200);
    const attemptsRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/webhooks/queue/whj_missing/attempts", {
        headers: { authorization: "Bearer admin-tok" },
      }),
    );
    expect(attemptsRes?.status).toBe(200);
  });

  it("configures Vercel Hobby daily fallback cron and Inngest minute-level drain for webhooks, removes setImmediate, enforces bounded batches, and persists worker execution telemetry", async () => {
    const repoRoot = path.resolve(process.cwd());
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, "vercel.json"), "utf8")) as {
      crons?: Array<{ path?: string; schedule?: string }>;
    };
    expect(vercelCfg.crons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "/api/internal/webhooks/drain",
          schedule: "0 0 * * *",
        }),
      ]),
    );

    const inngestSrc = fs.readFileSync(
      path.join(repoRoot, "src/server/scheduler-inngest.server.ts"),
      "utf8",
    );
    expect(inngestSrc).toContain("webhook-queue-drain");

    const apiSrc = fs.readFileSync(path.join(repoRoot, "src/server/api.server.ts"), "utf8");
    expect(apiSrc).not.toMatch(/setImmediate\s*\(/);

    const mock = createWebhookPostgrestMock();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;
    process.env["CRON_SECRET"] = "cron-bounded-batch-secret";

    const tenantA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint: "meta",
      rawBytesSha256: "batch-sha-pg",
      items: [1, 2, 3].map((idx) => ({
        provider: "facebook_page" as const,
        endpoint: "meta" as const,
        appId: "111222333444555",
        assetId: "pg_batch_1",
        tenantUserId: tenantA,
        tenantSlug: "alpha",
        eventKind: "meta.change_ping",
        field: "messages",
        remoteEventId: `mid.bounded.${idx}`,
        fallbackFingerprintSource: { idx },
        conversationKey: `conv_bounded_${idx}`,
        verifiedSecretSource: "app_env" as const,
        itemPayload: { seq: idx },
        payloadSummary: `bounded ping ${idx}`,
      })),
    });
    expect(batch.enqueuedJobs).toHaveLength(3);

    const beforeMetrics = await getWebhookReliabilityMetrics();
    expect(beforeMetrics.queueDepth).toBe(3);
    expect(beforeMetrics.oldestPendingAt).toBeDefined();
    expect(beforeMetrics.failedJobsCount).toBe(0);

    // Bounded batch of 2 drains only 2 jobs on the first cron invocation
    const firstDrain = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=2", {
        method: "GET",
        headers: { authorization: "Bearer cron-bounded-batch-secret" },
      }),
    );
    expect(firstDrain?.status).toBe(200);
    const firstJson = (await firstDrain?.json()) as {
      ok?: boolean;
      drained?: { processed: number; completed: number };
    };
    expect(firstJson.ok).toBe(true);
    expect(firstJson.drained?.processed).toBe(2);
    expect(firstJson.drained?.completed).toBe(2);

    const midMetrics = await getWebhookReliabilityMetrics();
    expect(midMetrics.queueDepth).toBe(1);
    expect(midMetrics.lastWorkerExecution).toMatchObject({
      trigger: "cron",
      processed: 2,
      completed: 2,
    });

    // Second cron tick finishes remaining job
    const secondDrain = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=2", {
        method: "GET",
        headers: { authorization: "Bearer cron-bounded-batch-secret" },
      }),
    );
    expect(secondDrain?.status).toBe(200);
    const afterMetricsRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/webhooks/metrics", {
        headers: { authorization: "Bearer admin-tok" },
      }),
    );
    expect(afterMetricsRes?.status).toBe(200);
    const { metrics: adminMetrics } = (await afterMetricsRes?.json()) as {
      metrics: Awaited<ReturnType<typeof getWebhookReliabilityMetrics>>;
    };
    expect(adminMetrics.queueDepth).toBe(0);
    expect(adminMetrics.completedTotal).toBe(3);
    expect(adminMetrics.avgLatencyMs).toBeGreaterThanOrEqual(0);
    expect(adminMetrics.failedJobsCount).toBe(0);
    expect(adminMetrics.lastWorkerExecution?.trigger).toBe("cron");
    expect(adminMetrics.lastWorkerExecution?.processed).toBe(1);
  });
});
