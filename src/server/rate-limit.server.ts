/**
 * Distributed rate limiting: every check is one atomic PostgreSQL increment
 * (`selliboo_rate_limit_hit`), so all application instances share one counter.
 */
import { getPgAdminClient } from "./postgres-db.server";
import {
  MERCHANT_LIMIT_PERIODS,
  merchantLimitKey,
  merchantLimitsFor,
  type MerchantLimit,
  PROVIDER_BUDGETS,
  aiDailyQuotaFor,
  providerForUrl,
  rateLimitPolicyFor,
  retryAfterSeconds,
  type RateLimitPolicy,
  type RateLimitRule,
} from "@/lib/rate-limit-policy";

export interface HitResult {
  allowed: boolean;
  hits: number;
  resetAt: number;
}

export interface RateLimitStore {
  hit(key: string, limit: number, windowSeconds: number, cost?: number): Promise<HitResult>;
  recordBlock?(row: BlockRow): Promise<void>;
}

export interface BlockRow {
  policy: string;
  scope: string;
  subject: string;
  path: string;
  ip_address: string;
  hits: number;
  limit_value: number;
}

export class RateLimitUnavailableError extends Error {}

const pgStore: RateLimitStore = {
  async hit(key, limit, windowSeconds, cost = 1) {
    const admin = getPgAdminClient();
    if (!admin) throw new RateLimitUnavailableError("no admin client");
    const { data, error } = await admin.rpc("selliboo_rate_limit_hit" as never, {
      p_key: key,
      p_limit: limit,
      p_window_seconds: windowSeconds,
      p_cost: cost,
    } as never);
    const row = (Array.isArray(data) ? data[0] : data) as
      | { allowed: boolean; hits: number; reset_at: string }
      | null;
    if (error || !row) throw new RateLimitUnavailableError(error?.message ?? "empty reply");
    return { allowed: row.allowed, hits: row.hits, resetAt: Date.parse(row.reset_at) };
  },
  async recordBlock(row) {
    const admin = getPgAdminClient();
    await admin?.from("rate_limit_blocks" as never).insert(row as never);
  },
};

const defaultStore: RateLimitStore =
  typeof process !== "undefined" && process.env["VITEST"] === "true"
    ? { hit: async () => ({ allowed: true, hits: 0, resetAt: Date.now() }) } // tests opt in via setRateLimitStoreForTests
    : pgStore;
let store: RateLimitStore = defaultStore;
export function setRateLimitStoreForTests(s: RateLimitStore | null) {
  store = s ?? defaultStore;
}

/** In-memory store for tests only; shared object stands in for the shared database. */
export function createMemoryRateLimitStore(now: () => number = Date.now): RateLimitStore & {
  blocks: BlockRow[];
} {
  const counters = new Map<string, number>();
  const blocks: BlockRow[] = [];
  return {
    blocks,
    async hit(key, limit, windowSeconds, cost = 1) {
      const start = Math.floor(now() / 1000 / windowSeconds) * windowSeconds;
      const k = `${key}@${start}`;
      const hits = (counters.get(k) ?? 0) + cost;
      counters.set(k, hits);
      return { allowed: hits <= limit, hits, resetAt: (start + windowSeconds) * 1000 };
    },
    async recordBlock(row) {
      blocks.push(row);
    },
  };
}

export function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/** Subject from the bearer token's `sub` (keying only; handlers still verify the token). */
export function bearerSubject(request: Request): string | null {
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
    return typeof json.sub === "string" && /^[0-9a-f-]{36}$/i.test(json.sub) ? json.sub : null;
  } catch {
    return null;
  }
}

export function rateLimitedResponse(params: {
  policy: string;
  limit: number;
  resetAt: number;
  message?: string;
}): Response {
  const retry = retryAfterSeconds(params.resetAt, Date.now());
  return new Response(
    JSON.stringify({
      error: params.message ?? `Too many requests. Please try again in ${retry} seconds.`,
      code: "RATE_LIMITED",
      policy: params.policy,
      retryAfterSeconds: retry,
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(retry),
        "ratelimit-limit": String(params.limit),
        "ratelimit-remaining": "0",
        "ratelimit-reset": String(retry),
      },
    },
  );
}

function unavailableResponse(): Response {
  return new Response(
    JSON.stringify({
      error: "Service temporarily unavailable. Please try again shortly.",
      code: "RATE_LIMIT_UNAVAILABLE",
    }),
    { status: 503, headers: { "content-type": "application/json; charset=utf-8", "retry-after": "5" } },
  );
}

async function applyRule(
  policyId: string,
  rule: RateLimitRule,
  subject: string,
  ctx: { path: string; ip: string },
): Promise<Response | null> {
  const key = `${policyId}:${rule.scope}:${rule.windowSeconds}:${subject}`;
  const res = await store.hit(key, rule.limit, rule.windowSeconds);
  if (res.allowed) return null;
  if (res.hits === rule.limit + 1) {
    // Log the first refusal per window only, so floods don't flood the log.
    await store
      .recordBlock?.({
        policy: policyId,
        scope: rule.scope,
        subject,
        path: ctx.path.slice(0, 200),
        ip_address: ctx.ip,
        hits: res.hits,
        limit_value: rule.limit,
      })
      .catch(() => undefined);
  }
  return rateLimitedResponse({ policy: policyId, limit: rule.limit, resetAt: res.resetAt });
}

export interface EnforceDeps {
  verifyUserId?: (request: Request) => Promise<string | null>;
  planForUser?: (userId: string) => Promise<string | null>;
  merchantLimitsForUser?: (userId: string) => Promise<MerchantLimit[]>;
}

/** Central gate run before every API handler. Returns a response to send, or null to continue. */
export async function enforceRateLimits(request: Request, deps: EnforceDeps = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const match = rateLimitPolicyFor(request.method, url.pathname);
  if (!match) return null;
  const policy: RateLimitPolicy = match.policy;
  const ip = clientIp(request);
  const hasBearer = (request.headers.get("authorization") ?? "").toLowerCase().startsWith("bearer ");
  const needsVerifiedUser =
    hasBearer &&
    Boolean(deps.verifyUserId) &&
    (policy.rules.some((r) => r.scope === "user") ||
      Boolean(deps.merchantLimitsForUser) ||
      Boolean(match.aiQuota));
  const user = needsVerifiedUser ? await deps.verifyUserId!(request).catch(() => null) : null;
  const ctx = { path: url.pathname, ip };
  try {
    for (const rule of policy.rules) {
      const subject =
        rule.scope === "ip" ? ip : rule.scope === "user" ? user : rule.scope === "merchant" ? match.merchantKey : null;
      if (!subject) continue;
      const blocked = await applyRule(policy.id, rule, subject, ctx);
      if (blocked) return blocked;
    }
    if (user && deps.merchantLimitsForUser) {
      const custom = merchantLimitsFor(await deps.merchantLimitsForUser(user), policy.id);
      for (const l of custom) {
        const windowSeconds = MERCHANT_LIMIT_PERIODS[l.period];
        const res = await store.hit(merchantLimitKey(l, user), l.max_requests, windowSeconds);
        if (!res.allowed) {
          if (res.hits === l.max_requests + 1) {
            await store.recordBlock?.({
              policy: `merchant_${l.period}`, scope: "user", subject: user, path: url.pathname, ip_address: ip,
              hits: res.hits, limit_value: l.max_requests,
            }).catch(() => undefined);
          }
          return rateLimitedResponse({
            policy: `merchant_${l.period}`,
            limit: l.max_requests,
            resetAt: res.resetAt,
            message: `This workspace has reached its ${l.period} limit of ${l.max_requests.toLocaleString()} requests. Try again later or contact support.`,
          });
        }
      }
    }
    if (match.aiQuota && user) {
      const plan = deps.planForUser ? await deps.planForUser(user) : null;
      const rule = aiDailyQuotaFor(plan);
      const res = await store.hit(`ai_quota:user:${rule.windowSeconds}:${user}`, rule.limit, rule.windowSeconds);
      if (!res.allowed) {
        if (res.hits === rule.limit + 1) {
          await store.recordBlock?.({
            policy: "ai_quota", scope: "user", subject: user, path: url.pathname, ip_address: ip,
            hits: res.hits, limit_value: rule.limit,
          }).catch(() => undefined);
        }
        return rateLimitedResponse({
          policy: "ai_quota",
          limit: rule.limit,
          resetAt: res.resetAt,
          message: `You've used today's ${rule.limit} AI generations on your plan. Upgrade or try again tomorrow.`,
        });
      }
    }
    return null;
  } catch (err) {
    console.error("[rate-limit] shared counter unavailable:", (err as Error).message);
    return policy.failClosed ? unavailableResponse() : null;
  }
}

/** Ad-hoc limit for a specific action inside a handler (shared across instances). */
export async function checkSharedLimit(
  key: string,
  limit: number,
  windowMs: number,
  opts: { failClosed?: boolean } = {},
): Promise<boolean> {
  try {
    const res = await store.hit(`custom:${key}`, limit, Math.max(1, Math.round(windowMs / 1000)));
    return res.allowed;
  } catch {
    return !opts.failClosed;
  }
}

/** Consumes one unit of a provider's platform-wide budget; false = budget exhausted. */
export async function consumeProviderBudget(provider: keyof typeof PROVIDER_BUDGETS): Promise<HitResult | null> {
  const rule = PROVIDER_BUDGETS[provider];
  try {
    return await store.hit(`provider:${provider}:${rule.windowSeconds}`, rule.limit, rule.windowSeconds);
  } catch {
    return null; // don't block messaging when the counter is down
  }
}

type ProviderCallObserver = (provider: string, ok: boolean, status: number, latencyMs: number) => void;
let providerObserver: ProviderCallObserver | null = null;
export function setProviderCallObserver(fn: ProviderCallObserver | null) {
  providerObserver = fn;
}
function observedProvider(href: string): string | null {
  const p = providerForUrl(href);
  if (p) return p;
  try {
    return new URL(href).hostname === "api.paystack.co" ? "paystack" : null;
  } catch {
    return null;
  }
}

let fetchPatched = false;
/** Wraps global fetch so every Meta/TikTok API call counts against its shared budget. */
export function installProviderBudgetFetch() {
  if (fetchPatched || typeof globalThis.fetch !== "function") return;
  fetchPatched = true;
  const original = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const provider = providerForUrl(href);
    if (provider) {
      const res = await consumeProviderBudget(provider);
      if (res && !res.allowed) {
        const retry = retryAfterSeconds(res.resetAt, Date.now());
        return new Response(
          JSON.stringify({
            error: { message: "Selliboo provider budget exhausted", code: "PROVIDER_BUDGET_EXHAUSTED", retryAfterSeconds: retry },
          }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": String(retry) } },
        );
      }
    }
    const observed = providerObserver ? observedProvider(href) : null;
    if (!observed) return original(input as RequestInfo, init);
    const started = Date.now();
    try {
      const res = await original(input as RequestInfo, init);
      providerObserver?.(observed, res.ok, res.status, Date.now() - started);
      return res;
    } catch (err) {
      providerObserver?.(observed, false, 0, Date.now() - started);
      throw err;
    }
  }) as typeof fetch;
}

export interface RateLimitOverview {
  windowHours: number;
  blocks: Array<BlockRow & { created_at: string }>;
  topSubjects: Array<{ subject: string; scope: string; policy: string; count: number }>;
  byPolicy: Record<string, number>;
  providers: Array<{ provider: string; used: number; limit: number; windowSeconds: number }>;
  activeCounters: number;
}

export async function getRateLimitOverview(): Promise<RateLimitOverview> {
  const admin = getPgAdminClient();
  if (!admin) throw new RateLimitUnavailableError("no admin client");
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data, error } = await admin
    .from("rate_limit_blocks" as never)
    .select("policy,scope,subject,path,ip_address,hits,limit_value,created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new RateLimitUnavailableError(error.message);
  const blocks = (data ?? []) as unknown as RateLimitOverview["blocks"];
  const top = new Map<string, { subject: string; scope: string; policy: string; count: number }>();
  const byPolicy: Record<string, number> = {};
  for (const b of blocks) {
    byPolicy[b.policy] = (byPolicy[b.policy] ?? 0) + 1;
    const k = `${b.policy}|${b.scope}|${b.subject}`;
    const cur = top.get(k) ?? { subject: b.subject, scope: b.scope, policy: b.policy, count: 0 };
    cur.count += 1;
    top.set(k, cur);
  }
  const providers: RateLimitOverview["providers"] = [];
  for (const [provider, rule] of Object.entries(PROVIDER_BUDGETS)) {
    const { data: c } = await admin
      .from("rate_limit_counters" as never)
      .select("hits")
      .eq("bucket_key", `provider:${provider}:${rule.windowSeconds}`)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    providers.push({ provider, used: (c as { hits?: number } | null)?.hits ?? 0, limit: rule.limit, windowSeconds: rule.windowSeconds });
  }
  const { count } = await admin
    .from("rate_limit_counters" as never)
    .select("bucket_key", { count: "exact", head: true })
    .gt("expires_at", new Date().toISOString());
  return {
    windowHours: 24,
    blocks: blocks.slice(0, 100),
    topSubjects: [...top.values()].sort((a, b) => b.count - a.count).slice(0, 20),
    byPolicy,
    providers,
    activeCounters: count ?? 0,
  };
}

/** Clears live counters for one subject (unblock a legitimate merchant or IP). */
export async function resetRateLimitSubject(subject: string): Promise<number> {
  const admin = getPgAdminClient();
  if (!admin) throw new RateLimitUnavailableError("no admin client");
  const { data, error } = await admin
    .from("rate_limit_counters" as never)
    .delete()
    .like("bucket_key", `%:${subject.replace(/[%_]/g, "")}`)
    .select("bucket_key");
  if (error) throw new RateLimitUnavailableError(error.message);
  return (data ?? []).length;
}

export async function runRateLimitCleanup(): Promise<number> {
  const admin = getPgAdminClient();
  if (!admin) return 0;
  const { data } = await admin.rpc("selliboo_rate_limit_cleanup" as never);
  return Number(data ?? 0);
}
