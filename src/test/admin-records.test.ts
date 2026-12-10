import { describe, expect, it } from "vitest";
import { requiredPermissionFor } from "@/lib/admin-permissions";
import { CreateMerchantSchema, parseRecordInput } from "@/lib/admin-records";

describe("admin workspace records", () => {
  it("rejects invalid order status and negative totals", () => {
    expect(parseRecordInput("orders", { order_number: 1, customer_name: "A", items: "x", total: 100, status: "lost" }, "create").ok).toBe(false);
    expect(parseRecordInput("products", { name: "Bag", price: -5 }, "create").ok).toBe(false);
  });
  it("update keeps only sent fields and drops unknown ones like user_id", () => {
    const r = parseRecordInput("products", { price: 2500, user_id: "evil" }, "update");
    expect(r).toEqual({ ok: true, data: { price: 2500 } });
  });
  it("requires a reason and strong password to create a merchant", () => {
    expect(CreateMerchantSchema.safeParse({ email: "a@b.co", password: "short", business_name: "X", reason: "test run" }).success).toBe(false);
    expect(CreateMerchantSchema.safeParse({ email: "a@b.co", password: "longenough1", business_name: "X", reason: "" }).success).toBe(false);
  });
  it("writes need platform.manage, reads platform.read", () => {
    expect(requiredPermissionFor("POST", "/api/admin/merchants")).toBe("platform.manage");
    expect(requiredPermissionFor("DELETE", "/api/admin/merchants/u/records/orders/x")).toBe("platform.manage");
    expect(requiredPermissionFor("GET", "/api/admin/merchants/u/records/orders")).toBe("platform.read");
  });
});
