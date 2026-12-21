import type { InboxWhisperNote, ThreadStatusLabel } from "@/lib/storefront-types";

export const ORDER_STATUS_LABEL: Record<string, string> = {
  awaiting: "Awaiting payment",
  paid: "Paid",
  delivery: "In delivery",
  delivered: "Delivered",
};

export const THREAD_STATUS_LABEL: Record<ThreadStatusLabel, string> = {
  needs_action: "Needs action",
  waiting_customer: "Waiting customer",
  handled: "Handled",
};

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  const diffMin = Math.round((Date.now() - date.getTime()) / 60_000);
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (diffHr < 48) return "Yesterday";
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function formatBubbleTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDateDivider(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfMsg = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfMsg) / 86_400_000);
  if (dayDiff === 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function formatDurationMinutes(min: number | null): string {
  if (min === null || !Number.isFinite(min)) return "—";
  if (min < 1) return "<1m";
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.floor(min / 60);
  const rem = Math.round(min % 60);
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

export function formatSecondsClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function computeResponseStats(msgs: Array<{ sender: string; created_at: string }>): {
  firstReplyMin: number | null;
  avgReplyMin: number | null;
  waitingMin: number | null;
} {
  if (msgs.length === 0) {
    return { firstReplyMin: null, avgReplyMin: null, waitingMin: null };
  }
  const replyDelays: number[] = [];
  let pendingCustomerAt: number | null = null;

  for (const m of msgs) {
    const ts = new Date(m.created_at).getTime();
    if (m.sender === "customer") {
      if (pendingCustomerAt === null) pendingCustomerAt = ts;
    } else {
      if (pendingCustomerAt !== null && ts >= pendingCustomerAt) {
        replyDelays.push((ts - pendingCustomerAt) / 60_000);
        pendingCustomerAt = null;
      }
    }
  }

  const waitingMin =
    pendingCustomerAt !== null ? Math.max(0, (Date.now() - pendingCustomerAt) / 60_000) : null;
  const firstReplyMin = replyDelays.length > 0 ? (replyDelays[0] ?? null) : null;
  const avgReplyMin =
    replyDelays.length > 0 ? replyDelays.reduce((sum, n) => sum + n, 0) / replyDelays.length : null;

  return { firstReplyMin, avgReplyMin, waitingMin };
}

export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export function getInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return "C";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]!.charAt(0)}${parts[1]!.charAt(0)}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function getChannelAccent(channel: string): {
  badgeBg: string;
  shortLabel: string;
  textColor: string;
} {
  switch (channel) {
    case "WhatsApp":
      return { badgeBg: "bg-[#16A34A]", shortLabel: "W", textColor: "text-[#15803D]" };
    case "Instagram":
      return { badgeBg: "bg-[#C026D3]", shortLabel: "IG", textColor: "text-[#A21CAF]" };
    case "Facebook":
      return { badgeBg: "bg-[#1D4ED8]", shortLabel: "f", textColor: "text-[#1D4ED8]" };
    case "TikTok":
      return { badgeBg: "bg-[#16132B]", shortLabel: "T", textColor: "text-[#16132B]" };
    default:
      return { badgeBg: "bg-[#6039F5]", shortLabel: "S", textColor: "text-[#4C26DC]" };
  }
}

export function resolveThreadCustomerClient<T extends { id: string; name: string; phone: string }>(params: {
  customerName: string;
  boundCustomerId?: string | undefined;
  customers: T[];
}): {
  customer: T | null;
  ambiguousMatches: T[];
  matchedBy: "id" | "unique_name" | "ambiguous" | "none";
} {
  if (params.boundCustomerId) {
    const exact = params.customers.find((c) => c.id === params.boundCustomerId);
    if (exact) {
      return { customer: exact, ambiguousMatches: [], matchedBy: "id" };
    }
  }

  const key = params.customerName.trim().toLowerCase();
  if (!key) {
    return { customer: null, ambiguousMatches: [], matchedBy: "none" };
  }

  const nameMatches = params.customers.filter((c) => c.name.trim().toLowerCase() === key);
  if (nameMatches.length === 1) {
    return { customer: nameMatches[0]!, ambiguousMatches: [], matchedBy: "unique_name" };
  }
  if (nameMatches.length > 1) {
    return { customer: null, ambiguousMatches: nameMatches, matchedBy: "ambiguous" };
  }
  return { customer: null, ambiguousMatches: [], matchedBy: "none" };
}

export interface GroupedDayMessages<T extends { created_at: string }> {
  dayKey: string;
  dayLabel: string;
  items: T[];
}

export function groupMessagesByDay<T extends { created_at: string }>(
  messages: T[],
): GroupedDayMessages<T>[] {
  const groups: GroupedDayMessages<T>[] = [];
  for (const msg of messages) {
    const d = new Date(msg.created_at);
    const key = Number.isNaN(d.getTime())
      ? "unknown"
      : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const last = groups[groups.length - 1];
    if (last && last.dayKey === key) {
      last.items.push(msg);
    } else {
      groups.push({
        dayKey: key,
        dayLabel: formatDateDivider(msg.created_at),
        items: [msg],
      });
    }
  }
  return groups;
}

export type InboxTimelineEntry<T extends { id: string; created_at: string }> =
  | { kind: "message"; id: string; created_at: string; message: T }
  | { kind: "whisper"; id: string; created_at: string; note: InboxWhisperNote };

export function buildGroupedInboxTimeline<T extends { id: string; created_at: string }>(
  messages: T[],
  whisperNotes: InboxWhisperNote[],
): GroupedDayMessages<InboxTimelineEntry<T>>[] {
  const combined: InboxTimelineEntry<T>[] = [
    ...messages.map((m) => ({
      kind: "message" as const,
      id: m.id,
      created_at: m.created_at,
      message: m,
    })),
    ...whisperNotes.map((n) => ({
      kind: "whisper" as const,
      id: n.id,
      created_at: n.createdAt,
      note: n,
    })),
  ].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  return groupMessagesByDay(combined);
}

type RangeableQuery<T> = {
  range: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
};

/**
 * Fetches rows in explicit PostgREST pages so client queries are not silently
 * truncated at Supabase's default 1,000-row API cap.
 */
export async function fetchAllRowsPaged<T>(
  buildQuery: () => RangeableQuery<T>,
  options: { pageSize?: number; maxRows?: number } = {},
): Promise<T[]> {
  const pageSize = Math.max(1, Math.min(options.pageSize ?? 1000, 1000));
  const maxRows = Math.max(pageSize, options.maxRows ?? 10_000);
  const rows: T[] = [];
  let from = 0;

  while (from < maxRows) {
    const batchLimit = Math.min(pageSize, maxRows - from);
    const to = from + batchLimit - 1;
    const { data, error } = await buildQuery().range(from, to);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < batchLimit) break;
    from += page.length;
  }

  return rows;
}

/**
 * Matches orders to an Inbox thread primarily by customer_id so duplicate names
 * never leak orders across customers. Legacy orders with no customer_id fall
 * back to normalized customer_name only when the name is not ambiguous.
 */
export function matchOrdersForThread<
  T extends { customer_id?: string | null | undefined; customer_name: string },
>(params: {
  customerId?: string | null | undefined;
  customerName: string;
  isAmbiguousName?: boolean | undefined;
  orders: T[];
}): T[] {
  const normName = params.customerName.trim().toLowerCase();
  const targetId = params.customerId?.trim() || "";

  return params.orders.filter((order) => {
    const orderCustId = order.customer_id?.trim() || "";
    if (orderCustId) {
      return Boolean(targetId && orderCustId === targetId);
    }
    if (params.isAmbiguousName || !normName) {
      return false;
    }
    return order.customer_name.trim().toLowerCase() === normName;
  });
}

type RpcCapableClient = {
  rpc?: (
    fn: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { code?: string | undefined; message: string } | null }>;
};

/**
 * Allocates the next per-merchant order number atomically via PostgreSQL
 * `public.selliboo_next_order_number`. Returns null if the RPC is unavailable
 * so callers can fall back gracefully in older schemas or mocked tests.
 */
export async function fetchNextOrderNumberAtomic(
  client: RpcCapableClient,
  userId?: string | undefined,
): Promise<number | null> {
  if (typeof client.rpc !== "function") return null;
  try {
    const args = userId ? { p_user_id: userId } : {};
    const { data, error } = await client.rpc("selliboo_next_order_number", args);
    if (error) {
      return null;
    }
    return typeof data === "number" && Number.isFinite(data) && data > 0 ? data : null;
  } catch {
    return null;
  }
}

/**
 * Attempts to insert a new order using the atomic order-number RPC when
 * available (falling back to latest + 1), and retries on unique-constraint
 * conflicts (PostgreSQL error 23505).
 */
export async function createOrderWithRetry(params: {
  allocateOrderNumber?: (() => Promise<number | null>) | undefined;
  getLatestOrderNumber: () => Promise<number | null>;
  insertOrder: (orderNumber: number) => Promise<{
    error: { code?: string | undefined; message: string } | null;
  }>;
  maxAttempts?: number;
}): Promise<{ ok: true; orderNumber: number } | { ok: false; error: string }> {
  const maxAttempts = Math.max(1, params.maxAttempts ?? 3);

  const nextCandidate = async (fallbackMin?: number): Promise<number> => {
    if (params.allocateOrderNumber) {
      const atomic = await params.allocateOrderNumber();
      if (typeof atomic === "number" && Number.isFinite(atomic) && atomic > 0) {
        return atomic;
      }
    }
    const latest = (await params.getLatestOrderNumber()) ?? 1000;
    const base = fallbackMin !== undefined ? Math.max(latest, fallbackMin) : latest;
    return base + 1;
  };

  let candidate: number;
  try {
    candidate = await nextCandidate();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Could not allocate an order number.",
    };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { error } = await params.insertOrder(candidate);
    if (!error) {
      return { ok: true, orderNumber: candidate };
    }
    const isConflict =
      error.code === "23505" || /duplicate key|unique constraint/i.test(error.message);
    if (!isConflict || attempt === maxAttempts - 1) {
      return { ok: false, error: error.message };
    }
    try {
      candidate = await nextCandidate(candidate);
    } catch {
      candidate += 1;
    }
  }

  return { ok: false, error: "Could not allocate an order number. Please try again." };
}

