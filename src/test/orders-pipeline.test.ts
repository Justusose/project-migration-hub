import { describe, expect, it } from "vitest";
import {
  computeAutomaticStage,
  computeOrderTotals,
  formatLineItemsSummary,
  hydrateOrdersPipelineWorkspace,
  isDirectStorefrontOrderNotification,
  parseItemsSummaryToLineItems,
} from "../lib/orders-pipeline";
import { isPaidRevenueStatus } from "../lib/storefront-types";

describe("orders pipeline automatic stages and calculations", () => {
  it("maps all 7 pipeline stages deterministically from events", () => {
    const now = Date.now();
    const hourMs = 3600 * 1000;

    expect(
      computeAutomaticStage({
        supabaseStatus: "enquiry",
        hasOrder: false,
        itemsCount: 0,
        createdAt: new Date(now - 2 * hourMs).toISOString(),
        customerOrderCount: 0,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("enquiry");

    expect(
      computeAutomaticStage({
        supabaseStatus: "quoted",
        hasOrder: true,
        itemsCount: 2,
        quotedAt: new Date(now - 1 * hourMs).toISOString(),
        createdAt: new Date(now - 2 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("quoted");

    expect(
      computeAutomaticStage({
        supabaseStatus: "awaiting",
        hasOrder: true,
        itemsCount: 1,
        createdAt: new Date(now - 3 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("awaiting_payment");

    expect(
      computeAutomaticStage({
        supabaseStatus: "awaiting",
        hasOrder: true,
        itemsCount: 1,
        createdAt: new Date(now - 30 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("follow_up_due");

    expect(
      computeAutomaticStage({
        supabaseStatus: "paid",
        hasOrder: true,
        itemsCount: 1,
        createdAt: new Date(now - 30 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("paid");

    expect(
      computeAutomaticStage({
        supabaseStatus: "delivered",
        hasOrder: true,
        itemsCount: 1,
        deliveredAt: new Date(now - 6 * hourMs).toISOString(),
        createdAt: new Date(now - 20 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("delivered");

    expect(
      computeAutomaticStage({
        supabaseStatus: "delivered",
        hasOrder: true,
        itemsCount: 1,
        deliveredAt: new Date(now - 80 * hourMs).toISOString(),
        createdAt: new Date(now - 90 * hourMs).toISOString(),
        customerOrderCount: 1,
        hasPostDeliveryFollowUp: false,
        nowMs: now,
      }).stage,
    ).toBe("follow_up_due");

    expect(
      computeAutomaticStage({
        supabaseStatus: "delivered",
        hasOrder: true,
        itemsCount: 1,
        deliveredAt: new Date(now - 80 * hourMs).toISOString(),
        createdAt: new Date(now - 90 * hourMs).toISOString(),
        customerOrderCount: 3,
        hasPostDeliveryFollowUp: true,
        nowMs: now,
      }).stage,
    ).toBe("repeat");
  });

  it("parses and formats items with sizes and calculates delivery fee totals cleanly", () => {
    const parsed = parseItemsSummaryToLineItems("Adire Gown (Size M) ×2, Headwrap ×1", 45000);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.name).toBe("Adire Gown");
    expect(parsed[0]?.size).toBe("Size M");
    expect(parsed[0]?.qty).toBe(2);
    expect(formatLineItemsSummary(parsed)).toBe("Adire Gown (Size M) ×2, Headwrap ×1");

    const deliveryTotals = computeOrderTotals({
      items: [{ id: "1", name: "Dress", size: "L", qty: 2, unitPrice: 15000 }],
      deliveryMethod: "delivery",
      deliveryFee: 3500,
      discount: 0,
    });
    expect(deliveryTotals).toEqual({
      subtotal: 30000,
      deliveryFee: 3500,
      discount: 0,
      total: 33500,
    });

    const pickupTotals = computeOrderTotals({
      items: [{ id: "1", name: "Dress", size: "L", qty: 2, unitPrice: 15000 }],
      deliveryMethod: "pickup",
      deliveryFee: 3500,
      discount: 0,
    });
    expect(pickupTotals.deliveryFee).toBe(0);
    expect(pickupTotals.total).toBe(30000);
  });

  it("excludes cancelled, refunded, quoted, and enquiry orders from paid revenue", () => {
    expect(isPaidRevenueStatus("paid")).toBe(true);
    expect(isPaidRevenueStatus("delivery")).toBe(true);
    expect(isPaidRevenueStatus("delivered")).toBe(true);
    expect(isPaidRevenueStatus("awaiting")).toBe(false);
    expect(isPaidRevenueStatus("quoted")).toBe(false);
    expect(isPaidRevenueStatus("enquiry")).toBe(false);
    expect(isPaidRevenueStatus("cancelled")).toBe(false);
    expect(isPaidRevenueStatus("refunded")).toBe(false);
  });

  it("classifies direct storefront Paystack purchases as awaiting_payment or paid, never enquiry", () => {
    const now = Date.now();
    const createdAt = new Date(now - 30 * 60 * 1000).toISOString();

    expect(
      isDirectStorefrontOrderNotification(
        "Order #1008 (Website · Paystack)\nItems: 1 × Silk Dress\nTotal: ₦25,000",
      ),
    ).toBe(true);
    expect(isDirectStorefrontOrderNotification("[Ask about sizing]\nDo you have size 12?")).toBe(
      false,
    );

    // Case 1: Un-synced Paystack checkout (no Supabase orders row yet, but orderInquiry conversation exists)
    const awaitingResult = hydrateOrdersPipelineWorkspace({
      orders: [],
      conversations: [
        {
          id: "convo_1",
          customer_name: "Amaka Okafor",
          channel: "Website",
          created_at: createdAt,
          updated_at: createdAt,
        },
      ],
      messages: [
        {
          conversation_id: "convo_1",
          sender: "customer",
          body: "Order #1008 (Website · Paystack)\nItems: 1 × Silk Dress\nTotal: ₦25,000",
          created_at: createdAt,
        },
      ],
      customers: [{ id: "cust_1", name: "Amaka Okafor", phone: "08031112222", channel: "Website" }],
      followUps: [],
      pendingOrders: [
        {
          id: "ord_pending_1",
          orderNumber: 1008,
          customerName: "Amaka Okafor",
          customerPhone: "08031112222",
          deliveryAddress: "Lekki Phase 1",
          itemsSummary: "1 × Silk Dress · Delivery: Lekki (₦3,500)",
          total: 25000,
          status: "awaiting",
          channel: "Website · Paystack",
          paymentReference: "OJA-1008-ABC",
          createdAt,
        },
      ],
      paymentTransactions: {
        "ref:ord_pending_1": {
          key: "ref:ord_pending_1",
          orderNumber: 1008,
          customerName: "Amaka Okafor",
          customerPhone: "08031112222",
          channel: "Website · Paystack",
          itemsSummary: "1 × Silk Dress · Delivery: Lekki (₦3,500)",
          orderAmount: 25000,
          status: "awaiting",
          reference: "OJA-1008-ABC",
          createdAt,
          updatedAt: createdAt,
        },
      },
      ordersRecords: {},
      createDocToken: (key) => `tok_${key}`,
      nowMs: now,
    });

    expect(awaitingResult.cards).toHaveLength(1);
    expect(awaitingResult.cards[0]?.orderNumber).toBe(1008);
    expect(awaitingResult.cards[0]?.effectiveStage).toBe("awaiting_payment");
    expect(awaitingResult.cards.some((c) => c.effectiveStage === "enquiry")).toBe(false);

    // Case 2: Paystack payment confirmed while Supabase orders row is still "awaiting"
    const paidResult = hydrateOrdersPipelineWorkspace({
      orders: [
        {
          id: "supa_ord_1",
          order_number: 1008,
          customer_name: "Amaka Okafor",
          items: "1 × Silk Dress · Delivery: Lekki (₦3,500)",
          total: 25000,
          status: "awaiting",
          channel: "Website · Paystack",
          created_at: createdAt,
          updated_at: createdAt,
        },
      ],
      conversations: [
        {
          id: "convo_1",
          customer_name: "Amaka Okafor",
          channel: "Website",
          created_at: createdAt,
          updated_at: createdAt,
        },
      ],
      messages: [
        {
          conversation_id: "convo_1",
          sender: "customer",
          body: "Order #1008 (Website · Paystack)\nItems: 1 × Silk Dress\nTotal: ₦25,000",
          created_at: createdAt,
        },
      ],
      customers: [{ id: "cust_1", name: "Amaka Okafor", phone: "08031112222", channel: "Website" }],
      followUps: [],
      pendingOrders: [],
      paymentTransactions: {
        "ref:ord_pending_1": {
          key: "ref:ord_pending_1",
          orderNumber: 1008,
          customerName: "Amaka Okafor",
          customerPhone: "08031112222",
          channel: "Website · Paystack",
          itemsSummary: "1 × Silk Dress · Delivery: Lekki (₦3,500)",
          orderAmount: 25000,
          status: "confirmed",
          reference: "OJA-1008-ABC",
          paidAt: new Date(now - 5 * 60 * 1000).toISOString(),
          createdAt,
          updatedAt: new Date(now - 5 * 60 * 1000).toISOString(),
        },
      },
      ordersRecords: {},
      createDocToken: (key) => `tok_${key}`,
      nowMs: now,
    });

    expect(paidResult.cards).toHaveLength(1);
    expect(paidResult.cards[0]?.effectiveStage).toBe("paid");
    expect(paidResult.ordersToPromoteToPaid).toEqual(["supa_ord_1"]);
    expect(paidResult.cards.some((c) => c.effectiveStage === "enquiry")).toBe(false);

    // Case 3: Genuine chat inquiry without an order still stays in enquiry
    const inquiryResult = hydrateOrdersPipelineWorkspace({
      orders: [],
      conversations: [
        {
          id: "convo_wa",
          customer_name: "Tunde Bakare",
          channel: "WhatsApp",
          created_at: createdAt,
          updated_at: createdAt,
        },
      ],
      messages: [
        {
          conversation_id: "convo_wa",
          sender: "customer",
          body: "Hello, do you deliver to Abuja and how much for 2 yards?",
          created_at: createdAt,
        },
      ],
      customers: [],
      followUps: [],
      pendingOrders: [],
      paymentTransactions: {},
      ordersRecords: {},
      createDocToken: (key) => `tok_${key}`,
      nowMs: now,
    });

    expect(inquiryResult.cards).toHaveLength(1);
    expect(inquiryResult.cards[0]?.effectiveStage).toBe("enquiry");
  });
});
