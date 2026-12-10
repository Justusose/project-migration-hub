/**
 * Client-safe rate-limit policy table. Every server instance applies the same
 * policies against one shared PostgreSQL counter (see rate-limit.server.ts).
 */
import { normalizePlanId, type UnifiedPlanId } from "./plans";

export type RateLimitScope = "ip" | "user" | "merchant" | "provider";

export interface RateLimitRule {
  scope: RateLimitScope;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitPolicy {
  id: string;
  /** Refuse requests (503) when the shared counter cannot be reached. */
  failClosed: boolean;
  rules: RateLimitRule[];
}

const MIN = 60;
const HOUR = 3600;
const DAY = 86400;

export const RATE_LIMIT_POLICIES = {
  auth: { id: "auth", failClosed: true, rules: [
    { scope: "ip", limit: 20, windowSeconds: 15 * MIN },
    { scope: "user", limit: 10, windowSeconds: 15 * MIN },
  ] },
  oauth: { id: "oauth", failClosed: true, rules: [{ scope: "ip", limit: 30, windowSeconds: 10 * MIN }] },
  ai: { id: "ai", failClosed: true, rules: [
    { scope: "ip", limit: 40, windowSeconds: MIN },
    { scope: "user", limit: 15, windowSeconds: MIN },
  ] },
  documents: { id: "documents", failClosed: false, rules: [{ scope: "ip", limit: 60, windowSeconds: MIN }] },
  payments: { id: "payments", failClosed: true, rules: [
    { scope: "ip", limit: 30, windowSeconds: MIN },
    { scope: "user", limit: 30, windowSeconds: MIN },
  ] },
  checkout: { id: "checkout", failClosed: true, rules: [
    { scope: "ip", limit: 15, windowSeconds: MIN },
    { scope: "merchant", limit: 300, windowSeconds: MIN },
  ] },
  storefront_public: { id: "storefront_public", failClosed: false, rules: [
    { scope: "ip", limit: 240, windowSeconds: MIN },
    { scope: "merchant", limit: 3000, windowSeconds: MIN },
  ] },
  merchant_api: { id: "merchant_api", failClosed: false, rules: [
    { scope: "ip", limit: 600, windowSeconds: MIN },
    { scope: "user", limit: 300, windowSeconds: MIN },
  ] },
} satisfies Record<string, RateLimitPolicy>;

export type RateLimitPolicyId = keyof typeof RATE_LIMIT_POLICIES;

/** Daily AI generations per plan, enforced on the server. */
export const AI_DAILY_QUOTA: Record<UnifiedPlanId, number> = {
  free: 20,
  starter: 100,
  growth: 300,
  pro: 1000,
};

export function aiDailyQuotaFor(plan: string | null | undefined): RateLimitRule {
  return { scope: "user", limit: AI_DAILY_QUOTA[normalizePlanId(plan)], windowSeconds: DAY };
}

/** Platform-wide outbound budgets for social providers (per hour). */
export const PROVIDER_BUDGETS = {
  meta: { scope: "provider", limit: 20000, windowSeconds: HOUR },
  tiktok: { scope: "provider", limit: 5000, windowSeconds: HOUR },
} satisfies Record<string, RateLimitRule>;
export type ProviderId = keyof typeof PROVIDER_BUDGETS;

export function providerForUrl(url: string): ProviderId | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (host === "graph.facebook.com" || host === "graph.instagram.com") return "meta";
  if (host.endsWith("tiktokapis.com") || host === "business-api.tiktok.com") return "tiktok";
  return null;
}

const PUBLIC_STOREFRONT = /^\/api\/storefront\/([a-z0-9-]+)(\/.*)?$/;
const MERCHANT_STOREFRONT_SEGMENTS = new Set(["mine", "sync", "ack-pending", "analytics", "abandoned-bag"]);

export interface PolicyMatch {
  policy: RateLimitPolicy;
  /** Merchant subject for public routes (storefront slug). */
  merchantKey?: string;
  aiQuota?: boolean;
}

/** Maps a request to its policy; null = not limited here (signed webhooks, health, scheduler). */
export function rateLimitPolicyFor(method: string, pathname: string): PolicyMatch | null {
  const m = method.toUpperCase();
  const p = pathname.replace(/\/+$/, "") || "/";
  if (m === "OPTIONS" || p === "/api/health") return null;
  if (p.startsWith("/api/webhooks/") || p.startsWith("/api/public/") || p.startsWith("/api/internal/")) return null;
  if (p.startsWith("/api/oauth/")) return { policy: RATE_LIMIT_POLICIES.oauth };
  if (
    p === "/api/settings/account/delete" ||
    p.startsWith("/api/admin/team/invites/accept") ||
    /password|mfa|step-up|payout/.test(p)
  ) {
    return { policy: RATE_LIMIT_POLICIES.auth };
  }
  if (p.startsWith("/api/ai/") || p.includes("/suggest") || p.startsWith("/api/insights/advisor")) {
    return { policy: RATE_LIMIT_POLICIES.ai, aiQuota: m === "POST" };
  }
  if (p.startsWith("/api/documents/") || p.startsWith("/api/invoice") || p.startsWith("/api/receipt")) {
    return { policy: RATE_LIMIT_POLICIES.documents };
  }
  if (p.startsWith("/api/payments/")) return { policy: RATE_LIMIT_POLICIES.payments };
  const sf = PUBLIC_STOREFRONT.exec(p);
  if (sf?.[1] && !MERCHANT_STOREFRONT_SEGMENTS.has(sf[1])) {
    const rest = sf[2] ?? "";
    const isCheckout = m !== "GET" && m !== "HEAD" && /checkout|order|pay|bag|review/.test(rest);
    return {
      policy: isCheckout ? RATE_LIMIT_POLICIES.checkout : RATE_LIMIT_POLICIES.storefront_public,
      merchantKey: sf[1],
    };
  }
  if (p.startsWith("/api/admin/")) return null; // staff are MFA-gated and audited
  return { policy: RATE_LIMIT_POLICIES.merchant_api };
}

export function retryAfterSeconds(resetAtMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
}

// ── Per-merchant custom limits (set by Super Admin) ──────────────────────────
export const MERCHANT_LIMIT_PERIODS = { daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY } as const;
export type MerchantLimitPeriod = keyof typeof MERCHANT_LIMIT_PERIODS;
export const MERCHANT_LIMIT_POLICIES = ["all", "ai", "payments", "documents", "merchant_api", "oauth", "auth"] as const;
export type MerchantLimitPolicy = (typeof MERCHANT_LIMIT_POLICIES)[number];
export const MERCHANT_LIMIT_POLICY_LABELS: Record<MerchantLimitPolicy, string> = {
  all: "All requests",
  ai: "AI generation",
  payments: "Payments",
  documents: "Invoice & receipt links",
  merchant_api: "Dashboard actions",
  oauth: "Social connections",
  auth: "Sign-in & security",
};

export interface MerchantLimit {
  id: string;
  policy: MerchantLimitPolicy;
  period: MerchantLimitPeriod;
  max_requests: number;
  active: boolean;
}

/** Active custom limits that apply to a request in the given category. */
export function merchantLimitsFor(limits: readonly MerchantLimit[], policyId: string): MerchantLimit[] {
  return limits.filter((l) => l.active && (l.policy === "all" || l.policy === policyId));
}

export function merchantLimitKey(l: Pick<MerchantLimit, "policy" | "period">, userId: string): string {
  return `merchant_limit:${l.policy}:${l.period}:${userId}`;
}
