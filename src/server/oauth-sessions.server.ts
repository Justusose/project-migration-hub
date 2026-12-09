import crypto from "node:crypto";
import { getPgAdminClient } from "./postgres-db.server";

/**
 * Distributed, single-use OAuth session registry backed by PostgreSQL.
 * Every server instance shares the same rows, and consumption is one atomic
 * UPDATE ... WHERE consumed_at IS NULL, so a state can succeed exactly once.
 */
export interface OAuthSessionRecord {
  nonce: string;
  userId: string;
  channel: string;
  stateDigest: string;
  encryptedPkceVerifier: string | null;
  expiresAt: number;
}

export interface OAuthSessionStore {
  create(record: OAuthSessionRecord): Promise<void>;
  /** Returns the stored encrypted verifier on success, or null if unusable. */
  consume(params: {
    nonce: string;
    userId: string;
    channel: string;
    stateDigest: string;
  }): Promise<{ encryptedPkceVerifier: string | null } | null>;
}

export class OAuthSessionStoreUnavailableError extends Error {
  constructor(message = "OAuth session store is unavailable.") {
    super(message);
    this.name = "OAuthSessionStoreUnavailableError";
  }
}

export function digestOAuthState(encodedState: string): string {
  return crypto.createHash("sha256").update(encodedState).digest("hex");
}

const postgresStore: OAuthSessionStore = {
  async create(record) {
    const client = getPgAdminClient();
    if (!client) throw new OAuthSessionStoreUnavailableError();
    const { error } = await client.from("oauth_sessions" as never).insert({
      nonce: record.nonce,
      user_id: record.userId,
      channel: record.channel,
      state_digest: record.stateDigest,
      encrypted_pkce_verifier: record.encryptedPkceVerifier,
      expires_at: new Date(record.expiresAt).toISOString(),
    } as never);
    if (error) throw new OAuthSessionStoreUnavailableError(error.message);
  },
  async consume(params) {
    const client = getPgAdminClient();
    if (!client) throw new OAuthSessionStoreUnavailableError();
    const { data, error } = await client.rpc("selliboo_consume_oauth_session" as never, {
      p_nonce: params.nonce,
      p_user_id: params.userId,
      p_channel: params.channel,
      p_state_digest: params.stateDigest,
    } as never);
    if (error) throw new OAuthSessionStoreUnavailableError(error.message);
    const rows = (Array.isArray(data) ? data : []) as Array<{
      encrypted_pkce_verifier: string | null;
    }>;
    const row = rows[0];
    return row ? { encryptedPkceVerifier: row.encrypted_pkce_verifier ?? null } : null;
  },
};

/** Shared in-memory store for tests: models one database seen by every instance. */
export function createMemoryOAuthSessionStore(): OAuthSessionStore & { clear(): void } {
  const rows = new Map<string, OAuthSessionRecord & { consumedAt: number | null }>();
  return {
    clear: () => rows.clear(),
    async create(record) {
      if (rows.has(record.nonce)) throw new Error("duplicate nonce");
      rows.set(record.nonce, { ...record, consumedAt: null });
    },
    async consume(p) {
      const row = rows.get(p.nonce);
      if (
        !row ||
        row.consumedAt !== null ||
        row.userId !== p.userId ||
        row.channel !== p.channel ||
        row.stateDigest !== p.stateDigest ||
        row.expiresAt <= Date.now()
      ) {
        return null;
      }
      row.consumedAt = Date.now();
      return { encryptedPkceVerifier: row.encryptedPkceVerifier };
    },
  };
}

let activeStore: OAuthSessionStore = postgresStore;

export function getOAuthSessionStore(): OAuthSessionStore {
  return activeStore;
}

export function setOAuthSessionStoreForTests(store: OAuthSessionStore | null): void {
  activeStore = store ?? postgresStore;
}
