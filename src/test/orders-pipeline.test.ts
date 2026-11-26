import { describe, expect, it } from "vitest";
import {
  computeAutomaticStage,
  computeOrderTotals,
  formatLineItemsSummary,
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
});
