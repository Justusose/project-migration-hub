/**
 * Pure (runtime-agnostic) encode/verify for shared invoice & receipt links.
 * v2 format: `v2.<keyId>.<base64url payload>.<base64url HMAC-SHA256>`.
 * The signature covers `v2.<keyId>.<payload>` so the key id cannot be swapped.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type DocumentType = "invoice" | "receipt";
export const DOCUMENT_TYPES: readonly DocumentType[] = ["invoice", "receipt"];

/** Default lifetimes for a shared link. */
export const DOCUMENT_LINK_TTL_DAYS: Record<DocumentType, number> = { invoice: 30, receipt: 180 };

export interface DocumentTokenPayload {
  /** link id, unique per issued link (individually revocable) */
  lid: string;
  /** merchant user id */
  u: string;
  /** document key (payment key or `ord:<id>`) */
  k: string;
  /** permitted document type */
  t: DocumentType;
  /** order number, optional */
  n?: number | undefined;
  /** issued at, epoch seconds */
  iat: number;
  /** expires at, epoch seconds */
  exp: number;
}

export type VerifiedDocumentToken =
  | (DocumentTokenPayload & { version: 2; keyId: string })
  | { version: 1; u: string; k: string; n?: number | undefined; t: "any" };

export type DocumentTokenFailure =
  | "malformed"
  | "bad_signature"
  | "unknown_key"
  | "expired"
  | "not_yet_valid"
  | "legacy_retired";

export interface SigningKeyRing {
  activeKeyId: string;
  keys: Record<string, string>;
}

function sign(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function encodeDocumentToken(ring: SigningKeyRing, payload: DocumentTokenPayload): string {
  const secret = ring.keys[ring.activeKeyId];
  if (!secret) throw new Error("Active document signing key is not configured.");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const head = `v2.${ring.activeKeyId}.${body}`;
  return `${head}.${sign(secret, head)}`;
}

export interface VerifyOptions {
  ring: SigningKeyRing;
  nowMs: number;
  /** Legacy (v1, no expiry) links accepted until this time; null = never. */
  legacySecret?: string | null | undefined;
  legacyUntilMs?: number | null | undefined;
  /** Skip iat/exp checks (owner access only). */
  ignoreTime?: boolean | undefined;
}

export function verifyDocumentTokenString(
  token: string,
  opts: VerifyOptions,
): { ok: true; token: VerifiedDocumentToken } | { ok: false; reason: DocumentTokenFailure } {
  const clean = token.trim();
  if (clean.length === 0 || clean.length > 2048) return { ok: false, reason: "malformed" };

  if (clean.startsWith("v2.")) {
    const parts = clean.split(".");
    if (parts.length !== 4) return { ok: false, reason: "malformed" };
    const [, keyId, body, sig] = parts as [string, string, string, string];
    const secret = opts.ring.keys[keyId];
    if (!secret) return { ok: false, reason: "unknown_key" };
    if (!safeEqual(sig, sign(secret, `v2.${keyId}.${body}`))) {
      return { ok: false, reason: "bad_signature" };
    }
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
    } catch {
      return { ok: false, reason: "malformed" };
    }
    const t = p["t"];
    if (
      typeof p["lid"] !== "string" ||
      typeof p["u"] !== "string" ||
      !p["u"] ||
      typeof p["k"] !== "string" ||
      !p["k"] ||
      (t !== "invoice" && t !== "receipt") ||
      typeof p["iat"] !== "number" ||
      typeof p["exp"] !== "number"
    ) {
      return { ok: false, reason: "malformed" };
    }
    const nowS = Math.floor(opts.nowMs / 1000);
    if (!opts.ignoreTime) {
      if (p["iat"] > nowS + 300) return { ok: false, reason: "not_yet_valid" };
      if (p["exp"] <= nowS) return { ok: false, reason: "expired" };
    }
    const n = p["n"];
    return {
      ok: true,
      token: {
        version: 2,
        keyId,
        lid: p["lid"],
        u: p["u"],
        k: p["k"],
        t,
        iat: p["iat"],
        exp: p["exp"],
        ...(typeof n === "number" && Number.isFinite(n) ? { n } : {}),
      },
    };
  }

  // Legacy v1: `<payload>.<sig>` with no expiry. Only during the transition window.
  const dot = clean.indexOf(".");
  if (dot <= 0 || dot >= clean.length - 1 || clean.indexOf(".", dot + 1) !== -1) {
    return { ok: false, reason: "malformed" };
  }
  if (!opts.legacySecret || opts.legacyUntilMs == null || opts.nowMs >= opts.legacyUntilMs) {
    return { ok: false, reason: "legacy_retired" };
  }
  const body = clean.slice(0, dot);
  if (!safeEqual(clean.slice(dot + 1), sign(opts.legacySecret, body))) {
    return { ok: false, reason: "bad_signature" };
  }
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof p["u"] !== "string" || !p["u"] || typeof p["k"] !== "string" || !p["k"]) {
      return { ok: false, reason: "malformed" };
    }
    const n = p["n"];
    return {
      ok: true,
      token: {
        version: 1,
        u: p["u"],
        k: p["k"],
        t: "any",
        ...(typeof n === "number" && Number.isFinite(n) ? { n } : {}),
      },
    };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

export interface RevocationRow {
  document_type: "all" | DocumentType;
  link_id: string | null;
  revoked_before: string | null;
}

/** True when any revocation row cancels this v2 link. */
export function isRevoked(tok: DocumentTokenPayload, rows: RevocationRow[]): boolean {
  return rows.some((r) => {
    if (r.document_type !== "all" && r.document_type !== tok.t) return false;
    if (r.link_id && r.link_id === tok.lid) return true;
    if (r.revoked_before) {
      const before = Date.parse(r.revoked_before);
      return Number.isFinite(before) && tok.iat * 1000 < before;
    }
    return false;
  });
}

/** Build the key ring from env: DOCUMENT_SIGNING_KEY_<ID> + DOCUMENT_SIGNING_ACTIVE_KEY_ID (default k1). */
export function keyRingFromEnv(env: Record<string, string | undefined>): SigningKeyRing {
  const keys: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const m = /^DOCUMENT_SIGNING_KEY_([A-Z0-9]{1,16})$/.exec(name);
    if (m?.[1] && value && value.trim().length >= 32) keys[m[1].toLowerCase()] = value.trim();
  }
  const activeKeyId = (env["DOCUMENT_SIGNING_ACTIVE_KEY_ID"] || "k1").trim().toLowerCase();
  return { activeKeyId, keys };
}
