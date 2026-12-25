import crypto from "node:crypto";
import { getPgAdminClient } from "./postgres-db.server";
import {
  DOCUMENT_LINK_TTL_DAYS,
  encodeDocumentToken,
  isRevoked,
  keyRingFromEnv,
  verifyDocumentTokenString,
  type DocumentTokenFailure,
  type DocumentType,
  type RevocationRow,
  type SigningKeyRing,
  type VerifiedDocumentToken,
} from "@/lib/document-token";

/**
 * Shared invoice/receipt links: signed, expiring, type-bound and revocable.
 * Revocations live in public.document_link_revocations; verification fails
 * closed when that table cannot be read.
 */
export class DocumentLinksUnavailableError extends Error {
  constructor(message = "Document link service is unavailable.") {
    super(message);
    this.name = "DocumentLinksUnavailableError";
  }
}

const TEST_RING: SigningKeyRing = { activeKeyId: "test", keys: { test: "t".repeat(64) } };

function isVitest(): boolean {
  return Boolean(process.env["VITEST"]);
}

export function getDocumentKeyRing(): SigningKeyRing {
  const ring = keyRingFromEnv(process.env);
  if (ring.keys[ring.activeKeyId]) return ring;
  if (isVitest()) return { ...TEST_RING, keys: { ...TEST_RING.keys, ...ring.keys } };
  throw new DocumentLinksUnavailableError("No active document signing key is configured.");
}

export function hasActiveDocumentSigningKey(): boolean {
  const ring = keyRingFromEnv(process.env);
  return Boolean(ring.keys[ring.activeKeyId]) || isVitest();
}

/** Secret that signed pre-expiry (v1) links, accepted only during the transition window. */
function legacyConfig(): { legacySecret: string | null; legacyUntilMs: number | null } {
  const secret =
    process.env["DOCUMENT_SIGNING_SECRET"]?.trim() ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim() ||
    null;
  const until = Date.parse(process.env["DOCUMENT_LEGACY_LINKS_UNTIL"]?.trim() || "2026-12-24T00:00:00Z");
  return { legacySecret: secret, legacyUntilMs: Number.isFinite(until) ? until : null };
}

export function issueDocumentToken(params: {
  userId: string;
  key: string;
  type: DocumentType;
  orderNumber?: number | undefined;
  ttlDays?: number | undefined;
  nowMs?: number | undefined;
}): string {
  const now = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttlDays = Math.min(Math.max(params.ttlDays ?? DOCUMENT_LINK_TTL_DAYS[params.type], 1), 365);
  return encodeDocumentToken(getDocumentKeyRing(), {
    lid: crypto.randomBytes(12).toString("base64url"),
    u: params.userId,
    k: params.key,
    t: params.type,
    ...(params.orderNumber !== undefined ? { n: params.orderNumber } : {}),
    iat: now,
    exp: now + ttlDays * 86400,
  });
}

/** Re-issue a token we just created for another document type (same document). */
export function retypeDocumentToken(token: string, type: DocumentType): string {
  const res = verifyDocumentTokenString(token, { ring: getDocumentKeyRing(), nowMs: Date.now() });
  if (!res.ok || res.token.version !== 2) return token;
  if (res.token.t === type) return token;
  return issueDocumentToken({
    userId: res.token.u,
    key: res.token.k,
    type,
    ...(res.token.n !== undefined ? { orderNumber: res.token.n } : {}),
  });
}

export interface RevocationStore {
  list(userId: string, documentKey: string): Promise<RevocationRow[]>;
  add(row: {
    userId: string;
    documentKey: string;
    documentType: "all" | DocumentType;
    linkId?: string | undefined;
    revokedBefore?: string | undefined;
    reason: string;
    revokedBy: string;
  }): Promise<void>;
}

const pgStore: RevocationStore = {
  async list(userId, documentKey) {
    const client = getPgAdminClient();
    if (!client) throw new DocumentLinksUnavailableError();
    const { data, error } = await client
      .from("document_link_revocations" as never)
      .select("document_type, link_id, revoked_before")
      .eq("user_id" as never, userId as never)
      .eq("document_key" as never, documentKey as never)
      .limit(500);
    if (error) throw new DocumentLinksUnavailableError(error.message);
    return (data ?? []) as unknown as RevocationRow[];
  },
  async add(row) {
    const client = getPgAdminClient();
    if (!client) throw new DocumentLinksUnavailableError();
    const { error } = await client.from("document_link_revocations" as never).insert({
      user_id: row.userId,
      document_key: row.documentKey,
      document_type: row.documentType,
      link_id: row.linkId ?? null,
      revoked_before: row.revokedBefore ?? null,
      reason: row.reason.slice(0, 500),
      revoked_by: row.revokedBy,
    } as never);
    if (error) throw new DocumentLinksUnavailableError(error.message);
  },
};

export function createMemoryRevocationStore(): RevocationStore & { rows: Array<RevocationRow & { userId: string; documentKey: string }> } {
  const rows: Array<RevocationRow & { userId: string; documentKey: string }> = [];
  return {
    rows,
    async list(userId, documentKey) {
      return rows.filter((r) => r.userId === userId && r.documentKey === documentKey);
    },
    async add(r) {
      rows.push({
        userId: r.userId,
        documentKey: r.documentKey,
        document_type: r.documentType,
        link_id: r.linkId ?? null,
        revoked_before: r.revokedBefore ?? null,
      });
    },
  };
}

let storeOverride: RevocationStore | null = null;
let memoryDefault: RevocationStore | null = null;
export function setRevocationStoreForTests(store: RevocationStore | null): void {
  storeOverride = store;
}
export function getRevocationStore(): RevocationStore {
  if (storeOverride) return storeOverride;
  if (isVitest()) return (memoryDefault ??= createMemoryRevocationStore());
  return pgStore;
}

export type DocumentAccessResult =
  | { ok: true; token: VerifiedDocumentToken; allowedTypes: DocumentType[] }
  | { ok: false; reason: DocumentTokenFailure | "revoked" | "wrong_type" };

/**
 * Full public check: signature, key, expiry, legacy window, type binding and
 * revocation. Throws DocumentLinksUnavailableError when revocations can't be read.
 */
export async function checkDocumentAccess(
  rawToken: string,
  requestedType: DocumentType | null,
  nowMs = Date.now(),
): Promise<DocumentAccessResult> {
  const res = verifyDocumentTokenString(rawToken, {
    ring: getDocumentKeyRing(),
    nowMs,
    ...legacyConfig(),
  });
  if (!res.ok) return res;
  const tok = res.token;
  const rows = await getRevocationStore().list(tok.u, tok.k);
  if (tok.version === 2) {
    if (isRevoked(tok, rows)) return { ok: false, reason: "revoked" };
    if (requestedType && requestedType !== tok.t) return { ok: false, reason: "wrong_type" };
    return { ok: true, token: tok, allowedTypes: [tok.t] };
  }
  // Legacy links: any "revoke all" row for the document cancels them.
  if (rows.some((r) => r.revoked_before)) return { ok: false, reason: "revoked" };
  return { ok: true, token: tok, allowedTypes: ["invoice", "receipt"] };
}

/** Peek at a token's merchant/document without access checks (owner bypass path). */
export function peekDocumentToken(rawToken: string): VerifiedDocumentToken | null {
  try {
    const ring = getDocumentKeyRing();
    const res = verifyDocumentTokenString(rawToken, {
      ring,
      nowMs: Date.now(),
      ignoreTime: true,
      ...legacyConfig(),
      legacyUntilMs: Number.MAX_SAFE_INTEGER,
    });
    return res.ok ? res.token : null;
  } catch {
    return null;
  }
}

/** Cancel every link for a document (optionally one type) issued before now. */
export async function revokeDocumentLinks(params: {
  userId: string;
  documentKey: string;
  documentType: "all" | DocumentType;
  reason: string;
  revokedBy: string;
  nowMs?: number | undefined;
}): Promise<number> {
  const nowMs = params.nowMs ?? Date.now();
  const before = new Date(nowMs).toISOString();
  await getRevocationStore().add({
    userId: params.userId,
    documentKey: params.documentKey,
    documentType: params.documentType,
    revokedBefore: before,
    reason: params.reason,
    revokedBy: params.revokedBy,
  });
  return nowMs;
}

export const DOCUMENT_PRIVATE_HEADERS: Record<string, string> = {
  "cache-control": "no-store, private, max-age=0",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};
