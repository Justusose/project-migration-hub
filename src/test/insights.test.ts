import { describe, expect, it } from "vitest";
import {
  buildInsightsCsvExport,
  computeInsightsAnalytics,
  formatDurationHours,
  normalizeChannelName,
  type InsightsPaymentInput,
} from "../lib/insights";
import type { CatalogProduct } from "../lib/catalog";
import type { HydratedCustomer } from "../lib/customers-followups";

function makeCustomer(
  overrides: Partial<HydratedCustomer> & { id: string; name: string },
): HydratedCustomer {
  return {
    phone: "+2348012345678",
    email: "",
    channel: "WhatsApp",
    notes: "",
    tags: [],
    preferences: {
      deliveryArea: "Lekki",
      deliveryAddress: "14 Admiralty Way, Lekki",
      preferredChannel: "WhatsApp",
      favoriteItems: "",
      paymentPreference: "Paystack link",
      language: "English",
    },
    feedbacks: [],
    averageRating: null,
    orders: [],
    orderCount: 1,
    paidOrderCount: 1,
    totalSpent: 20000,
    owesAmount: 0,
    lastPurchaseAt: null,
    lastContactAt: "2026-11-20T10:00:00.000Z",
    daysSinceLastPurchase: 5,
    daysSinceLastContact: 5,
    optedOut: false,
    optOutReason: "",
    segments: {
      vip: false,
      repeat: false,
      lapsed: false,
      unpaid: false,
      newLead: false,
      optedOut: false,
    },
    autoCreated: false,
    createdAt: "2026-10-01T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    ...overrides,
  };
}

function makePayment(
  overrides: Partial<InsightsPaymentInput> & { orderId: string; orderNumber: number },
): InsightsPaymentInput {
  return {
    channel: "WhatsApp",
    status: "confirmed",
    paidAt: "2026-11-22T12:00:00.000Z",
    ...overrides,
  };
}

describe("insights analytics engine", () => {
  it("formats durations cleanly across minutes, hours, and days", () => {
    expect(formatDurationHours(null)).toBe("—");
    expect(formatDurationHours(0.5)).toBe("30m");
    expect(formatDurationHours(4.5)).toBe("4.5h");
    expect(formatDurationHours(48)).toBe("2d");
  });

  it("normalizes channel labels consistently", () => {
    expect(normalizeChannelName("wa business")).toBe("WhatsApp");
    expect(normalizeChannelName("IG DM")).toBe("Instagram");
    expect(normalizeChannelName("Online Shop")).toBe("Website");
    expect(normalizeChannelName("fb messenger")).toBe("Facebook");
  });

  it("computes revenue deltas, repeat rate, time to payment, channels, weekly brief, and chat signals", () => {
    const now = new Date("2026-11-26T12:00:00.000Z").getTime();
    const day = 86_400_000;

    const orders = [
      // Prior 30d period paid order for Adaeze (so Adaeze becomes a repeat buyer in current window)
      {
        id: "o1",
        order_number: 1001,
        customer_name: "Adaeze",
        items: "1x Silk Bubu Dress",
        total: 30000,
        status: "delivered",
        channel: "WhatsApp",
        created_at: new Date(now - 35 * day).toISOString(),
        updated_at: new Date(now - 35 * day + 2 * 3_600_000).toISOString(),
      },
      // Current 7d paid order for Adaeze (repeat buyer, 2h to pay)
      {
        id: "o2",
        order_number: 1002,
        customer_name: "Adaeze",
        items: "2x Silk Bubu Dress",
        total: 70000,
        status: "paid",
        channel: "WhatsApp",
        created_at: new Date(now - 2 * day).toISOString(),
        updated_at: new Date(now - 2 * day + 2 * 3_600_000).toISOString(),
      },
      // Current 7d paid order for Chidi on Instagram (4h to pay)
      {
        id: "o3",
        order_number: 1003,
        customer_name: "Chidi",
        items: "1x Linen Two-Piece",
        total: 45000,
        status: "paid",
        channel: "Instagram",
        created_at: new Date(now - 3 * day).toISOString(),
        updated_at: new Date(now - 3 * day + 4 * 3_600_000).toISOString(),
      },
      // Current 7d unpaid order for Tolu on Website
      {
        id: "o4",
        order_number: 1004,
        customer_name: "Tolu",
        items: "1x Leather Tote",
        total: 25000,
        status: "awaiting",
        channel: "Website",
        created_at: new Date(now - 1 * day).toISOString(),
        updated_at: new Date(now - 1 * day).toISOString(),
      },
    ];

    const payments: InsightsPaymentInput[] = [
      makePayment({
        orderId: "o1",
        orderNumber: 1001,
        paidAt: orders[0]!.updated_at,
      }),
      makePayment({
        orderId: "o2",
        orderNumber: 1002,
        paidAt: orders[1]!.updated_at,
      }),
      makePayment({
        orderId: "o3",
        orderNumber: 1003,
        channel: "Instagram",
        paidAt: orders[2]!.updated_at,
      }),
      makePayment({
        orderId: "o4",
        orderNumber: 1004,
        channel: "Website",
        status: "awaiting",
        paidAt: undefined,
      }),
    ];

    const customers: HydratedCustomer[] = [
      makeCustomer({
        id: "c1",
        name: "Adaeze",
        totalSpent: 100000,
        paidOrderCount: 2,
        orderCount: 2,
        segments: {
          vip: true,
          repeat: true,
          lapsed: false,
          unpaid: false,
          newLead: false,
          optedOut: false,
        },
      }),
      makeCustomer({
        id: "c2",
        name: "Chidi",
        channel: "Instagram",
        totalSpent: 45000,
        paidOrderCount: 1,
        orderCount: 1,
      }),
      makeCustomer({
        id: "c3",
        name: "Tolu",
        channel: "Website",
        totalSpent: 0,
        owesAmount: 25000,
        paidOrderCount: 0,
        orderCount: 1,
        segments: {
          vip: false,
          repeat: false,
          lapsed: false,
          unpaid: true,
          newLead: false,
          optedOut: false,
        },
      }),
      makeCustomer({
        id: "c4",
        name: "Kemi",
        totalSpent: 60000,
        paidOrderCount: 2,
        orderCount: 2,
        daysSinceLastPurchase: 42,
        segments: {
          vip: true,
          repeat: true,
          lapsed: true,
          unpaid: false,
          newLead: false,
          optedOut: false,
        },
      }),
    ];

    const catalogProducts: CatalogProduct[] = [
      {
        id: "p1",
        name: "Silk Bubu Dress",
        sku: "SB-01",
        category: "Dresses",
        description: "",
        price: 35000,
        compareAtPrice: null,
        available: true,
        trackStock: true,
        stockCount: 4,
        lowStockThreshold: 5,
        variantOptions: [],
        variants: [],
        photos: [],
        videos: [],
        sourceChannel: "manual",
        quoteNotes: "",
        createdAt: new Date(now - 20 * day).toISOString(),
        updatedAt: new Date(now - 2 * day).toISOString(),
      },
    ];

    const conversations = [
      {
        id: "cv1",
        customer_name: "Tolu",
        channel: "WhatsApp",
        mode: "you",
        updated_at: new Date(now - 3_600_000).toISOString(),
      },
      {
        id: "cv2",
        customer_name: "Chidi",
        channel: "Instagram",
        mode: "oja",
        updated_at: new Date(now - 7_200_000).toISOString(),
      },
    ];

    const messages = [
      {
        conversation_id: "cv1",
        sender: "customer",
        body: "How much is delivery fee to Lekki Phase 1?",
        created_at: "2026-11-25T14:15:00.000Z",
      },
      {
        conversation_id: "cv2",
        sender: "customer",
        body: "Please share Paystack link and size medium price",
        created_at: "2026-11-25T14:40:00.000Z",
      },
    ];

    const snapshot = computeInsightsAnalytics({
      businessName: "Zuri Essentials",
      businessType: "Women's Fashion",
      rangeDays: 30,
      nowMs: now,
      orders,
      ordersRecords: {},
      payments,
      customers,
      catalogProducts,
      conversations,
      messages,
    });

    expect(snapshot.summary.revenue).toBe(115000);
    expect(snapshot.summary.previousRevenue).toBe(30000);
    expect(snapshot.summary.revenueDeltaPct).toBe(283);
    expect(snapshot.summary.unpaidTotal).toBe(25000);
    expect(snapshot.summary.unpaidOrdersCount).toBe(1);
    expect(snapshot.summary.repeatCustomersCount).toBe(1);
    expect(snapshot.summary.buyingCustomersCount).toBe(2);
    expect(snapshot.summary.repeatCustomerRatePct).toBe(50);
    expect(snapshot.summary.avgTimeToPaymentHours).toBe(3);
    expect(snapshot.summary.medianTimeToPaymentHours).toBe(3);
    expect(snapshot.summary.fastPaySharePct).toBe(100);
    expect(snapshot.summary.lapsedCustomersCount).toBe(1);

    expect(snapshot.bestSellers[0]?.name).toBe("Silk Bubu Dress");
    expect(snapshot.bestSellers[0]?.stockLeft).toBe(4);

    expect(snapshot.weeklyBrief.weekRevenue).toBe(115000);
    expect(snapshot.weeklyBrief.oneSuggestedAction.actionRoute).toBe("/payments");
    expect(snapshot.chatSignals.unansweredCount).toBe(1);
    expect(snapshot.chatSignals.topTopics.some((t) => t.topic === "Delivery & dispatch fee")).toBe(
      true,
    );

    const csv = buildInsightsCsvExport(snapshot);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Zuri Essentials");
    expect(csv).toContain("Silk Bubu Dress");
    expect(csv).toContain("WhatsApp");
  });
});
