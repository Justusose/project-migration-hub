import crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeWebhookRetryDelayMs,
  parseXHubSignature256,
  redactPiiAndTokensFromText,
  redactWebhookAuditPayload,
} from "../lib/webhook-security";
import { handleApiRequest, replayWebhookEventById } from "../server/api.server";
import { listWebhookEvents, recordWebhookEvent } from "../server/enterprise-store.server";
import { clearMetaStoreForTests, resetMetaStoreCache } from "../server/meta-platform.server";
import { computeSharedFeeSplit } from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import {
  deleteAllTenantData,
  getPendingItemsForUser,
  getTenantPaymentsWorkspace,
  updateTenantPaymentsWorkspace,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";
import {
  clearWebhookReliabilityStoreForTests,
  deleteTenantWebhookQueueData,
  drainWebhookQueue,
  getRedactedWebhookQueueJob,
  getWebhookReliabilityMetrics,
  insertUnverifiedWebhookJobForTest,
  purgeExpiredWebhookPayloads,
  recoverStuckWebhookJobs,
  replayVerifiedWebhookJob,
  resetWebhookReliabilityStoreCache,
  setWebhookTestFaultHooks,
} from "../server/webhook-reliability.server";
import { grantStaff } from "./staff-mock";

vi.mock("../server/platform-staff.server", async (orig) =>
  (await import("./staff-mock")).mockedStaffModule(await orig()),
);

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_APP_SECRET_98765432101",
  "META_VERIFY_TOKEN",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_VERIFY_TOKEN",
  "WHATSAPP_APP_ID",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_USE_META_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "PAYSTACK_SECRET_KEY",
  "TIKTOK_BUSINESS_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
  "SESSION_SECRET",
  "WEBHOOK_MAX_BODY_BYTES",
  "WEBHOOK_ASYNC_INGEST",
  "WEBHOOK_RAW_RETENTION_DAYS",
  "WEBHOOK_DLQ_RETENTION_DAYS",
  "WEBHOOK_IDEMPOTENCY_RETENTION_DAYS",
  "WEBHOOK_STORE_PATH",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

const originalFetch = globalThis.fetch;
const NOW_ISO = "2026-12-06T09:00:00.000Z";

function signRaw(raw: string | Buffer, secret: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
}

async function callApi(request: Request): Promise<Response> {
  const res = await handleApiRequest(request);
  if (!res) throw new Error(`No response returned for ${request.method} ${request.url}`);
  return res;
}

function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedTenantWithStorefront(params: {
  userId: string;
  slug: string;
  fbPageId?: string;
  igAccountId?: string;
  igAuthProvider?: "meta" | "instagram_login";
  igAppId?: string;
  waPhoneId?: string;
  waWabaId?: string;
  waDisplayPhone?: string;
}) {
  await upsertStorefront({
    slug: params.slug,
    userId: params.userId,
    businessName: `Store ${params.slug}`,
    businessType: "Fashion",
    headline: `Shop ${params.slug}`,
    about: "Test storefront",
    whatsappPhone: params.waDisplayPhone || "2348000000000",
    deliveryNote: "",
    published: true,
    products: [],
    sections: [],
  });

  await upsertTenantChannels(params.userId, (curr) => ({
    ...curr,
    ...(params.fbPageId
      ? {
          facebook: {
            connected: true,
            pageId: params.fbPageId,
            pageName: `Page ${params.slug}`,
            accessToken: "EAAG_secret_fb_tok_never_leak",
            appId: "111222333444555",
            updatedAt: NOW_ISO,
          },
        }
      : {}),
    ...(params.igAccountId
      ? {
          instagram: {
            connected: true,
            accountId: params.igAccountId,
            handle: `@${params.slug}_ig`,
            accessToken:
              params.igAuthProvider === "instagram_login"
                ? "IGAA_secret_ig_tok_never_leak"
                : "EAAG_secret_ig_tok_never_leak",
            authProvider: params.igAuthProvider ?? "meta",
            appId:
              params.igAppId ??
              (params.igAuthProvider === "instagram_login" ? "666777888999000" : "111222333444555"),
            updatedAt: NOW_ISO,
          },
        }
      : {}),
    ...(params.waPhoneId
      ? {
          whatsapp: {
            connected: true,
            phoneNumberId: params.waPhoneId,
            wabaId: params.waWabaId ?? `waba_${params.waPhoneId}`,
            displayPhone: params.waDisplayPhone ?? "+2348012345678",
            accessToken: "EAAG_secret_wa_tok_never_leak",
            appId: "555666777888999",
            updatedAt: NOW_ISO,
          },
        }
      : {}),
  }));
}

function mockAdminAuthFetch(actorMap: Record<string, { id: string; email: string }>) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) {
      const auth = new Headers(init?.headers).get("Authorization") ?? "";
      const token = auth.replace(/^Bearer\s+/i, "").trim();
      const actor = actorMap[token];
      if (actor) {
        return new Response(JSON.stringify(actor), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

beforeEach(async () => {
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["WEBHOOK_STORE_PATH"] = path.join(
    os.tmpdir(),
    `selliboo-p05-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`,
  );
  await clearMetaStoreForTests();
  await clearWebhookReliabilityStoreForTests();
  process.env["META_APP_ID"] = "111222333444555";
  process.env["META_APP_SECRET"] = "meta-secret-p05-never-leak";
  process.env["META_VERIFY_TOKEN"] = "meta-verify-p05";
  process.env["INSTAGRAM_APP_ID"] = "666777888999000";
  process.env["INSTAGRAM_APP_SECRET"] = "instagram-secret-p05-never-leak";
  process.env["INSTAGRAM_VERIFY_TOKEN"] = "instagram-verify-p05";
  process.env["WHATSAPP_APP_ID"] = "555666777888999";
  process.env["WHATSAPP_APP_SECRET"] = "whatsapp-secret-p05-never-leak";
  process.env["WHATSAPP_VERIFY_TOKEN"] = "whatsapp-verify-p05";
  process.env["PAYSTACK_SECRET_KEY"] = "paystack-secret-p05-never-leak";
  process.env["TIKTOK_BUSINESS_APP_SECRET"] = "tiktok-secret-p05-never-leak";
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "p05-test-encryption-key-32bytes!";
  process.env["SESSION_SECRET"] = "p05-test-session-secret-key";
    grantStaff("u_admin", "super_admin", "admin-jwt");
});

afterEach(async () => {
  setWebhookTestFaultHooks({ onPersist: null, onProcess: null });
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetMetaStoreCache();
  await clearMetaStoreForTests();
  await clearWebhookReliabilityStoreForTests();
  for (const k of ENV_KEYS) {
    const val = savedEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("P05.1 — Security: fail-closed secrets, raw-byte HMAC, size limits, strict schema & tenant/asset binding", () => {
  it("fails closed with 503 and raises critical alert when endpoint secret is missing (zero cross-provider fallback)", async () => {
    const userId = uniqueId("u-nosecret");
    const slug = uniqueId("shop-ns").toLowerCase();
    await seedTenantWithStorefront({
      userId,
      slug,
      fbPageId: "pg_ns_1",
      igAccountId: "ig_ns_1",
      igAuthProvider: "instagram_login",
      waPhoneId: "wa_ns_1",
    });

    // 1) META_APP_SECRET unset while WHATSAPP_APP_SECRET + INSTAGRAM_APP_SECRET remain set -> MUST return 503!
    delete process.env["META_APP_SECRET"];
    const fbBody = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_ns_1",
          messaging: [
            { sender: { id: "buyer_1" }, recipient: { id: "pg_ns_1" }, message: { text: "Hi" } },
          ],
        },
      ],
    });
    const metaRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(fbBody, "whatsapp-secret-p05-never-leak"),
        },
        body: fbBody,
      }),
    );
    expect(metaRes.status).toBe(503);
    expect(((await metaRes.json()) as { code: string }).code).toBe("webhook_secret_missing");

    // 2) INSTAGRAM_APP_SECRET unset while META_APP_SECRET is set -> MUST return 503!
    process.env["META_APP_SECRET"] = "meta-secret-p05-never-leak";
    delete process.env["INSTAGRAM_APP_SECRET"];
    const igBody = JSON.stringify({ object: "instagram", entry: [{ id: "ig_ns_1", changes: [] }] });
    const igRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/instagram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(igBody, "meta-secret-p05-never-leak"),
        },
        body: igBody,
      }),
    );
    expect(igRes.status).toBe(503);

    // 3) WHATSAPP_APP_SECRET unset while META_APP_SECRET is set (without explicit opt-in) -> MUST return 503!
    process.env["INSTAGRAM_APP_SECRET"] = "instagram-secret-p05-never-leak";
    delete process.env["WHATSAPP_APP_SECRET"];
    const waBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "waba_wa_ns_1", changes: [] }],
    });
    const waRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(waBody, "meta-secret-p05-never-leak"),
        },
        body: waBody,
      }),
    );
    expect(waRes.status).toBe(503);

    const pending = await getPendingItemsForUser(userId);
    expect(pending.inquiries).toHaveLength(0);

    const metrics = await getWebhookReliabilityMetrics();
    expect(metrics.verificationRejectsByReason.missing_secret).toBe(3);
    expect(metrics.activeAlerts.some((a) => a.code === "missing_webhook_secret")).toBe(true);
  });

  it("rejects wrong app secret across all endpoints and honors app-scoped /app/:appId secret isolation", async () => {
    const userId = uniqueId("u-wrongsec");
    const slug = uniqueId("shop-ws").toLowerCase();
    await seedTenantWithStorefront({
      userId,
      slug,
      fbPageId: "pg_ws_1",
      igAccountId: "ig_ws_1",
      igAuthProvider: "instagram_login",
      waPhoneId: "wa_ws_1",
    });

    const fbBody = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_ws_1",
          messaging: [
            { sender: { id: "b1" }, recipient: { id: "pg_ws_1" }, message: { text: "test" } },
          ],
        },
      ],
    });
    // /meta signed with WHATSAPP_APP_SECRET -> 401
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/meta", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(fbBody, "whatsapp-secret-p05-never-leak"),
            },
            body: fbBody,
          }),
        )
      ).status,
    ).toBe(401);

    // /meta signed with INSTAGRAM_APP_SECRET -> 401
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/meta", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(fbBody, "instagram-secret-p05-never-leak"),
            },
            body: fbBody,
          }),
        )
      ).status,
    ).toBe(401);

    // /instagram signed with META_APP_SECRET -> 401
    const igBody = JSON.stringify({ object: "instagram", entry: [{ id: "ig_ws_1", changes: [] }] });
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/instagram", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(igBody, "meta-secret-p05-never-leak"),
            },
            body: igBody,
          }),
        )
      ).status,
    ).toBe(401);

    // /whatsapp signed with META_APP_SECRET -> 401
    const waBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: "waba_wa_ws_1", changes: [] }],
    });
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(waBody, "meta-secret-p05-never-leak"),
            },
            body: waBody,
          }),
        )
      ).status,
    ).toBe(401);

    // App-scoped route /api/webhooks/meta/app/98765432101 uses ONLY META_APP_SECRET_98765432101
    process.env["META_APP_SECRET_98765432101"] = "scoped-app-secret-only-987";
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/meta/app/98765432101", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(fbBody, "meta-secret-p05-never-leak"),
            },
            body: fbBody,
          }),
        )
      ).status,
    ).toBe(401);

    // Invalid non-numeric app_id rejected with 400
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/meta/app/not-numeric-id", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: fbBody,
          }),
        )
      ).status,
    ).toBe(400);

    // Signed with the scoped app secret passes verification (note pg_ws_1 bound to 111222333444555 so ignored cleanly!)
    const okScoped = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta/app/98765432101", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(fbBody, "scoped-app-secret-only-987"),
        },
        body: fbBody,
      }),
    );
    expect(okScoped.status).toBe(200);
    const okScopedJson = (await okScoped.json()) as { ingested: number; ignored: number };
    expect(okScopedJson.ingested).toBe(0);
    expect(okScopedJson.ignored).toBe(1);

    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(0);
  });

  it("rejects missing/malformed signatures, validates exact raw UTF-8 bytes, and rejects oversized or malformed payloads", async () => {
    expect(parseXHubSignature256(null).reason).toBe("missing_signature");
    expect(parseXHubSignature256("sha1=" + "a".repeat(40)).reason).toBe("malformed_signature");
    expect(parseXHubSignature256("sha256=deadbeef").reason).toBe("malformed_signature");
    expect(parseXHubSignature256("sha256=" + "z".repeat(64)).reason).toBe("malformed_signature");
    expect(parseXHubSignature256(`sha256=${"a".repeat(64)}, sha256=${"b".repeat(64)}`).reason).toBe(
      "malformed_signature",
    );

    const userId = uniqueId("u-raw");
    const slug = uniqueId("shop-raw").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, fbPageId: "pg_raw_1" });

    // Unsigned malformed JSON -> 401 (proves HMAC runs BEFORE JSON.parse!)
    const unsignedBadJson = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      }),
    );
    expect(unsignedBadJson.status).toBe(401);

    // Signed malformed JSON -> 400
    const badJsonRaw = "{not-valid-json";
    const signedBadJson = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(badJsonRaw, "meta-secret-p05-never-leak"),
        },
        body: badJsonRaw,
      }),
    );
    expect(signedBadJson.status).toBe(400);

    // Signed invalid schema (page object posted to /api/webhooks/instagram) -> 400
    const wrongObj = JSON.stringify({ object: "page", entry: [{ id: "pg_raw_1" }] });
    const badSchema = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/instagram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(wrongObj, "instagram-secret-p05-never-leak"),
        },
        body: wrongObj,
      }),
    );
    expect(badSchema.status).toBe(400);

    // Non-JSON Content-Type -> 415
    const badCt = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: { "content-type": "text/html" },
        body: "<html>bad</html>",
      }),
    );
    expect(badCt.status).toBe(415);

    // Oversized body (> 4096 configured bytes) -> 413 across endpoints
    process.env["WEBHOOK_MAX_BODY_BYTES"] = "4096";
    const huge = JSON.stringify({
      object: "page",
      entry: [{ id: "pg_raw_1", pad: "X".repeat(5000) }],
    });
    for (const ep of [
      "/api/webhooks/meta",
      "/api/webhooks/instagram",
      "/api/webhooks/whatsapp",
      "/api/webhooks/paystack",
      "/api/webhooks/tiktok",
    ]) {
      const res = await callApi(
        new Request(`https://selliboo.com.ng${ep}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: huge,
        }),
      );
      expect(res.status).toBe(413);
    }
    delete process.env["WEBHOOK_MAX_BODY_BYTES"];

    // Raw-byte UTF-8 exactness: re-serialized JSON with whitespace change fails HMAC, exact raw bytes pass
    const prettyUtf8 = `{\n  "object": "page",\n  "entry": [{\n    "id": "pg_raw_1",\n    "messaging": [{\n      "sender": { "id": "b_utf8", "name": "Chidinma ₦" },\n      "recipient": { "id": "pg_raw_1" },\n      "message": { "mid": "m_utf8_1", "text": "₦25,000 Ankara dress 👗" }\n    }]\n  }]\n}`;
    const compactUtf8 = JSON.stringify(JSON.parse(prettyUtf8));
    const sigCompact = signRaw(Buffer.from(compactUtf8, "utf8"), "meta-secret-p05-never-leak");
    const sigPretty = signRaw(Buffer.from(prettyUtf8, "utf8"), "meta-secret-p05-never-leak");

    // Signature of compact bytes fails on pretty bytes (proves raw byte check)
    expect(
      (
        await callApi(
          new Request("https://selliboo.com.ng/api/webhooks/meta", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": sigCompact,
            },
            body: prettyUtf8,
          }),
        )
      ).status,
    ).toBe(401);

    // Signature of exact pretty UTF-8 bytes succeeds
    const okPretty = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sigPretty,
        },
        body: prettyUtf8,
      }),
    );
    expect(okPretty.status).toBe(200);
    expect(((await okPretty.json()) as { ingested: number }).ingested).toBe(1);
  });

  it("blocks cross-tenant slug mismatches (403), forged recipient IDs, cross-mode IG injection, and fuzzy phone fallback", async () => {
    const userA = uniqueId("tenant-a");
    const userB = uniqueId("tenant-b");
    const slugA = uniqueId("alpha").toLowerCase();
    const slugB = uniqueId("beta").toLowerCase();

    await seedTenantWithStorefront({
      userId: userA,
      slug: slugA,
      fbPageId: "pg_alpha_1",
      igAccountId: "ig_alpha_direct",
      igAuthProvider: "instagram_login",
      waPhoneId: "wa_phone_alpha",
      waWabaId: "waba_alpha",
      waDisplayPhone: "+2348011112222",
    });
    await seedTenantWithStorefront({
      userId: userB,
      slug: slugB,
      fbPageId: "pg_beta_2",
      igAccountId: "ig_beta_meta",
      igAuthProvider: "meta",
      waPhoneId: "wa_phone_beta",
      waWabaId: "waba_beta",
      waDisplayPhone: "+2348033334444",
    });

    // 1) Tenant B's Page posted to Tenant A's /api/webhooks/meta/:slugA -> 403
    const crossFb = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_beta_2",
          messaging: [
            { sender: { id: "attacker" }, recipient: { id: "pg_beta_2" }, message: { text: "x" } },
          ],
        },
      ],
    });
    const resCrossFb = await callApi(
      new Request(`https://selliboo.com.ng/api/webhooks/meta/${slugA}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(crossFb, "meta-secret-p05-never-leak"),
        },
        body: crossFb,
      }),
    );
    expect(resCrossFb.status).toBe(403);
    const crossFbText = await resCrossFb.text();
    expect(crossFbText).not.toContain(slugB);
    expect(crossFbText).not.toContain(userB);

    // 2) Forged recipient.id inside Tenant A's entry on /:slugA -> 403
    const forgedRecip = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_alpha_1",
          messaging: [
            {
              sender: { id: "attacker" },
              recipient: { id: "pg_beta_2" },
              message: { text: "forged recipient" },
            },
          ],
        },
      ],
    });
    expect(
      (
        await callApi(
          new Request(`https://selliboo.com.ng/api/webhooks/meta/${slugA}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(forgedRecip, "meta-secret-p05-never-leak"),
            },
            body: forgedRecip,
          }),
        )
      ).status,
    ).toBe(403);

    // 3) Tenant B's WhatsApp phone_number_id posted to Tenant A's /api/webhooks/whatsapp/:slugA -> 403
    const crossWa = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_beta",
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  phone_number_id: "wa_phone_beta",
                  display_phone_number: "+2348033334444",
                },
                messages: [
                  {
                    id: "wamid.cross.1",
                    from: "2348099999999",
                    type: "text",
                    text: { body: "steal" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(
      (
        await callApi(
          new Request(`https://selliboo.com.ng/api/webhooks/whatsapp/${slugA}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-hub-signature-256": signRaw(crossWa, "whatsapp-secret-p05-never-leak"),
            },
            body: crossWa,
          }),
        )
      ).status,
    ).toBe(403);

    // 4) Unknown phone_number_id paired with Tenant A's display_phone_number on shared /whatsapp -> MUST NOT match Tenant A!
    const spoofedPhone = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_unknown",
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  phone_number_id: "wa_phone_rogue_999",
                  display_phone_number: "+2348011112222",
                },
                messages: [
                  {
                    id: "wamid.rogue.1",
                    from: "2348099999999",
                    type: "text",
                    text: { body: "spoof" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const rogueRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(spoofedPhone, "whatsapp-secret-p05-never-leak"),
        },
        body: spoofedPhone,
      }),
    );
    expect(rogueRes.status).toBe(200);
    expect(((await rogueRes.json()) as { ingested: number; ignored: number }).ingested).toBe(0);

    // 5) Direct IG account posted to /api/webhooks/meta (wrong endpoint/mode) -> ignored cleanly!
    const wrongModeIg = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: "ig_alpha_direct",
          messaging: [
            {
              sender: { id: "buyer_ig" },
              recipient: { id: "ig_alpha_direct" },
              message: { mid: "mid_wm_1", text: "cross mode" },
            },
          ],
        },
      ],
    });
    const wrongModeRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(wrongModeIg, "meta-secret-p05-never-leak"),
        },
        body: wrongModeIg,
      }),
    );
    expect(wrongModeRes.status).toBe(200);
    const wmJson = (await wrongModeRes.json()) as { ingested: number; ignored: number };
    expect(wmJson.ingested).toBe(0);
    expect(wmJson.ignored).toBe(1);

    // Zero business effects on either tenant
    expect((await getPendingItemsForUser(userA)).inquiries).toHaveLength(0);
    expect((await getPendingItemsForUser(userB)).inquiries).toHaveLength(0);

    const metrics = await getWebhookReliabilityMetrics();
    expect(metrics.verificationRejectsByReason.tenant_mismatch).toBe(3);
    expect(metrics.activeAlerts.some((a) => a.code === "tenant_mismatch_detected")).toBe(true);
  });
});

describe("P05.2 — Resilience: idempotency, concurrency, durability before 2xx, crash recovery, retry/DLQ & audited replay", () => {
  it("deduplicates repeated and concurrent identical events (both explicit ID and fallback fingerprint) to exactly one effect", async () => {
    const userId = uniqueId("u-idem");
    const slug = uniqueId("shop-idem").toLowerCase();
    await seedTenantWithStorefront({
      userId,
      slug,
      fbPageId: "pg_idem_p05",
      waPhoneId: "wa_idem_p05",
      waWabaId: "waba_idem_p05",
    });

    const waBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_idem_p05",
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  phone_number_id: "wa_idem_p05",
                  display_phone_number: "+2348012345678",
                },
                contacts: [{ wa_id: "2348055551111", profile: { name: "Ngozi" } }],
                messages: [
                  {
                    id: "wamid.concurrent.unique.1",
                    from: "2348055551111",
                    timestamp: "1733500000",
                    type: "text",
                    text: { body: "I want 1 pair of sandals" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const waSig = signRaw(waBody, "whatsapp-secret-p05-never-leak");

    // Fire 10 concurrent identical webhooks
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        callApi(
          new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": waSig },
            body: waBody,
          }),
        ).then(
          (r) => r.json() as Promise<{ ingested: number; duplicates: number; queued: number }>,
        ),
      ),
    );

    const totalQueued = responses.reduce((s, r) => s + r.queued, 0);
    const totalIngested = responses.reduce((s, r) => s + r.ingested, 0);
    const totalDuplicates = responses.reduce((s, r) => s + r.duplicates, 0);
    expect(totalQueued).toBe(1);
    expect(totalIngested).toBe(1);
    expect(totalDuplicates).toBe(9);

    // Event WITHOUT explicit mid uses canonical fallback fingerprint
    const fbNoId = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_idem_p05",
          time: 1733500123,
          messaging: [
            {
              sender: { id: "fb_buyer_noid", name: "Bola" },
              recipient: { id: "pg_idem_p05" },
              timestamp: 1733500123000,
              message: { text: "No message id provided" },
            },
          ],
        },
      ],
    });
    const fbSig = signRaw(fbNoId, "meta-secret-p05-never-leak");
    const first = (await (
      await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": fbSig },
          body: fbNoId,
        }),
      )
    ).json()) as { ingested: number; duplicates: number };
    const retry = (await (
      await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": fbSig },
          body: fbNoId,
        }),
      )
    ).json()) as { ingested: number; duplicates: number };
    expect(first.ingested).toBe(1);
    expect(retry.ingested).toBe(0);
    expect(retry.duplicates).toBe(1);

    const pending = await getPendingItemsForUser(userId);
    expect(pending.inquiries).toHaveLength(2); // 1 WA + 1 FB DM
  });

  it("never returns 2xx if durable persistence fails, and recovers cleanly on provider retry", async () => {
    const userId = uniqueId("u-dur");
    const slug = uniqueId("shop-dur").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, waPhoneId: "wa_dur_1", waWabaId: "waba_dur_1" });

    const waBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_dur_1",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "wa_dur_1" },
                messages: [
                  {
                    id: "wamid.dur.1",
                    from: "2348011223344",
                    type: "text",
                    text: { body: "Order #9" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = signRaw(waBody, "whatsapp-secret-p05-never-leak");

    // Inject persistence failure -> MUST return 500 (not 2xx) and roll back idempotency key!
    setWebhookTestFaultHooks({ onPersist: () => new Error("Simulated disk full") });
    const failRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sig },
        body: waBody,
      }),
    );
    expect(failRes.status).toBe(500);
    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(0);

    // Clear disk fault -> provider retry succeeds cleanly!
    setWebhookTestFaultHooks({ onPersist: null });
    const okRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": sig },
        body: waBody,
      }),
    );
    expect(okRes.status).toBe(200);
    expect(((await okRes.json()) as { ingested: number }).ingested).toBe(1);
    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(1);
  });

  it("supports async 202 acceptance and preserves per-conversation ordering", async () => {
    const userId = uniqueId("u-async");
    const slug = uniqueId("shop-async").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, fbPageId: "pg_async_1" });

    const body = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_async_1",
          messaging: [
            {
              sender: { id: "conv_buyer_1", name: "Damilola" },
              recipient: { id: "pg_async_1" },
              message: { mid: "mid_seq_1", text: "Message 1" },
            },
            {
              sender: { id: "conv_buyer_1", name: "Damilola" },
              recipient: { id: "pg_async_1" },
              message: { mid: "mid_seq_2", text: "Message 2" },
            },
            {
              sender: { id: "conv_buyer_1", name: "Damilola" },
              recipient: { id: "pg_async_1" },
              message: { mid: "mid_seq_3", text: "Message 3" },
            },
          ],
        },
      ],
    });
    const res = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-webhook-mode": "async",
          "x-hub-signature-256": signRaw(body, "meta-secret-p05-never-leak"),
        },
        body,
      }),
    );
    expect(res.status).toBe(202);
    const json = (await res.json()) as { accepted: number; jobIds: string[] };
    expect(json.accepted).toBe(3);

    // Wait for background drain tick
    await new Promise((r) => setTimeout(r, 120));
    await drainWebhookQueue({ jobIds: json.jobIds });

    const pending = await getPendingItemsForUser(userId);
    expect(pending.inquiries).toHaveLength(3);
    // addPendingInquiry unshifts, so newest (Message 3) is at index 0 -> strictly ordered 1 -> 2 -> 3
    expect(pending.inquiries.map((i) => i.body)).toEqual(["Message 3", "Message 2", "Message 1"]);
  });

  it("recovers jobs stranded by mid-flight worker crash without duplicating effects", async () => {
    const userId = uniqueId("u-crash");
    const slug = uniqueId("shop-crash").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, fbPageId: "pg_crash_1" });

    // Simulate process crash right after worker claims job lease
    setWebhookTestFaultHooks({ onProcess: () => "simulate_crash" });

    const body = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_crash_1",
          messaging: [
            {
              sender: { id: "buyer_crash", name: "Emeka" },
              recipient: { id: "pg_crash_1" },
              message: { mid: "mid_crash_1", text: "Crash recovery order" },
            },
          ],
        },
      ],
    });
    const res = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(body, "meta-secret-p05-never-leak"),
        },
        body,
      }),
    );
    // Durable receipt succeeded -> 200 returned, job sits in "processing" with lease
    expect(res.status).toBe(200);
    const { jobIds } = (await res.json()) as { jobIds: string[] };
    const jobId = jobIds[0]!;
    expect((await getRedactedWebhookQueueJob(jobId))?.status).toBe("processing");
    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(0);

    // Process restarts (fault cleared); reclaim after lease expiry (> 30s)
    setWebhookTestFaultHooks({ onProcess: null });
    const futureMs = Date.now() + 60_000;
    const rec = await recoverStuckWebhookJobs(futureMs);
    expect(rec.recoveredIds).toContain(jobId);

    const drained = await drainWebhookQueue({ nowMs: futureMs });
    expect(drained.completed).toBe(1);
    expect(drained.ingested).toBe(1);
    expect((await getRedactedWebhookQueueJob(jobId))?.status).toBe("completed");
    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(1);
  });

  it("retries with bounded exponential jitter, moves exhausted jobs to DLQ, blocks unauthenticated/non-admin replay, and audits Super Admin replay", async () => {
    // Verify jitter stays strictly within [raw*(1-0.25), raw*(1+0.25)]
    expect(
      computeWebhookRetryDelayMs({
        attempt: 1,
        baseMs: 1000,
        jitterRatio: 0.25,
        randomFn: () => 0,
      }),
    ).toBe(750);
    expect(
      computeWebhookRetryDelayMs({
        attempt: 1,
        baseMs: 1000,
        jitterRatio: 0.25,
        randomFn: () => 1,
      }),
    ).toBe(1250);
    expect(
      computeWebhookRetryDelayMs({
        attempt: 4,
        baseMs: 1000,
        maxMs: 5000,
        jitterRatio: 0.2,
        randomFn: () => 1,
      }),
    ).toBe(5000);

    const userId = uniqueId("u-dlq");
    const slug = uniqueId("shop-dlq").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, fbPageId: "pg_dlq_1" });

    // Force processor failure across all 5 attempts
    setWebhookTestFaultHooks({
      onProcess: () => new Error("Transient DB error with token=EAAGleakedSecret999"),
    });

    const body = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_dlq_1",
          messaging: [
            {
              sender: { id: "buyer_dlq", name: "Sade" },
              recipient: { id: "pg_dlq_1" },
              message: { mid: "mid_dlq_1", text: "VIP order please" },
            },
          ],
        },
      ],
    });
    const res = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(body, "meta-secret-p05-never-leak"),
        },
        body,
      }),
    );
    expect(res.status).toBe(200);
    const { jobIds } = (await res.json()) as { jobIds: string[] };
    const jobId = jobIds[0]!;
    expect((await getRedactedWebhookQueueJob(jobId))?.status).toBe("retry_scheduled");

    // Exhaust remaining 4 attempts -> dead_letter
    for (let i = 0; i < 4; i++) {
      await drainWebhookQueue({ jobIds: [jobId], ignoreNextAttemptAt: true, retryBaseMs: 1 });
    }
    const dlqJob = await getRedactedWebhookQueueJob(jobId);
    expect(dlqJob?.status).toBe("dead_letter");
    expect(dlqJob?.attempts).toBe(5);
    expect(dlqJob?.lastError).not.toContain("EAAGleakedSecret999");

    const preMetrics = await getWebhookReliabilityMetrics();
    expect(preMetrics.dlqDepth).toBe(1);
    expect(preMetrics.slo.dlqHealthy).toBe(false);
    expect(preMetrics.activeAlerts.some((a) => a.code === "dlq_non_empty")).toBe(true);

    // Unauthenticated payload replay MUST be refused (403)
    await insertUnverifiedWebhookJobForTest("whj_unauth_1");
    const unauthQueueReplay = await replayVerifiedWebhookJob({
      jobId: "whj_unauth_1",
      actorEmail: "admin@selliboo.com.ng",
    });
    expect(unauthQueueReplay.ok).toBe(false);
    expect(unauthQueueReplay.httpStatus).toBe(403);

    const badSigLog = await recordWebhookEvent({
      provider: "meta",
      eventType: "signature_error",
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: "Bad signature",
      rawPayload: "",
    });
    const unauthLogReplay = await replayWebhookEventById(badSigLog.id);
    expect(unauthLogReplay.ok).toBe(false);
    expect(unauthLogReplay.httpStatus).toBe(403);

    // Downstream recovers -> test RBAC on HTTP admin replay endpoint
    setWebhookTestFaultHooks({ onProcess: null });
    mockAdminAuthFetch({
      "user-jwt": { id: "u_regular", email: "merchant@example.com" },
      "admin-jwt": { id: "u_admin", email: "admin@selliboo.com.ng" },
    });

    // Non-admin rejected with 403
    const nonAdminRes = await callApi(
      new Request(`https://selliboo.com.ng/api/admin/webhooks/queue/${jobId}/replay`, {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt" },
      }),
    );
    expect(nonAdminRes.status).toBe(403);

    // Super Admin replays verified DLQ job -> 200 & creates strictly 1 inquiry
    const adminReplayRes = await callApi(
      new Request(`https://selliboo.com.ng/api/admin/webhooks/queue/${jobId}/replay`, {
        method: "POST",
        headers: { Authorization: "Bearer admin-jwt" },
      }),
    );
    expect(adminReplayRes.status).toBe(200);
    const replayJson = (await adminReplayRes.json()) as { ok: boolean; ingested: number };
    expect(replayJson.ok).toBe(true);
    expect(replayJson.ingested).toBe(1);
    expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(1);

    const replayedJob = await getRedactedWebhookQueueJob(jobId);
    expect(replayedJob?.status).toBe("completed");
    expect(replayedJob?.replayCount).toBe(1);
    expect(replayedJob?.lastReplayedBy).toBe("admin@selliboo.com.ng");

    // Replaying already completed job without force=true returns 409 (idempotent guard)
    const dupReplayRes = await callApi(
      new Request(`https://selliboo.com.ng/api/admin/webhooks/queue/${jobId}/replay`, {
        method: "POST",
        headers: { Authorization: "Bearer admin-jwt" },
      }),
    );
    expect(dupReplayRes.status).toBe(409);
  });

  it("encrypts raw payloads at rest, purges expired payloads (410 on replay), and erases tenant data on deletion", async () => {
    const userId = uniqueId("u-ret");
    const slug = uniqueId("shop-ret").toLowerCase();
    await seedTenantWithStorefront({ userId, slug, fbPageId: "pg_ret_1" });

    const secretBuyerMsg = "SUPER_PRIVATE_CUSTOMER_MESSAGE_CARD_9988";
    const body = JSON.stringify({
      object: "page",
      entry: [
        {
          id: "pg_ret_1",
          messaging: [
            {
              sender: { id: "buyer_ret", name: "Amina Secret" },
              recipient: { id: "pg_ret_1" },
              message: { mid: "mid_ret_1", text: secretBuyerMsg },
            },
          ],
        },
      ],
    });
    const res = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signRaw(body, "meta-secret-p05-never-leak"),
        },
        body,
      }),
    );
    const { jobIds } = (await res.json()) as { jobIds: string[] };
    const jobId = jobIds[0]!;

    // On-disk store MUST NOT contain plaintext customer message body (AES-256-GCM encrypted)
    const diskContents = await readFile(process.env["WEBHOOK_STORE_PATH"]!, "utf8");
    expect(diskContents).not.toContain(secretBuyerMsg);
    expect(diskContents).not.toContain("Amina Secret");

    // Purge past 7-day retention window -> encrypted payload removed, replay returns 410
    const purged = await purgeExpiredWebhookPayloads(Date.now() + 10 * 86_400_000);
    expect(purged.purgedRawPayloads).toBeGreaterThanOrEqual(1);
    const afterPurge = await getRedactedWebhookQueueJob(jobId);
    expect(afterPurge?.rawPayloadAvailable).toBe(false);
    expect(afterPurge?.rawPurgedAt).toBeTruthy();

    const replayPurged = await replayVerifiedWebhookJob({
      jobId,
      actorEmail: "admin@selliboo.com.ng",
      allowCompletedReprocess: true,
    });
    expect(replayPurged.ok).toBe(false);
    expect(replayPurged.httpStatus).toBe(410);

    // Tenant erasure removes jobs and idempotency keys completely
    const erased = await deleteTenantWebhookQueueData(userId);
    expect(erased.deletedJobs).toBe(1);
    expect(await getRedactedWebhookQueueJob(jobId)).toBeNull();
  });
});

describe("P05.3 — Live & load: multi-channel signed batch load, zero cross-tenant leakage, SLO & redacted audit", () => {
  it("processes 40 signed multi-channel events + duplicate retries across 2 isolated tenants within SLO and exposes strictly redacted audit views", async () => {
    const tenant1 = uniqueId("load-t1");
    const tenant2 = uniqueId("load-t2");
    const slug1 = uniqueId("loadone").toLowerCase();
    const slug2 = uniqueId("loadtwo").toLowerCase();

    await seedTenantWithStorefront({
      userId: tenant1,
      slug: slug1,
      fbPageId: "pg_load_1",
      igAccountId: "ig_meta_load_1",
      igAuthProvider: "meta",
      waPhoneId: "wa_load_1",
      waWabaId: "waba_load_1",
    });
    await seedTenantWithStorefront({
      userId: tenant2,
      slug: slug2,
      fbPageId: "pg_load_2",
      igAccountId: "ig_direct_load_2",
      igAuthProvider: "instagram_login",
      waPhoneId: "wa_load_2",
      waWabaId: "waba_load_2",
    });

    const requests: Request[] = [];

    // 10 FB Page DMs for Tenant 1 (+ 2 duplicates)
    for (let i = 0; i < 10; i++) {
      const p = JSON.stringify({
        object: "page",
        entry: [
          {
            id: "pg_load_1",
            messaging: [
              {
                sender: { id: `fb_b1_${i}`, name: `Buyer One ${i}` },
                recipient: { id: "pg_load_1" },
                message: {
                  mid: `mid_fb1_${i}`,
                  text: `SECRET_BUYER_TEXT_FB1_${i} contact buyer${i}@private.example`,
                },
              },
            ],
          },
        ],
      });
      const sig = signRaw(p, "meta-secret-p05-never-leak");
      requests.push(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": sig },
          body: p,
        }),
      );
      if (i < 2) {
        requests.push(
          new Request("https://selliboo.com.ng/api/webhooks/meta", {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": sig },
            body: p,
          }),
        );
      }
    }

    // 10 IG via Meta DMs for Tenant 1
    for (let i = 0; i < 10; i++) {
      const p = JSON.stringify({
        object: "instagram",
        entry: [
          {
            id: "ig_meta_load_1",
            messaging: [
              {
                sender: { id: `igm_b1_${i}`, username: `igshopper_${i}` },
                recipient: { id: "ig_meta_load_1" },
                message: { mid: `mid_igm1_${i}`, text: `SECRET_BUYER_TEXT_IGM1_${i}` },
              },
            ],
          },
        ],
      });
      requests.push(
        new Request(`https://selliboo.com.ng/api/webhooks/meta/${slug1}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": signRaw(p, "meta-secret-p05-never-leak"),
          },
          body: p,
        }),
      );
    }

    // 10 Direct IG DMs for Tenant 2 (+ 2 duplicates)
    for (let i = 0; i < 10; i++) {
      const p = JSON.stringify({
        object: "instagram",
        entry: [
          {
            id: "ig_direct_load_2",
            messaging: [
              {
                sender: { id: `igd_b2_${i}`, username: `directbuyer_${i}` },
                recipient: { id: "ig_direct_load_2" },
                message: { mid: `mid_igd2_${i}`, text: `SECRET_BUYER_TEXT_IGD2_${i}` },
              },
            ],
          },
        ],
      });
      const sig = signRaw(p, "instagram-secret-p05-never-leak");
      requests.push(
        new Request(`https://selliboo.com.ng/api/webhooks/instagram/${slug2}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": sig },
          body: p,
        }),
      );
      if (i < 2) {
        requests.push(
          new Request("https://selliboo.com.ng/api/webhooks/instagram", {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": sig },
            body: p,
          }),
        );
      }
    }

    // 10 WhatsApp Cloud API messages for Tenant 2 (+ 4 duplicates)
    for (let i = 0; i < 10; i++) {
      const p = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba_load_2",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: {
                    phone_number_id: "wa_load_2",
                    display_phone_number: "+2348077778888",
                  },
                  contacts: [
                    {
                      wa_id: `23480777788${String(i).padStart(2, "0")}`,
                      profile: { name: `WA Buyer ${i}` },
                    },
                  ],
                  messages: [
                    {
                      id: `wamid.load2.${i}`,
                      from: `23480777788${String(i).padStart(2, "0")}`,
                      timestamp: String(1733500000 + i),
                      type: "text",
                      text: { body: `SECRET_BUYER_TEXT_WA2_${i}` },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const sig = signRaw(p, "whatsapp-secret-p05-never-leak");
      requests.push(
        new Request(`https://selliboo.com.ng/api/webhooks/whatsapp/${slug2}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-hub-signature-256": sig },
          body: p,
        }),
      );
      if (i < 4) {
        requests.push(
          new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
            method: "POST",
            headers: { "content-type": "application/json", "x-hub-signature-256": sig },
            body: p,
          }),
        );
      }
    }

    const resList = await Promise.all(requests.map((r) => callApi(r)));
    expect(resList.every((r) => r.status === 200)).toBe(true);

    // Verify strict tenant isolation: Tenant 1 has exactly 20 (10 FB + 10 IG Meta), Tenant 2 has exactly 20 (10 IG Direct + 10 WA)
    const p1 = (await getPendingItemsForUser(tenant1)).inquiries;
    const p2 = (await getPendingItemsForUser(tenant2)).inquiries;
    expect(p1).toHaveLength(20);
    expect(p2).toHaveLength(20);
    expect(p1.every((i) => i.body.includes("_FB1_") || i.body.includes("_IGM1_"))).toBe(true);
    expect(p2.every((i) => i.body.includes("_IGD2_") || i.body.includes("_WA2_"))).toBe(true);

    // Query Super Admin SLO metrics, queue, and redacted webhook logs
    mockAdminAuthFetch({
      "admin-jwt": { id: "u_admin", email: "admin@selliboo.com.ng" },
    });

    const metricsRes = await callApi(
      new Request("https://selliboo.com.ng/api/admin/webhooks/metrics", {
        headers: { Authorization: "Bearer admin-jwt" },
      }),
    );
    expect(metricsRes.status).toBe(200);
    const metricsRaw = await metricsRes.text();
    const { metrics } = JSON.parse(metricsRaw) as {
      metrics: {
        receivedTotal: number;
        verifiedTotal: number;
        enqueuedTotal: number;
        completedTotal: number;
        duplicateTotal: number;
        duplicateRate: number;
        queueDepth: number;
        dlqDepth: number;
        latencyP95Ms: number;
        slo: { overallHealthy: boolean };
      };
    };
    expect(metrics.receivedTotal).toBe(48);
    expect(metrics.verifiedTotal).toBe(48);
    expect(metrics.enqueuedTotal).toBe(40);
    expect(metrics.completedTotal).toBe(40);
    expect(metrics.duplicateTotal).toBe(8);
    expect(metrics.duplicateRate).toBeGreaterThan(0.15);
    expect(metrics.queueDepth).toBe(0);
    expect(metrics.dlqDepth).toBe(0);
    expect(metrics.latencyP95Ms).toBeLessThanOrEqual(2_000);
    expect(metrics.slo.overallHealthy).toBe(true);

    const queueRes = await callApi(
      new Request("https://selliboo.com.ng/api/admin/webhooks/queue?pageSize=50", {
        headers: { Authorization: "Bearer admin-jwt" },
      }),
    );
    expect(queueRes.status).toBe(200);
    const queueRaw = await queueRes.text();

    const logsRes = await callApi(
      new Request("https://selliboo.com.ng/api/admin/webhooks?pageSize=50", {
        headers: { Authorization: "Bearer admin-jwt" },
      }),
    );
    expect(logsRes.status).toBe(200);
    const logsRaw = await logsRes.text();

    // Redaction proof: zero secrets, tokens, customer message text, emails, or full phone numbers across all admin views & stored event logs!
    for (const blob of [metricsRaw, queueRaw, logsRaw]) {
      expect(blob).not.toContain("never-leak");
      expect(blob).not.toContain("EAAG_secret");
      expect(blob).not.toContain("IGAA_secret");
      expect(blob).not.toContain("SECRET_BUYER_TEXT_");
      expect(blob).not.toContain("buyer0@private.example");
      expect(blob).not.toContain("2348077778800");
      expect(blob).not.toContain("encryptedPayload");
    }

    const storedLogs = await listWebhookEvents(50);
    expect(JSON.stringify(storedLogs)).not.toContain("SECRET_BUYER_TEXT_");

    // Unit redaction sanity check
    expect(
      redactPiiAndTokensFromText("Call +2348091234567 or email ada@shop.ng token=EAAGxyz123456"),
    ).not.toContain("2348091234567");
    expect(redactWebhookAuditPayload(JSON.stringify({ text: "My address is 12 Lekki" }))).toContain(
      "[REDACTED len=22]",
    );
  });

  it("acceptance: webhook survives server termination after acceptance and mid-flight crash with strictly one business effect", async () => {
    const userId = uniqueId("u-accept");
    const slug = uniqueId("shop-accept").toLowerCase();
    await seedTenantWithStorefront({
      userId,
      slug,
      waPhoneId: "wa_accept_1",
      waWabaId: "waba_accept_1",
    });
    process.env["CRON_SECRET"] = "accept-cron-secret";

    try {
      // 1) Accept WhatsApp webhook asynchronously (HTTP 202) — no detached setImmediate runs
      const waBody = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba_accept_1",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: {
                    phone_number_id: "wa_accept_1",
                    display_phone_number: "+2348099988877",
                  },
                  contacts: [{ wa_id: "2348012340000", profile: { name: "Ada Buyer" } }],
                  messages: [
                    {
                      id: "wamid.accept.001",
                      from: "2348012340000",
                      timestamp: "1733500100",
                      type: "text",
                      text: { body: "Please send me 2 bags urgently" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const sig = signRaw(waBody, "whatsapp-secret-p05-never-leak");
      const acceptRes = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-webhook-mode": "async",
            "x-hub-signature-256": sig,
          },
          body: waBody,
        }),
      );
      expect(acceptRes.status).toBe(202);
      const acceptJson = (await acceptRes.json()) as { accepted: number; jobIds: string[] };
      expect(acceptJson.accepted).toBe(1);

      // Even after an event-loop turn, detached execution does NOT run automatically; queue holds authority
      await new Promise((r) => setTimeout(r, 40));
      expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(0);

      // 2) Simulate cold restart (clear all in-memory caches) then simulate worker 1 crashing right after execution attempt 1
      resetWebhookReliabilityStoreCache();
      let attemptsSeen = 0;
      setWebhookTestFaultHooks({
        onProcess: () => {
          attemptsSeen++;
          if (attemptsSeen === 1) return "simulate_crash";
          return null;
        },
      });
      await drainWebhookQueue({
        workerId: "vercel-worker-crashed",
        leaseMs: 100,
      });
      // Stranded in processing, zero inquiries committed yet
      expect((await getPendingItemsForUser(userId)).inquiries).toHaveLength(0);

      // Wait for 100ms lease expiration, then restart processing via authenticated CRON_SECRET worker endpoint
      await new Promise((r) => setTimeout(r, 130));
      setWebhookTestFaultHooks({ onProcess: null });
      resetWebhookReliabilityStoreCache();

      const cronRes = await callApi(
        new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=50", {
          method: "GET",
          headers: { Authorization: "Bearer accept-cron-secret" },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = (await cronRes.json()) as {
        ok: boolean;
        recovered: { recoveredIds: string[] };
        drained: { processed: number; completed: number; ingested: number };
      };
      expect(cronJson.ok).toBe(true);
      expect(cronJson.recovered.recoveredIds).toEqual(acceptJson.jobIds);
      expect(cronJson.drained.completed).toBe(1);

      // 4) Re-triggering cron OR replaying duplicate webhook produces ZERO extra inquiries (strictly 1 effect)
      const secondCron = await callApi(
        new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=50", {
          method: "GET",
          headers: { Authorization: "Bearer accept-cron-secret" },
        }),
      );
      expect(secondCron.status).toBe(200);
      const replayReq = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": sig,
          },
          body: waBody,
        }),
      );
      expect(replayReq.status).toBe(200);
      const replayJson = (await replayReq.json()) as { duplicates: number; ingested: number };
      expect(replayJson.duplicates).toBe(1);
      expect(replayJson.ingested).toBe(0);

      const finalInquiries = (await getPendingItemsForUser(userId)).inquiries;
      expect(finalInquiries).toHaveLength(1);
      expect(finalInquiries[0]?.body).toBe("Please send me 2 bags urgently");

      // 5) Verify Super Admin diagnostics exposes all required metrics accurately
      grantStaff("u_admin_acc", "super_admin", "admin-accept");
      mockAdminAuthFetch({
        "admin-accept": { id: "u_admin_acc", email: "admin@selliboo.com.ng" },
      });
      const metricsRes = await callApi(
        new Request("https://selliboo.com.ng/api/admin/webhooks/metrics", {
          headers: { Authorization: "Bearer admin-accept" },
        }),
      );
      expect(metricsRes.status).toBe(200);
      const { metrics } = (await metricsRes.json()) as {
        metrics: {
          queueDepth: number;
          oldestPendingAgeMs: number;
          avgLatencyMs: number;
          latencyP95Ms: number;
          failedJobsCount: number;
          lastWorkerExecution?: {
            trigger: string;
            finishedAt: string;
            processed: number;
          };
        };
      };
      expect(metrics.queueDepth).toBe(0);
      expect(metrics.oldestPendingAgeMs).toBe(0);
      expect(metrics.avgLatencyMs).toBeGreaterThanOrEqual(0);
      expect(metrics.failedJobsCount).toBe(0);
      expect(metrics.lastWorkerExecution?.trigger).toBe("cron");
      expect(metrics.lastWorkerExecution?.finishedAt).toBeTruthy();
    } finally {
      delete process.env["CRON_SECRET"];
    }
  });

  it("acceptance: paystack payment webhook survives async restart and confirms strictly once via cron drain", async () => {
    const merchantId = uniqueId("u-pay-acc");
    const slug = uniqueId("shop-pay-acc").toLowerCase();
    await seedTenantWithStorefront({ userId: merchantId, slug });
    process.env["CRON_SECRET"] = "pay-accept-cron-secret";

    try {
      const ref = `OJA-ACC-${Date.now()}`;
      const fees = computeSharedFeeSplit(18000);
      const now = new Date().toISOString();
      const rec: PaymentRecord = {
        key: `ref:${ref}`,
        orderNumber: 2044,
        customerName: "Chidi Pay",
        customerPhone: "",
        customerEmail: "",
        channel: "Website · Paystack",
        itemsSummary: "1 × Linen Shirt",
        orderAmount: 18000,
        platformFee: fees.platformFee,
        providerFee: fees.providerFee,
        customerFeeShare: fees.customerFeeShare,
        sellerFeeShare: fees.sellerFeeShare,
        checkoutAmount: fees.checkoutAmount,
        netSettlement: fees.netSettlement,
        subaccountCode: "",
        reference: ref,
        paymentUrl: "",
        amountPaid: 0,
        status: "awaiting",
        paystackStatus: "pending",
        paystackChannel: "",
        receiptSent: false,
        receiptMessage: "",
        receiptChannel: "",
        nudgeDraft: "",
        settlementStatus: "pending",
        settlementBatchId: "",
        refundStatus: "none",
        refundAmount: 0,
        refundReference: "",
        refundReason: "",
        createdAt: now,
        updatedAt: now,
      };
      await updateTenantPaymentsWorkspace(merchantId, (ws) => ({
        ...ws,
        transactions: { ...ws.transactions, [rec.key]: rec },
      }));

      let paystackVerifyCalls = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        if (url.includes(`api.paystack.co/transaction/verify/${ref}`)) {
          paystackVerifyCalls++;
          return Response.json({
            status: true,
            data: {
              status: "success",
              reference: ref,
              amount: rec.checkoutAmount * 100,
              currency: "NGN",
              channel: "card",
              paid_at: new Date().toISOString(),
              metadata: {
                userId: merchantId,
                orderKey: rec.key,
                orderNumber: rec.orderNumber,
                orderAmount: rec.orderAmount,
              },
            },
          });
        }
        return Response.json({}, { status: 404 });
      }) as typeof fetch;

      const payload = JSON.stringify({
        event: "charge.success",
        data: { reference: ref, amount: rec.checkoutAmount * 100 },
      });
      const sig = crypto
        .createHmac("sha512", "paystack-secret-p05-never-leak")
        .update(payload)
        .digest("hex");

      const acceptRes = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/paystack", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-webhook-mode": "async",
            "x-paystack-signature": sig,
          },
          body: payload,
        }),
      );
      expect(acceptRes.status).toBe(202);
      const acceptJson = (await acceptRes.json()) as { accepted: number; jobIds: string[] };
      expect(acceptJson.accepted).toBe(1);
      expect(paystackVerifyCalls).toBe(0);
      expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]?.status).toBe(
        "awaiting",
      );

      // Simulate server restart and cron worker drain
      resetWebhookReliabilityStoreCache();
      const cronRes = await callApi(
        new Request("https://selliboo.com.ng/api/internal/webhooks/drain?limit=25", {
          method: "GET",
          headers: { Authorization: "Bearer pay-accept-cron-secret" },
        }),
      );
      expect(cronRes.status).toBe(200);
      const cronJson = (await cronRes.json()) as {
        ok: boolean;
        drained: { completed: number };
      };
      expect(cronJson.ok).toBe(true);
      expect(cronJson.drained.completed).toBe(1);
      expect(paystackVerifyCalls).toBe(1);

      const wsAfter = await getTenantPaymentsWorkspace(merchantId);
      expect(wsAfter.transactions[rec.key]?.status).toBe("confirmed");
      expect(wsAfter.transactions[rec.key]?.amountPaid).toBe(rec.checkoutAmount);

      // Duplicate Paystack delivery or second cron tick does NOT re-verify or duplicate confirmation
      const dupRes = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/paystack", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-paystack-signature": sig,
          },
          body: payload,
        }),
      );
      expect(dupRes.status).toBe(200);
      expect(paystackVerifyCalls).toBe(1);
    } finally {
      delete process.env["CRON_SECRET"];
      await deleteAllTenantData(merchantId);
    }
  });
});
