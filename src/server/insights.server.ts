import { GoogleGenAI, Type } from "@google/genai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../integrations/supabase/types";
import { computeEffectiveStock } from "../lib/catalog";
import {
  computeInsightsAnalytics,
  formatDurationHours,
  InsightsAiBriefSchema,
  type InsightsAiBrief,
  type InsightsAnalyticsSnapshot,
  type InsightsPaymentInput,
  type InsightsRangeDays,
  type InsightsWorkspaceResponse,
} from "../lib/insights";
import { computeSharedFeeSplit, matchPaymentStatus } from "../lib/payments-ledger";
import { formatNaira, type PaymentRecord } from "../lib/storefront-types";
import { hydrateCustomersForUser } from "./customers-followups.server";
import {
  getStorefrontByUserId,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantInsightsWorkspace,
  getTenantOrdersWorkspace,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  updateTenantInsightsWorkspace,
} from "./storefront-store.server";

export interface InsightsRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
}

const aiAdvisorRateBuckets = new Map<string, number[]>();

function checkAiAdvisorRateLimit(userId: string): boolean {
  const now = Date.now();
  const cutoff = now - 60_000;
  const recent = (aiAdvisorRateBuckets.get(userId) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= 10) {
    aiAdvisorRateBuckets.set(userId, recent);
    return false;
  }
  recent.push(now);
  aiAdvisorRateBuckets.set(userId, recent);
  return true;
}

function parseRangeDays(raw: string | number | null | undefined): InsightsRangeDays {
  const num = Number(raw);
  if (num === 7 || num === 30 || num === 90) return num;
  return 30;
}

async function buildInsightsSnapshotForUser(params: {
  userId: string;
  db: SupabaseClient<Database>;
  rangeDays: InsightsRangeDays;
}): Promise<{
  snapshot: InsightsAnalyticsSnapshot;
  deliveryZonesCount: number;
  connectedChannels: {
    whatsapp: boolean;
    instagram: boolean;
    facebook: boolean;
  };
  catalogStats: {
    totalProducts: number;
    availableProducts: number;
    lowOrOutOfStockNames: string[];
    minPrice: number;
    maxPrice: number;
  };
}> {
  const { userId, db, rangeDays } = params;

  const [customerData, ordersWs, paymentWs, catalogWs, settingsWs, channels, storefront] =
    await Promise.all([
      hydrateCustomersForUser({ userId, db }),
      getTenantOrdersWorkspace(userId),
      getTenantPaymentsWorkspace(userId),
      getTenantCatalogWorkspace(userId),
      getTenantSettingsWorkspace(userId),
      getTenantChannels(userId),
      getStorefrontByUserId(userId),
    ]);

  const txByOrderId = new Map<string, PaymentRecord>();
  const txByOrderNumber = new Map<number, PaymentRecord>();
  for (const tx of Object.values(paymentWs.transactions)) {
    if (tx.orderId) txByOrderId.set(tx.orderId, tx);
    if (tx.orderNumber) txByOrderNumber.set(tx.orderNumber, tx);
  }

  const hydratedPayments: InsightsPaymentInput[] = customerData.orders.map((ord) => {
    const orderKey = `ord:${ord.id}`;
    const storedPipeline = ordersWs.records[orderKey];
    const storedTx =
      paymentWs.transactions[orderKey] ??
      txByOrderId.get(ord.id) ??
      txByOrderNumber.get(ord.order_number);

    const orderAmount = Math.max(0, storedTx?.orderAmount || ord.total || 0);
    const feeSplit = computeSharedFeeSplit(orderAmount);
    const checkoutAmount = storedTx?.checkoutAmount || feeSplit.checkoutAmount;
    const inferredPaid =
      storedTx?.amountPaid !== undefined && storedTx.amountPaid > 0
        ? storedTx.amountPaid
        : ord.status === "paid" || ord.status === "delivery" || ord.status === "delivered"
          ? orderAmount
          : 0;

    const match = matchPaymentStatus({
      amountPaid: inferredPaid,
      expectedCheckoutAmount: checkoutAmount,
      orderAmount,
      paystackStatus: storedTx?.paystackStatus,
      expiresAt: storedTx?.expiresAt,
      supabaseOrderStatus: ord.status,
    });

    const paidAt =
      storedTx?.paidAt ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? storedPipeline?.paidAt || ord.updated_at || ord.created_at
        : undefined);

    return {
      orderId: ord.id,
      orderNumber: ord.order_number,
      channel: storedTx?.channel || storedPipeline?.channel || ord.channel || "WhatsApp",
      status: match.status,
      paidAt,
    };
  });

  const catalogProducts = Object.values(catalogWs.products);
  const lowOrOutOfStockNames = catalogProducts
    .filter((p) => {
      if (!p.trackStock) return false;
      const eff = computeEffectiveStock(p);
      return eff.outOfStock || eff.lowStock;
    })
    .slice(0, 6)
    .map((p) => p.name);

  const activePrices = catalogProducts
    .filter((p) => p.available && p.price > 0)
    .map((p) => p.price);

  const snapshot = computeInsightsAnalytics({
    businessName: customerData.shopName,
    businessType: customerData.businessType,
    rangeDays,
    orders: customerData.orders,
    ordersRecords: ordersWs.records,
    payments: hydratedPayments,
    customers: customerData.customers,
    catalogProducts,
    conversations: customerData.conversations,
    messages: customerData.messages,
  });

  return {
    snapshot,
    deliveryZonesCount: settingsWs.businessProfile.deliveryAreas.length,
    connectedChannels: {
      whatsapp: Boolean(channels?.whatsapp?.connected),
      instagram: Boolean(channels?.instagram?.connected),
      facebook: Boolean(channels?.facebook?.connected),
    },
    catalogStats: {
      totalProducts:
        catalogProducts.length > 0 ? catalogProducts.length : (storefront?.products.length ?? 0),
      availableProducts:
        catalogProducts.length > 0
          ? catalogProducts.filter((p) => p.available).length
          : (storefront?.products.filter((p) => p.visible).length ?? 0),
      lowOrOutOfStockNames,
      minPrice: activePrices.length > 0 ? Math.min(...activePrices) : 0,
      maxPrice: activePrices.length > 0 ? Math.max(...activePrices) : 0,
    },
  };
}

const AiAdvisorRequestSchema = z.object({
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30),
});

export async function handleInsightsRoute(
  request: Request,
  deps: InsightsRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  if (pathname === "/api/insights/workspace" && method === "GET") {
    const user = await deps.verifySupabaseUser(request);
    const db = deps.getUserScopedSupabaseClient(request);
    if (!user || !db) return deps.jsonResponse({ error: "Authentication required." }, 401);

    try {
      const rangeDays = parseRangeDays(url.searchParams.get("days"));
      const [{ snapshot }, insightsWs] = await Promise.all([
        buildInsightsSnapshotForUser({ userId: user.id, db, rangeDays }),
        getTenantInsightsWorkspace(user.id),
      ]);

      const response: InsightsWorkspaceResponse = {
        ...snapshot,
        lastAiBrief: insightsWs.lastAiBrief ?? null,
        geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]?.trim()),
        generatedAt: new Date().toISOString(),
      };
      return deps.jsonResponse(response);
    } catch (err) {
      return deps.jsonResponse(
        { error: err instanceof Error ? err.message : "Could not load insights workspace." },
        500,
      );
    }
  }

  if (pathname === "/api/insights/ai-advisor" && method === "POST") {
    const user = await deps.verifySupabaseUser(request);
    const db = deps.getUserScopedSupabaseClient(request);
    if (!user || !db) return deps.jsonResponse({ error: "Authentication required." }, 401);

    if (!checkAiAdvisorRateLimit(user.id)) {
      return deps.jsonResponse(
        { error: "Too many advisor requests. Please wait a minute and try again." },
        429,
      );
    }

    const apiKey = process.env["GEMINI_API_KEY"]?.trim();
    if (!apiKey) {
      return deps.jsonResponse(
        {
          error:
            "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate AI growth recommendations.",
        },
        503,
      );
    }

    let rawBody: unknown = {};
    try {
      rawBody = await request.json();
    } catch {
      rawBody = {};
    }
    const parsedBody = AiAdvisorRequestSchema.safeParse(rawBody);
    const rangeDays: InsightsRangeDays = parsedBody.success ? parsedBody.data.days : 30;

    try {
      const { snapshot, deliveryZonesCount, connectedChannels, catalogStats } =
        await buildInsightsSnapshotForUser({ userId: user.id, db, rangeDays });

      const {
        summary,
        weeklyBrief,
        channels,
        bestSellers,
        unpaidCustomers,
        lapsedCustomers,
        chatSignals,
      } = snapshot;

      const channelLines =
        channels
          .map(
            (c) =>
              `- ${c.channel}: ${formatNaira(c.revenue)} (${c.revenueSharePct}% share), ${c.ordersCount} orders (${c.paidCount} paid, ${c.conversionRatePct}% conversion), ${c.inquiriesCount} inquiries, avg pay ${formatDurationHours(c.avgTimeToPaymentHours)}`,
          )
          .join("\n") || "No orders by channel yet.";

      const bestSellerLines =
        bestSellers
          .slice(0, 5)
          .map(
            (b) =>
              `- ${b.name}: ${formatNaira(b.revenue)} (${b.paidOrders} paid, ${b.unpaidOrders} unpaid${b.stockLeft !== null ? `, ${b.stockLeft} left` : ""})`,
          )
          .join("\n") || "No sales items recorded yet.";

      const topicLines =
        chatSignals.topTopics.map((t) => `${t.topic} (${t.mentions} mentions)`).join(", ") ||
        "No recurring topics detected yet";

      const excerptLines =
        chatSignals.recentCustomerExcerpts
          .slice(0, 6)
          .map((e) => `- [${e.channel}] ${e.customerName}: "${e.body}"`)
          .join("\n") || "No recent customer chat messages recorded yet.";

      const unpaidLines =
        unpaidCustomers
          .slice(0, 4)
          .map((u) => `${u.name} owes ${formatNaira(u.owesAmount)} (${u.channel})`)
          .join("; ") || "None";

      const lapsedLines =
        lapsedCustomers
          .slice(0, 4)
          .map(
            (l) =>
              `${l.name} (${formatNaira(l.totalSpent)} past spend, ${l.daysSinceLastPurchase ?? "30+"}d quiet)`,
          )
          .join("; ") || "None";

      const prompt = `Analyze this Nigerian SME business and return concrete, practical next steps grounded in FOUR inputs: (1) industry benchmarks for ${snapshot.businessType}, (2) social media & channel trends (WhatsApp status/broadcast, Instagram Reels/DMs, storefront links), (3) customer buying & payment behavior, and (4) live customer chat history.

BUSINESS & INDUSTRY CONTEXT:
- Business: ${snapshot.businessName}
- Industry / Category: ${snapshot.businessType}
- Analysis window: Last ${rangeDays} days
- Catalog: ${catalogStats.totalProducts} total items (${catalogStats.availableProducts} active), price range ${catalogStats.minPrice > 0 ? `${formatNaira(catalogStats.minPrice)}–${formatNaira(catalogStats.maxPrice)}` : "Unpriced"}, ${deliveryZonesCount} configured delivery zones
- Low/out of stock items: ${catalogStats.lowOrOutOfStockNames.join(", ") || "None flagged"}

REVENUE & WEEKLY PERFORMANCE:
- Period Revenue Collected: ${formatNaira(summary.revenue)} (previous period: ${formatNaira(summary.previousRevenue)}${summary.revenueDeltaPct !== null ? `, change: ${summary.revenueDeltaPct >= 0 ? "+" : ""}${summary.revenueDeltaPct}%` : ""})
- Last 7d Revenue: ${formatNaira(weeklyBrief.weekRevenue)} across ${weeklyBrief.weekPaidOrdersCount} paid orders
- Average Order Value: ${formatNaira(summary.averageOrderValue)}
- Unpaid Orders at Risk: ${summary.unpaidOrdersCount} orders totaling ${formatNaira(summary.unpaidTotal)} (${unpaidLines})

CUSTOMER BEHAVIOR & PAYMENT SPEED:
- Total customers: ${summary.totalCustomers}; Buying customers in window: ${summary.buyingCustomersCount}
- Repeat buyers: ${summary.repeatCustomersCount} (${summary.repeatCustomerRatePct}% repeat rate)
- Avg Time to Payment: ${formatDurationHours(summary.avgTimeToPaymentHours)} (Median: ${formatDurationHours(summary.medianTimeToPaymentHours)}; Paid within 24h: ${summary.fastPaySharePct ?? 0}%)
- Lapsed buyers (30+ days inactive): ${summary.lapsedCustomersCount} worth ${formatNaira(summary.lapsedAtRiskSpend)} past spend (${lapsedLines})

SOCIAL MEDIA & CHANNEL PERFORMANCE:
- Connected APIs: WhatsApp=${connectedChannels.whatsapp ? "Connected" : "Manual"}, Instagram=${connectedChannels.instagram ? "Connected" : "Manual"}, Facebook=${connectedChannels.facebook ? "Connected" : "Manual"}
${channelLines}

BEST SELLERS:
${bestSellerLines}

CUSTOMER CHAT HISTORY SIGNALS:
- Total threads: ${chatSignals.totalConversations} (${chatSignals.unansweredCount} currently waiting for seller reply)
- Peak customer chat window: ${chatSignals.peakHourLabel}
- Recurring customer chat topics: ${topicLines}
- Recent customer messages:
${excerptLines}

Generate concise, actionable Nigerian SME retail recommendations referencing the real Naira numbers, product names, channels, and customer topics above. Choose each actionRoute strictly from: /inbox, /orders, /payments, /customers, /follow-ups, /catalog, /website.`;

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          systemInstruction:
            "You are a practical growth strategist for Nigerian SME merchants selling on WhatsApp, Instagram, Facebook, and their web storefront. Ground every note in the seller's exact metrics, industry realities in Nigeria (WhatsApp Status drops, Instagram Reels social proof, Paystack link urgency before cart abandonment, delivery fee transparency), customer retention patterns, and chat history signals. Never invent fake numbers. Keep copy crisp, warm, direct, and Naira-formatted (₦).",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: { type: Type.STRING },
              industryBenchmarkNote: { type: Type.STRING },
              socialMediaTrendNote: { type: Type.STRING },
              customerBehaviorInsight: { type: Type.STRING },
              chatHistorySignal: { type: Type.STRING },
              weeklyOneAction: { type: Type.STRING },
              recommendedNextSteps: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.STRING },
                    priority: { type: Type.STRING, enum: ["high", "medium", "low"] },
                    category: {
                      type: Type.STRING,
                      enum: [
                        "Revenue recovery",
                        "Repeat buyers",
                        "Social & chat conversion",
                        "Catalog & pricing",
                      ],
                    },
                    title: { type: Type.STRING },
                    whyItMatters: { type: Type.STRING },
                    expectedImpact: { type: Type.STRING },
                    actionLabel: { type: Type.STRING },
                    actionRoute: {
                      type: Type.STRING,
                      enum: [
                        "/inbox",
                        "/orders",
                        "/payments",
                        "/customers",
                        "/follow-ups",
                        "/catalog",
                        "/website",
                      ],
                    },
                  },
                  required: [
                    "id",
                    "priority",
                    "category",
                    "title",
                    "whyItMatters",
                    "expectedImpact",
                    "actionLabel",
                    "actionRoute",
                  ],
                },
              },
            },
            required: [
              "headline",
              "industryBenchmarkNote",
              "socialMediaTrendNote",
              "customerBehaviorInsight",
              "chatHistorySignal",
              "weeklyOneAction",
              "recommendedNextSteps",
            ],
          },
        },
      });

      const text = response.text?.trim();
      if (!text) {
        return deps.jsonResponse(
          { error: "AI returned an empty analysis. Please try again." },
          502,
        );
      }

      const rawJson = JSON.parse(text) as Record<string, unknown>;
      const parsedAi = InsightsAiBriefSchema.safeParse({
        ...rawJson,
        generatedAt: new Date().toISOString(),
        modelUsed: "gemini-4-hydrogen",
        rangeDays,
      });

      if (!parsedAi.success) {
        return deps.jsonResponse(
          { error: "AI response format could not be verified. Please regenerate." },
          502,
        );
      }

      const aiBrief: InsightsAiBrief = parsedAi.data;
      await updateTenantInsightsWorkspace(user.id, (cur) => ({
        ...cur,
        lastAiBrief: aiBrief,
      }));

      return deps.jsonResponse({ aiBrief });
    } catch (err) {
      console.error("[insights/ai-advisor]", err);
      const message =
        err instanceof Error ? err.message : "Could not generate AI recommendations right now.";
      return deps.jsonResponse({ error: message }, 502);
    }
  }

  return null;
}
