import { describe, expect, it, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import { encodeDocumentToken, verifyDocumentTokenString, type SigningKeyRing } from "@/lib/document-token";
import {
  checkDocumentAccess,
  createMemoryRevocationStore,
  hasActiveDocumentSigningKey,
  issueDocumentToken,
  revokeDocumentLinks,
  setRevocationStoreForTests,
} from "@/server/document-links.server";

const K1 = "a".repeat(64);
const K2 = "b".repeat(64);
const DAY = 86_400_000;

function useKeys(active: string, keys: Record<string, string>) {
  for (const k of Object.keys(process.env)) if (k.startsWith("DOCUMENT_SIGNING_KEY_")) delete process.env[k];
  for (const [id, v] of Object.entries(keys)) process.env[`DOCUMENT_SIGNING_KEY_${id.toUpperCase()}`] = v;
  process.env["DOCUMENT_SIGNING_ACTIVE_KEY_ID"] = active;
}

beforeEach(() => {
  useKeys("k1", { k1: K1 });
  setRevocationStoreForTests(createMemoryRevocationStore());
});

const base = { userId: "merchant-1", key: "ord:abc", orderNumber: 7 };

describe("shared document links", () => {
  it("a valid link opens only its own document type", async () => {
    const tok = issueDocumentToken({ ...base, type: "invoice" });
    const ok = await checkDocumentAccess(tok, "invoice");
    expect(ok.ok && ok.token.u).toBe("merchant-1");
    expect(ok.ok && ok.allowedTypes).toEqual(["invoice"]);
    expect(await checkDocumentAccess(tok, "receipt")).toEqual({ ok: false, reason: "wrong_type" });
  });

  it("rejects an expired link", async () => {
    const tok = issueDocumentToken({ ...base, type: "invoice", ttlDays: 1, nowMs: Date.now() - 2 * DAY });
    expect(await checkDocumentAccess(tok, "invoice")).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a revoked link but accepts one issued after revocation", async () => {
    const old = issueDocumentToken({ ...base, type: "invoice", nowMs: Date.now() - 5000 });
    const at = await revokeDocumentLinks({ userId: base.userId, documentKey: base.key, documentType: "all", reason: "t", revokedBy: base.userId });
    expect(await checkDocumentAccess(old, "invoice")).toEqual({ ok: false, reason: "revoked" });
    const fresh = issueDocumentToken({ ...base, type: "invoice", nowMs: at + 1000 });
    expect((await checkDocumentAccess(fresh, "invoice")).ok).toBe(true);
  });

  it("rejects a modified payload or signature", async () => {
    const tok = issueDocumentToken({ ...base, type: "invoice" });
    const [v, kid, body, sig] = tok.split(".") as [string, string, string, string];
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...p, u: "merchant-2" })).toString("base64url");
    expect((await checkDocumentAccess(`${v}.${kid}.${forged}.${sig}`, null)).ok).toBe(false);
    expect((await checkDocumentAccess(`${v}.${kid}.${body}.${sig.slice(0, -2)}xx`, null)).ok).toBe(false);
    const asReceipt = Buffer.from(JSON.stringify({ ...p, t: "receipt" })).toString("base64url");
    expect((await checkDocumentAccess(`${v}.${kid}.${asReceipt}.${sig}`, "receipt")).ok).toBe(false);
  });

  it("keeps old-key links working after rotation, and rejects them once the key is removed", async () => {
    const tok = issueDocumentToken({ ...base, type: "receipt" });
    useKeys("k2", { k1: K1, k2: K2 });
    expect((await checkDocumentAccess(tok, "receipt")).ok).toBe(true);
    expect(issueDocumentToken({ ...base, type: "receipt" }).startsWith("v2.k2.")).toBe(true);
    useKeys("k2", { k2: K2 });
    expect(await checkDocumentAccess(tok, "receipt")).toEqual({ ok: false, reason: "unknown_key" });
  });

  it("legacy links without expiry are rejected after the transition window", () => {
    const secret = "legacy-secret";
    const body = Buffer.from(JSON.stringify({ u: "m", k: "x" })).toString("base64url");
    const legacy = `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
    const ring: SigningKeyRing = { activeKeyId: "k1", keys: { k1: K1 } };
    const now = Date.parse("2026-12-20T00:00:00Z");
    expect(verifyDocumentTokenString(legacy, { ring, nowMs: now, legacySecret: secret, legacyUntilMs: now + DAY }).ok).toBe(true);
    expect(verifyDocumentTokenString(legacy, { ring, nowMs: now + 2 * DAY, legacySecret: secret, legacyUntilMs: now + DAY })).toEqual({ ok: false, reason: "legacy_retired" });
  });

  it("a key id swap invalidates the signature", () => {
    const ring: SigningKeyRing = { activeKeyId: "k1", keys: { k1: K1, k2: K1 } };
    const tok = encodeDocumentToken(ring, { lid: "abcdefgh", u: "m", k: "x", t: "invoice", iat: 1, exp: 9e9 });
    const swapped = tok.replace("v2.k1.", "v2.k2.");
    expect(verifyDocumentTokenString(swapped, { ring, nowMs: Date.now() }).ok).toBe(false);
  });

  it("reports whether an active signing key is configured outside test mode", () => {
    const prevVitest = process.env["VITEST"];
    try {
      delete process.env["VITEST"];
      expect(hasActiveDocumentSigningKey()).toBe(true);
      useKeys("k1", {});
      expect(hasActiveDocumentSigningKey()).toBe(false);
    } finally {
      if (prevVitest === undefined) delete process.env["VITEST"];
      else process.env["VITEST"] = prevVitest;
    }
  });
});
