import { z } from "zod";
import { computeEffectiveStock, type CatalogProduct } from "./catalog";
import type { HydratedCustomer } from "./customers-followups";
import {
  formatNaira,
  isPaidRevenueStatus,
  type OrderPipelineRecord,
  type PaymentConfirmationStatus,
} from "./storefront-types";

export interface InsightsPaymentInput {
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  status: PaymentConfirmationStatus;
  paidAt?: string | undefined;
  channel?: string | undefined;
}

export type InsightsRangeDays = 7 | 30 | 90;

export const AiNextStepPrioritySchema = z.enum(["high", "medium", "low"]);
export const AiNextStepCategorySchema = z.enum([
  "Revenue recovery",
  "Repeat buyers",
  "Social & chat conversion",
  "Catalog & pricing",
]);

export const AiNextStepSchema = z.object({
  id: z.string().min(1).max(60),
  priority: AiNextStepPrioritySchema,
  category: AiNextStepCategorySchema,
  title: z.string().trim().min(3).max(160),
  whyItMatters: z.string().trim().min(5).max(400),
  expectedImpact: z.string().trim().min(3).max(160),
  actionLabel: z.string().trim().min(2).max(50),
  actionRoute: z.enum([
    "/inbox",
    "/orders",
    "/payments",
    "/customers",
    "/follow-ups",
    "/catalog",
    "/website",
  ]),
});

export const InsightsAiBriefSchema = z.object({
  headline: z.string().trim().min(5).max(240),
  industryBenchmarkNote: z.string().trim().min(5).max(500),
  socialMediaTrendNote: z.string().trim().min(5).max(500),
  customerBehaviorInsight: z.string().trim().min(5).max(500),
  chatHistorySignal: z.string().trim().min(5).max(500),
  weeklyOneAction: z.string().trim().min(5).max(280),
  recommendedNextSteps: z.array(AiNextStepSchema).min(1).max(5),
  generatedAt: z.string(),
  modelUsed: z.string().default("gemini-4-hydrogen"),
  rangeDays: z.number().int().default(30),
});

export type InsightsAiBrief = z.infer<typeof InsightsAiBriefSchema>;
export type AiNextStep = z.infer<typeof AiNextStepSchema>;

export interface TenantInsightsWorkspace {
  lastAiBrief?: InsightsAiBrief | undefined;
  updatedAt: string;
}

export interface InsightsSummaryMetrics {
  rangeDays: InsightsRangeDays;
  revenue: number;
  previousRevenue: number;
  revenueDeltaPct: number | null;
  paidOrdersCount: number;
  totalOrdersCount: number;
  averageOrderValue: number;
  unpaidOrdersCount: number;
  unpaidTotal: number;
  totalCustomers: number;
  buyingCustomersCount: number;
  repeatCustomersCount: number;
  repeatCustomerRatePct: number;
  lapsedCustomersCount: number;
  lapsedAtRiskSpend: number;
  avgTimeToPaymentHours: number | null;
  medianTimeToPaymentHours: number | null;
  fastPaySharePct: number | null;
}

export interface InsightsBestSellerRow {
  name: string;
  revenue: number;
  paidOrders: number;
  unpaidOrders: number;
  avgOrderValue: number;
  stockLeft: number | null;
  channels: string[];
}

export interface InsightsWeeklyBrief {
  weekRevenue: number;
  prevWeekRevenue: number;
  weekRevenueDeltaPct: number | null;
  weekPaidOrdersCount: number;
  bestSellers: InsightsBestSellerRow[];
  unpaidOrdersCount: number;
  unpaidOrdersTotal: number;
  unpaidCustomerNames: string[];
  lapsedCustomersCount: number;
  lapsedCustomerNames: string[];
  lapsedPastSpend: number;
  oneSuggestedAction: {
    title: string;
    detail: string;
    actionLabel: string;
    actionRoute: "/payments" | "/customers" | "/follow-ups" | "/inbox" | "/orders" | "/catalog";
  };
}

export interface InsightsChartBucket {
  dateKey: string;
  label: string;
  revenue: number;
  ordersCount: number;
  paidCount: number;
  repeatOrdersCount: number;
  repeatRatePct: number;
  avgTimeToPaymentHours: number;
  whatsappRevenue: number;
  instagramRevenue: number;
  websiteRevenue: number;
  otherRevenue: number;
}

export interface InsightsChannelRow {
  channel: string;
  revenue: number;
  revenueSharePct: number;
  ordersCount: number;
  paidCount: number;
  unpaidCount: number;
  conversionRatePct: number;
  averageOrderValue: number;
  repeatBuyersCount: number;
  avgTimeToPaymentHours: number | null;
  inquiriesCount: number;
}

export interface InsightsCustomerMoneyRow {
  id: string;
  name: string;
  phone: string;
  channel: string;
  totalSpent: number;
  owesAmount: number;
  paidOrderCount: number;
  orderCount: number;
  lastPurchaseAt: string | null;
  daysSinceLastPurchase: number | null;
  segmentLabel: "VIP" | "Repeat" | "Lapsed 30+d" | "Unpaid" | "Active";
}

export interface InsightsChatSignals {
  totalConversations: number;
  unansweredCount: number;
  totalCustomerMessages: number;
  peakHourLabel: string;
  topTopics: Array<{ topic: string; mentions: number }>;
  recentCustomerExcerpts: Array<{
    customerName: string;
    channel: string;
    body: string;
    at: string;
  }>;
}

export interface InsightsAnalyticsSnapshot {
  businessName: string;
  businessType: string;
  summary: InsightsSummaryMetrics;
  weeklyBrief: InsightsWeeklyBrief;
  series: InsightsChartBucket[];
  channels: InsightsChannelRow[];
  bestSellers: InsightsBestSellerRow[];
  topCustomers: InsightsCustomerMoneyRow[];
  unpaidCustomers: InsightsCustomerMoneyRow[];
  lapsedCustomers: InsightsCustomerMoneyRow[];
  chatSignals: InsightsChatSignals;
}

export interface InsightsWorkspaceResponse extends InsightsAnalyticsSnapshot {
  lastAiBrief: InsightsAiBrief | null;
  geminiConfigured: boolean;
  generatedAt: string;
}

export function normalizeChannelName(
  raw: string,
): "WhatsApp" | "Instagram" | "Facebook" | "Website" | "Other" {
  const s = (raw || "").toLowerCase();
  if (s.includes("whatsapp") || s.includes("wa")) return "WhatsApp";
  if (s.includes("instagram") || s.includes("ig")) return "Instagram";
  if (s.includes("facebook") || s.includes("fb") || s.includes("messenger")) return "Facebook";
  if (s.includes("website") || s.includes("shop") || s.includes("paystack") || s.includes("web")) {
    return "Website";
  }
  return "Other";
}

export function formatDurationHours(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return "—";
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return `${mins}m`;
  }
  if (hours < 24) {
    return `${hours.toFixed(1).replace(/\.0$/, "")}h`;
  }
  const days = hours / 24;
  return `${days.toFixed(1).replace(/\.0$/, "")}d`;
}

function splitItemNames(itemsText: string): string[] {
  const clean = (itemsText || "").trim();
  if (!clean) return ["Custom order"];
  return clean
    .split(/,|;|\n/)
    .map((part) =>
      part
        .replace(/^\d+\s*[x×]\s*/i, "")
        .replace(/\s*\([^)]*\)$/, "")
        .trim(),
    )
    .filter(Boolean);
}

function getTimeToPaymentHours(params: {
  createdAt: string;
  paidAt?: string | undefined;
  isPaid: boolean;
}): number | null {
  if (!params.isPaid || !params.paidAt) return null;
  const start = new Date(params.createdAt).getTime();
  const end = new Date(params.paidAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const hrs = (end - start) / 3_600_000;
  // Cap outliers over 30 days (720h) so historical manual status flips don't skew averages
  if (hrs > 720) return null;
  return Math.max(0.05, Number(hrs.toFixed(2)));
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const a = sorted[mid - 1] ?? 0;
  const b = sorted[mid] ?? 0;
  return Number(((a + b) / 2).toFixed(2));
}

export interface ComputeInsightsInput {
  businessName: string;
  businessType: string;
  rangeDays: InsightsRangeDays;
  nowMs?: number;
  orders: Array<{
    id: string;
    order_number: number;
    customer_name: string;
    items: string;
    total: number;
    status: string;
    channel: string;
    created_at: string;
    updated_at?: string;
  }>;
  ordersRecords: Record<string, OrderPipelineRecord>;
  payments: InsightsPaymentInput[];
  customers: HydratedCustomer[];
  catalogProducts: CatalogProduct[];
  conversations: Array<{
    id: string;
    customer_name: string;
    channel: string;
    mode: string;
    updated_at: string;
  }>;
  messages: Array<{
    conversation_id: string;
    sender: string;
    body: string;
    created_at: string;
  }>;
}

export function computeInsightsAnalytics(input: ComputeInsightsInput): InsightsAnalyticsSnapshot {
  const nowMs = input.nowMs ?? Date.now();
  const rangeMs = input.rangeDays * 86_400_000;
  const currentStartMs = nowMs - rangeMs;
  const prevStartMs = currentStartMs - rangeMs;
  const weekStartMs = nowMs - 7 * 86_400_000;
  const prevWeekStartMs = nowMs - 14 * 86_400_000;

  const paymentByOrderId = new Map<string, InsightsPaymentInput>();
  const paymentByOrderNumber = new Map<number, InsightsPaymentInput>();
  for (const p of input.payments) {
    if (p.orderId) paymentByOrderId.set(p.orderId, p);
    if (p.orderNumber) paymentByOrderNumber.set(p.orderNumber, p);
  }

  const catalogByLower = new Map<string, CatalogProduct>();
  for (const prod of input.catalogProducts) {
    catalogByLower.set(prod.name.trim().toLowerCase(), prod);
  }

  // Enrich orders with resolved paid state, channel, and paidAt timestamp
  const enrichedOrders = input.orders.map((ord) => {
    const rec = input.ordersRecords[`ord:${ord.id}`];
    const pay = paymentByOrderId.get(ord.id) ?? paymentByOrderNumber.get(ord.order_number);
    const effectiveStage = rec
      ? rec.useManualOverride && rec.manualStage
        ? rec.manualStage
        : rec.autoStage
      : undefined;
    const isPaid =
      isPaidRevenueStatus(ord.status) ||
      pay?.status === "confirmed" ||
      pay?.status === "overpaid" ||
      effectiveStage === "paid" ||
      effectiveStage === "delivered" ||
      effectiveStage === "follow_up_due" ||
      effectiveStage === "repeat";

    const paidAt =
      pay?.paidAt || rec?.paidAt || (isPaid ? ord.updated_at || ord.created_at : undefined);
    const createdMs = new Date(ord.created_at).getTime();
    const ttpHours = getTimeToPaymentHours({
      createdAt: ord.created_at,
      paidAt,
      isPaid,
    });

    return {
      id: ord.id,
      orderNumber: ord.order_number,
      customerKey: ord.customer_name.trim().toLowerCase(),
      customerName: ord.customer_name.trim() || "Walk-in customer",
      items: ord.items,
      total: Math.max(0, ord.total || 0),
      isPaid,
      channel: normalizeChannelName(ord.channel || rec?.channel || pay?.channel || "WhatsApp"),
      createdAt: ord.created_at,
      createdMs: Number.isFinite(createdMs) ? createdMs : nowMs,
      ttpHours,
    };
  });

  // Track historical customer first paid purchase timestamp so we know repeat orders per bucket
  const firstPaidOrderMsByCustomer = new Map<string, number>();
  for (const o of enrichedOrders) {
    if (!o.isPaid || !o.customerKey) continue;
    const prev = firstPaidOrderMsByCustomer.get(o.customerKey);
    if (prev === undefined || o.createdMs < prev) {
      firstPaidOrderMsByCustomer.set(o.customerKey, o.createdMs);
    }
  }

  const currentOrders = enrichedOrders.filter(
    (o) => o.createdMs >= currentStartMs && o.createdMs <= nowMs,
  );
  const previousOrders = enrichedOrders.filter(
    (o) => o.createdMs >= prevStartMs && o.createdMs < currentStartMs,
  );

  const currentPaid = currentOrders.filter((o) => o.isPaid);
  const currentUnpaid = currentOrders.filter((o) => !o.isPaid);
  const prevPaid = previousOrders.filter((o) => o.isPaid);

  const revenue = currentPaid.reduce((s, o) => s + o.total, 0);
  const previousRevenue = prevPaid.reduce((s, o) => s + o.total, 0);
  const revenueDeltaPct =
    previousRevenue > 0
      ? Math.round(((revenue - previousRevenue) / previousRevenue) * 100)
      : revenue > 0
        ? 100
        : null;

  const unpaidTotal = currentUnpaid.reduce((s, o) => s + o.total, 0);

  // Repeat customer rate across buyers in period (fallback to full customer roster if period empty)
  const buyersInPeriod = new Set<string>();
  const repeatBuyersInPeriod = new Set<string>();
  const paidCountInPeriodByCustomer = new Map<string, number>();
  for (const o of currentPaid) {
    if (!o.customerKey) continue;
    buyersInPeriod.add(o.customerKey);
    paidCountInPeriodByCustomer.set(
      o.customerKey,
      (paidCountInPeriodByCustomer.get(o.customerKey) ?? 0) + 1,
    );
    const firstEver = firstPaidOrderMsByCustomer.get(o.customerKey);
    if (
      (firstEver !== undefined && firstEver < o.createdMs) ||
      (paidCountInPeriodByCustomer.get(o.customerKey) ?? 0) >= 2
    ) {
      repeatBuyersInPeriod.add(o.customerKey);
    }
  }

  const allBuyersCount = input.customers.filter((c) => c.paidOrderCount > 0).length;
  const allRepeatCount = input.customers.filter((c) => c.paidOrderCount >= 2).length;
  const buyingCustomersCount = buyersInPeriod.size > 0 ? buyersInPeriod.size : allBuyersCount;
  const repeatCustomersCount = buyersInPeriod.size > 0 ? repeatBuyersInPeriod.size : allRepeatCount;
  const repeatCustomerRatePct =
    buyingCustomersCount > 0 ? Math.round((repeatCustomersCount / buyingCustomersCount) * 100) : 0;

  const ttpList = currentPaid
    .map((o) => o.ttpHours)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const avgTimeToPaymentHours =
    ttpList.length > 0
      ? Number((ttpList.reduce((a, b) => a + b, 0) / ttpList.length).toFixed(1))
      : null;
  const medianTimeToPaymentHours = computeMedian(ttpList);
  const fastPaySharePct =
    ttpList.length > 0
      ? Math.round((ttpList.filter((h) => h <= 24).length / ttpList.length) * 100)
      : null;

  const lapsedList = input.customers
    .filter((c) => c.segments.lapsed && !c.optedOut)
    .sort((a, b) => b.totalSpent - a.totalSpent);
  const lapsedAtRiskSpend = lapsedList.reduce((s, c) => s + c.totalSpent, 0);

  // Build daily / multi-day series buckets (7 days -> 7 daily buckets, 30d -> 15 2-day buckets, 90d -> 15 6-day buckets)
  const bucketCount = input.rangeDays === 7 ? 7 : 15;
  const bucketSpanMs = rangeMs / bucketCount;
  const series: InsightsChartBucket[] = Array.from({ length: bucketCount }, (_, idx) => {
    const start = currentStartMs + idx * bucketSpanMs;
    const end = idx === bucketCount - 1 ? nowMs + 1 : currentStartMs + (idx + 1) * bucketSpanMs;
    const d = new Date(start);
    const label =
      input.rangeDays === 7
        ? d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
        : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });

    const slice = currentOrders.filter((o) => o.createdMs >= start && o.createdMs < end);
    const paidSlice = slice.filter((o) => o.isPaid);
    const rev = paidSlice.reduce((s, o) => s + o.total, 0);

    let repeatOrdersCount = 0;
    for (const o of paidSlice) {
      const firstEver = firstPaidOrderMsByCustomer.get(o.customerKey);
      if (firstEver !== undefined && firstEver < o.createdMs) {
        repeatOrdersCount++;
      }
    }
    const repeatRatePct =
      paidSlice.length > 0 ? Math.round((repeatOrdersCount / paidSlice.length) * 100) : 0;

    const sliceTtps = paidSlice
      .map((o) => o.ttpHours)
      .filter((h): h is number => typeof h === "number");
    const avgTtp =
      sliceTtps.length > 0
        ? Number((sliceTtps.reduce((a, b) => a + b, 0) / sliceTtps.length).toFixed(1))
        : 0;

    return {
      dateKey: d.toISOString().slice(0, 10),
      label,
      revenue: rev,
      ordersCount: slice.length,
      paidCount: paidSlice.length,
      repeatOrdersCount,
      repeatRatePct,
      avgTimeToPaymentHours: avgTtp,
      whatsappRevenue: paidSlice
        .filter((o) => o.channel === "WhatsApp")
        .reduce((s, o) => s + o.total, 0),
      instagramRevenue: paidSlice
        .filter((o) => o.channel === "Instagram")
        .reduce((s, o) => s + o.total, 0),
      websiteRevenue: paidSlice
        .filter((o) => o.channel === "Website")
        .reduce((s, o) => s + o.total, 0),
      otherRevenue: paidSlice
        .filter((o) => o.channel === "Facebook" || o.channel === "Other")
        .reduce((s, o) => s + o.total, 0),
    };
  });

  // Channel performance breakdown
  const inquiriesByChannel = new Map<string, number>();
  for (const convo of input.conversations) {
    const ch = normalizeChannelName(convo.channel);
    inquiriesByChannel.set(ch, (inquiriesByChannel.get(ch) ?? 0) + 1);
  }

  const channelNames = Array.from(
    new Set<string>([
      "WhatsApp",
      "Instagram",
      "Website",
      "Facebook",
      ...currentOrders.map((o) => o.channel),
    ]),
  );

  const channels: InsightsChannelRow[] = channelNames
    .map((ch) => {
      const chOrders = currentOrders.filter((o) => o.channel === ch);
      const chPaid = chOrders.filter((o) => o.isPaid);
      const chUnpaid = chOrders.filter((o) => !o.isPaid);
      const chRev = chPaid.reduce((s, o) => s + o.total, 0);
      const chRepeatBuyers = new Set(
        chPaid.filter((o) => repeatBuyersInPeriod.has(o.customerKey)).map((o) => o.customerKey),
      ).size;
      const chTtps = chPaid
        .map((o) => o.ttpHours)
        .filter((h): h is number => typeof h === "number");
      return {
        channel: ch,
        revenue: chRev,
        revenueSharePct: revenue > 0 ? Math.round((chRev / revenue) * 100) : 0,
        ordersCount: chOrders.length,
        paidCount: chPaid.length,
        unpaidCount: chUnpaid.length,
        conversionRatePct:
          chOrders.length > 0 ? Math.round((chPaid.length / chOrders.length) * 100) : 0,
        averageOrderValue: chPaid.length > 0 ? Math.round(chRev / chPaid.length) : 0,
        repeatBuyersCount: chRepeatBuyers,
        avgTimeToPaymentHours:
          chTtps.length > 0
            ? Number((chTtps.reduce((a, b) => a + b, 0) / chTtps.length).toFixed(1))
            : null,
        inquiriesCount: inquiriesByChannel.get(ch) ?? 0,
      };
    })
    .filter((row) => row.ordersCount > 0 || row.inquiriesCount > 0)
    .sort((a, b) => b.revenue - a.revenue || b.ordersCount - a.ordersCount);

  // Best sellers builder
  const computeBestSellers = (ordersList: typeof enrichedOrders): InsightsBestSellerRow[] => {
    const map = new Map<
      string,
      {
        name: string;
        revenue: number;
        paidOrders: number;
        unpaidOrders: number;
        channels: Set<string>;
      }
    >();
    for (const o of ordersList) {
      const itemNames = splitItemNames(o.items);
      const shareRev = itemNames.length > 0 ? Math.round(o.total / itemNames.length) : o.total;
      for (const rawItem of itemNames) {
        const key = rawItem.toLowerCase();
        const cur = map.get(key) ?? {
          name: rawItem,
          revenue: 0,
          paidOrders: 0,
          unpaidOrders: 0,
          channels: new Set<string>(),
        };
        if (o.isPaid) {
          cur.revenue += shareRev;
          cur.paidOrders += 1;
        } else {
          cur.unpaidOrders += 1;
        }
        cur.channels.add(o.channel);
        map.set(key, cur);
      }
    }
    return Array.from(map.values())
      .map((row) => {
        const catMatch = catalogByLower.get(row.name.toLowerCase());
        const stockLeft = catMatch ? computeEffectiveStock(catMatch).totalStock : null;
        return {
          name: row.name,
          revenue: row.revenue,
          paidOrders: row.paidOrders,
          unpaidOrders: row.unpaidOrders,
          avgOrderValue: row.paidOrders > 0 ? Math.round(row.revenue / row.paidOrders) : 0,
          stockLeft,
          channels: Array.from(row.channels),
        };
      })
      .sort((a, b) => b.revenue - a.revenue || b.paidOrders - a.paidOrders)
      .slice(0, 8);
  };

  const bestSellers = computeBestSellers(currentOrders);

  // Customer money rows (VIPs, unpaid balances, lapsed watchlist)
  const customerRows: InsightsCustomerMoneyRow[] = input.customers.map((c) => {
    let segmentLabel: InsightsCustomerMoneyRow["segmentLabel"] = "Active";
    if (c.owesAmount > 0) segmentLabel = "Unpaid";
    else if (c.segments.vip) segmentLabel = "VIP";
    else if (c.segments.lapsed) segmentLabel = "Lapsed 30+d";
    else if (c.segments.repeat) segmentLabel = "Repeat";

    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      channel: c.channel,
      totalSpent: c.totalSpent,
      owesAmount: c.owesAmount,
      paidOrderCount: c.paidOrderCount,
      orderCount: c.orderCount,
      lastPurchaseAt: c.lastPurchaseAt,
      daysSinceLastPurchase: c.daysSinceLastPurchase,
      segmentLabel,
    };
  });

  const topCustomers = [...customerRows]
    .filter((c) => c.totalSpent > 0)
    .sort((a, b) => b.totalSpent - a.totalSpent)
    .slice(0, 8);

  const unpaidCustomers = [...customerRows]
    .filter((c) => c.owesAmount > 0)
    .sort((a, b) => b.owesAmount - a.owesAmount)
    .slice(0, 8);

  const lapsedCustomers = lapsedList.slice(0, 8).map((c) => ({
    id: c.id,
    name: c.name,
    phone: c.phone,
    channel: c.channel,
    totalSpent: c.totalSpent,
    owesAmount: c.owesAmount,
    paidOrderCount: c.paidOrderCount,
    orderCount: c.orderCount,
    lastPurchaseAt: c.lastPurchaseAt,
    daysSinceLastPurchase: c.daysSinceLastPurchase,
    segmentLabel: "Lapsed 30+d" as const,
  }));

  // Chat history signals (topics, peak hours, unanswered threads)
  const convoById = new Map(input.conversations.map((c) => [c.id, c]));
  const customerMsgs = input.messages.filter((m) => m.sender === "customer");
  const hourCounts = new Array<number>(24).fill(0);
  const topicMatchers: Array<{ topic: string; regex: RegExp }> = [
    { topic: "Price & discounts", regex: /\b(price|how much|cost|discount|last price|₦|ngn)\b/i },
    {
      topic: "Delivery & dispatch fee",
      regex: /\b(deliver|delivery|dispatch|shipping|location|lagos|abuja|waybill|fee)\b/i,
    },
    {
      topic: "Stock, sizes & colors",
      regex: /\b(available|stock|size|color|colour|variant|medium|large|small)\b/i,
    },
    {
      topic: "Payment & transfer proof",
      regex: /\b(pay|paid|transfer|paystack|link|account|receipt|confirm)\b/i,
    },
    { topic: "Bulk / wholesale inquiry", regex: /\b(bulk|wholesale|dozen|resell|pack|carton)\b/i },
  ];
  const topicCounts = new Map<string, number>();

  for (const m of customerMsgs) {
    const dt = new Date(m.created_at);
    if (!Number.isNaN(dt.getTime())) {
      const hr = dt.getHours();
      hourCounts[hr] = (hourCounts[hr] ?? 0) + 1;
    }
    for (const matcher of topicMatchers) {
      if (matcher.regex.test(m.body)) {
        topicCounts.set(matcher.topic, (topicCounts.get(matcher.topic) ?? 0) + 1);
      }
    }
  }

  let peakHour = 12;
  let peakCount = 0;
  for (let h = 0; h < 24; h++) {
    if ((hourCounts[h] ?? 0) > peakCount) {
      peakCount = hourCounts[h] ?? 0;
      peakHour = h;
    }
  }
  const peakHourLabel =
    peakCount > 0
      ? `${String(peakHour).padStart(2, "0")}:00–${String((peakHour + 2) % 24).padStart(2, "0")}:00`
      : "No chat peak yet";

  const topTopics = Array.from(topicCounts.entries())
    .map(([topic, mentions]) => ({ topic, mentions }))
    .sort((a, b) => b.mentions - a.mentions);

  const recentCustomerExcerpts = [...customerMsgs]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 10)
    .map((m) => {
      const convo = convoById.get(m.conversation_id);
      return {
        customerName: convo?.customer_name || "Customer",
        channel: convo?.channel || "WhatsApp",
        body: m.body.slice(0, 180),
        at: m.created_at,
      };
    });

  const unansweredCount = input.conversations.filter((c) => c.mode === "you").length;

  // Weekly brief (always last 7 days vs prior 7 days)
  const weekOrders = enrichedOrders.filter(
    (o) => o.createdMs >= weekStartMs && o.createdMs <= nowMs,
  );
  const prevWeekOrders = enrichedOrders.filter(
    (o) => o.createdMs >= prevWeekStartMs && o.createdMs < weekStartMs,
  );
  const weekPaid = weekOrders.filter((o) => o.isPaid);
  const weekUnpaid = weekOrders.filter((o) => !o.isPaid);
  const prevWeekPaid = prevWeekOrders.filter((o) => o.isPaid);

  const weekRevenue = weekPaid.reduce((s, o) => s + o.total, 0);
  const prevWeekRevenue = prevWeekPaid.reduce((s, o) => s + o.total, 0);
  const weekRevenueDeltaPct =
    prevWeekRevenue > 0
      ? Math.round(((weekRevenue - prevWeekRevenue) / prevWeekRevenue) * 100)
      : weekRevenue > 0
        ? 100
        : null;

  const weekBestSellers = computeBestSellers(weekOrders).slice(0, 3);
  const weekUnpaidTotal = weekUnpaid.reduce((s, o) => s + o.total, 0);
  const overallUnpaidCount = currentUnpaid.length > 0 ? currentUnpaid.length : weekUnpaid.length;
  const overallUnpaidTotal = currentUnpaid.length > 0 ? unpaidTotal : weekUnpaidTotal;

  const unpaidNames = Array.from(
    new Set(
      (weekUnpaid.length > 0 ? weekUnpaid : currentUnpaid)
        .map((o) => o.customerName)
        .filter(Boolean),
    ),
  ).slice(0, 3);

  // Compute smart deterministic One Suggested Action for the Weekly Brief
  let oneSuggestedAction: InsightsWeeklyBrief["oneSuggestedAction"];
  if (overallUnpaidTotal > 0) {
    oneSuggestedAction = {
      title: `Recover ${formatNaira(overallUnpaidTotal)} across ${overallUnpaidCount} unpaid order${overallUnpaidCount === 1 ? "" : "s"}`,
      detail: `Send a polite Paystack link nudge to ${unpaidNames.join(", ") || "pending buyers"} before their orders go cold.`,
      actionLabel: "Open unpaid payments",
      actionRoute: "/payments",
    };
  } else if (unansweredCount > 0) {
    oneSuggestedAction = {
      title: `Reply to ${unansweredCount} waiting customer chat${unansweredCount === 1 ? "" : "s"}`,
      detail:
        "Fast replies on WhatsApp and Instagram convert price and delivery inquiries before shoppers buy elsewhere.",
      actionLabel: "Open Inbox",
      actionRoute: "/inbox",
    };
  } else if (lapsedList.length > 0) {
    oneSuggestedAction = {
      title: `Win back ${lapsedList.length} lapsed buyer${lapsedList.length === 1 ? "" : "s"} (${formatNaira(lapsedAtRiskSpend)} past spend)`,
      detail: `Send a reorder or VIP thank-you note to ${lapsedList
        .slice(0, 2)
        .map((c) => c.name)
        .join(" & ")}.`,
      actionLabel: "Launch follow-ups",
      actionRoute: "/follow-ups",
    };
  } else if (input.catalogProducts.length === 0) {
    oneSuggestedAction = {
      title: "Add your top products & delivery fees to Catalog",
      detail:
        "Complete Naira prices and area delivery fees power accurate Inbox quotes and faster checkouts.",
      actionLabel: "Update Catalog",
      actionRoute: "/catalog",
    };
  } else {
    oneSuggestedAction = {
      title: "Promote your top-performing item to past buyers",
      detail: weekBestSellers[0]
        ? `Feature "${weekBestSellers[0].name}" in a WhatsApp or Instagram follow-up to grow repeat purchases.`
        : "Keep sending Paystack checkout links directly in chats to shorten time to payment.",
      actionLabel: "Open Follow-ups",
      actionRoute: "/follow-ups",
    };
  }

  return {
    businessName: input.businessName,
    businessType: input.businessType,
    summary: {
      rangeDays: input.rangeDays,
      revenue,
      previousRevenue,
      revenueDeltaPct,
      paidOrdersCount: currentPaid.length,
      totalOrdersCount: currentOrders.length,
      averageOrderValue: currentPaid.length > 0 ? Math.round(revenue / currentPaid.length) : 0,
      unpaidOrdersCount: currentUnpaid.length,
      unpaidTotal,
      totalCustomers: input.customers.length,
      buyingCustomersCount,
      repeatCustomersCount,
      repeatCustomerRatePct,
      lapsedCustomersCount: lapsedList.length,
      lapsedAtRiskSpend,
      avgTimeToPaymentHours,
      medianTimeToPaymentHours,
      fastPaySharePct,
    },
    weeklyBrief: {
      weekRevenue,
      prevWeekRevenue,
      weekRevenueDeltaPct,
      weekPaidOrdersCount: weekPaid.length,
      bestSellers: weekBestSellers.length > 0 ? weekBestSellers : bestSellers.slice(0, 3),
      unpaidOrdersCount: weekUnpaid.length > 0 ? weekUnpaid.length : currentUnpaid.length,
      unpaidOrdersTotal: weekUnpaid.length > 0 ? weekUnpaidTotal : unpaidTotal,
      unpaidCustomerNames: unpaidNames,
      lapsedCustomersCount: lapsedList.length,
      lapsedCustomerNames: lapsedList.slice(0, 3).map((c) => c.name),
      lapsedPastSpend: lapsedAtRiskSpend,
      oneSuggestedAction,
    },
    series,
    channels,
    bestSellers,
    topCustomers,
    unpaidCustomers,
    lapsedCustomers,
    chatSignals: {
      totalConversations: input.conversations.length,
      unansweredCount,
      totalCustomerMessages: customerMsgs.length,
      peakHourLabel,
      topTopics,
      recentCustomerExcerpts,
    },
  };
}

function csvCell(val: string | number | null | undefined): string {
  const str = String(val ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildInsightsCsvExport(snapshot: InsightsAnalyticsSnapshot): string {
  const lines: string[] = [];
  const push = (...cols: Array<string | number | null | undefined>) => {
    lines.push(cols.map(csvCell).join(","));
  };

  push(
    "selliboo Business Insights Export",
    snapshot.businessName,
    snapshot.businessType,
    `Last ${snapshot.summary.rangeDays} days`,
  );
  push("");
  push("SUMMARY METRICS");
  push("Metric", "Value");
  push("Revenue Collected (NGN)", snapshot.summary.revenue);
  push("Previous Period Revenue (NGN)", snapshot.summary.previousRevenue);
  push("Paid Orders", snapshot.summary.paidOrdersCount);
  push("Average Order Value (NGN)", snapshot.summary.averageOrderValue);
  push("Unpaid Orders", snapshot.summary.unpaidOrdersCount);
  push("Unpaid Amount at Risk (NGN)", snapshot.summary.unpaidTotal);
  push("Repeat Customer Rate (%)", `${snapshot.summary.repeatCustomerRatePct}%`);
  push("Lapsed Customers (30+d)", snapshot.summary.lapsedCustomersCount);
  push("Avg Time to Payment", formatDurationHours(snapshot.summary.avgTimeToPaymentHours));
  push("");

  push("PERFORMANCE BY CHANNEL");
  push(
    "Channel",
    "Revenue (NGN)",
    "Share (%)",
    "Orders",
    "Paid Orders",
    "Unpaid Orders",
    "Conversion (%)",
    "Avg Order (NGN)",
    "Avg Time to Payment",
  );
  for (const ch of snapshot.channels) {
    push(
      ch.channel,
      ch.revenue,
      `${ch.revenueSharePct}%`,
      ch.ordersCount,
      ch.paidCount,
      ch.unpaidCount,
      `${ch.conversionRatePct}%`,
      ch.averageOrderValue,
      formatDurationHours(ch.avgTimeToPaymentHours),
    );
  }
  push("");

  push("BEST SELLERS");
  push(
    "Product / Item",
    "Revenue (NGN)",
    "Paid Orders",
    "Unpaid Orders",
    "Avg Price (NGN)",
    "Stock Left",
  );
  for (const item of snapshot.bestSellers) {
    push(
      item.name,
      item.revenue,
      item.paidOrders,
      item.unpaidOrders,
      item.avgOrderValue,
      item.stockLeft ?? "Untracked",
    );
  }
  push("");

  push("REVENUE & PAYMENT TREND");
  push("Period", "Revenue (NGN)", "Orders", "Paid", "Repeat Rate (%)", "Avg Time to Payment (hrs)");
  for (const b of snapshot.series) {
    push(
      b.label,
      b.revenue,
      b.ordersCount,
      b.paidCount,
      `${b.repeatRatePct}%`,
      b.avgTimeToPaymentHours,
    );
  }
  push("");

  push("UNPAID & LAPSED FOLLOW-UP TARGETS");
  push("Customer", "Segment", "Channel", "Total Spent (NGN)", "Owes (NGN)", "Days Since Purchase");
  for (const c of [...snapshot.unpaidCustomers, ...snapshot.lapsedCustomers]) {
    push(
      c.name,
      c.segmentLabel,
      c.channel,
      c.totalSpent,
      c.owesAmount,
      c.daysSinceLastPurchase ?? "—",
    );
  }

  return "\uFEFF" + lines.join("\n");
}
