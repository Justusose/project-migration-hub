import { describe, expect, it } from "vitest";
import { aggregateInventoryLines, resolveCheckoutDeliveryFee } from "../lib/checkout-inventory";

describe("checkout quantities and delivery", () => {
  it("aggregates repeated product lines before checking inventory", () => {
    expect(aggregateInventoryLines([{ productId: "last-item", qty: 1 }, { productId: "last-item", qty: 2 }])).toEqual([{ productId: "last-item", qty: 3 }]);
  });
  it("aggregates repeated variants without mixing different variants", () => {
    expect(aggregateInventoryLines([{ productId: "shirt", variantId: "M", qty: 1 }, { productId: "shirt", variantId: "M", qty: 1 }, { productId: "shirt", variantId: "L", qty: 1 }])).toEqual([{ productId: "shirt", variantId: "L", qty: 1 }, { productId: "shirt", variantId: "M", qty: 2 }]);
  });
  it("rejects invalid stock quantities rather than clamping them", () => {
    expect(() => aggregateInventoryLines([{ productId: "shirt", qty: -1 }])).toThrow();
  });
  it("rejects unknown delivery areas instead of charging zero", () => {
    expect(() => resolveCheckoutDeliveryFee("delivery", "unknown", [{ id: "lagos", zone: "Lagos", fee: 2500 }])).toThrow("supported delivery area");
  });
  it("requires a delivery area for delivery orders", () => {
    expect(() => resolveCheckoutDeliveryFee("delivery", undefined, [])).toThrow();
  });
  it("uses the configured delivery fee", () => {
    expect(resolveCheckoutDeliveryFee("delivery", "lagos", [{ id: "lagos", zone: "Lagos", fee: 2500 }])).toBe(2500);
  });
  it("permits explicitly configured free delivery", () => {
    expect(resolveCheckoutDeliveryFee("delivery", "lagos", [{ id: "lagos", zone: "Lagos", fee: 0 }])).toBe(0);
  });
  it("keeps pickup free without requiring a delivery area", () => {
    expect(resolveCheckoutDeliveryFee("pickup", undefined, [])).toBe(0);
  });
});