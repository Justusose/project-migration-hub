import crypto from "node:crypto";
import { getDocumentKeyRing } from "../../document-links.server";

export interface InboxMediaTokenPayload {
  u: string;
  m: string;
  exp: number;
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString("hex");

function resolveSigningSecret(): string {
  const dedicated = process.env["INBOX_MEDIA_SIGNING_SECRET"]?.trim();
  if (dedicated) return dedicated;
  try {
    const ring = getDocumentKeyRing();
    const active = ring.keys[ring.activeKeyId];
    if (active) return active;
  } catch {
    // Fall back to process-scoped ephemeral key in dev/test when document key ring is unset.
  }
  return (
    process.env["META_APP_SECRET"]?.trim() ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim() ||
    EPHEMERAL_FALLBACK_KEY
  );
}

/**
 * Mints a short-lived HMAC-signed token so Meta Graph API servers can fetch
 * private tenant inbox images/audio attachments for Instagram & Facebook DMs
 * without exposing merchant credentials or making private media permanently public.
 */
export function issueInboxMediaToken(params: {
  userId: string;
  mediaId: string;
  ttlSeconds?: number | undefined;
  nowMs?: number | undefined;
}): string {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.min(Math.max(params.ttlSeconds ?? 900, 60), 3600);
  const payload: InboxMediaTokenPayload = {
    u: params.userId,
    m: params.mediaId,
    exp: nowSec + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", resolveSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyInboxMediaToken(
  token: string,
  nowMs = Date.now(),
): { ok: true; payload: InboxMediaTokenPayload } | { ok: false; reason: "invalid" | "expired" } {
  const dot = token.indexOf(".");
  if (dot <= 0) return { ok: false, reason: "invalid" };
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!encoded || !sig) return { ok: false, reason: "invalid" };

  const expectedSig = crypto
    .createHmac("sha256", resolveSigningSecret())
    .update(encoded)
    .digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: "invalid" };
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<
      InboxMediaTokenPayload
    >;
    if (
      typeof parsed.u !== "string" ||
      !parsed.u.trim() ||
      typeof parsed.m !== "string" ||
      !parsed.m.trim() ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return { ok: false, reason: "invalid" };
    }
    if (Math.floor(nowMs / 1000) > parsed.exp) {
      return { ok: false, reason: "expired" };
    }
    return {
      ok: true,
      payload: { u: parsed.u, m: parsed.m, exp: parsed.exp },
    };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
