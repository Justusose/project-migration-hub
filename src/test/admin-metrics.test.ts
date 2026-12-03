import { describe, expect, it } from "vitest";
import {
  adDaysAllowance,
  countByPlan,
  monthlyRecurringRevenue,
  planById,
} from "@/lib/admin-metrics";
import { normalizePlanId, UNIFIED_PLAN_SPECS } from "@/lib/plans";
import { BillingWorkspaceSchema } from "@/lib/storefront-types";
import { escapeCsvCell, formatSafeCsv } from "@/server/admin.server";

describe("admin metrics & unified plans", () => {
  it("ad-day allowance is the plan package plus admin bonus", () => {
    expect(adDaysAllowance({ plan: "growth", status: "active", bonus_ad_days: 2 })).toBe(9);
    expect(adDaysAllowance({ plan: "free", status: "active", bonus_ad_days: 0 })).toBe(0);
    expect(adDaysAllowance({ plan: "business", status: "active", bonus_ad_days: 1 })).toBe(15);
  });

  it("plan revenue counts only active workspaces and normalizes legacy business -> pro", () => {
    const controls = [
      { plan: "starter", status: "active", bonus_ad_days: 0 },
      { plan: "pro", status: "active", bonus_ad_days: 0 },
      { plan: "business", status: "active", bonus_ad_days: 0 },
      { plan: "growth", status: "suspended", bonus_ad_days: 0 },
      { plan: "free", status: "active", bonus_ad_days: 0 },
    ];
    expect(monthlyRecurringRevenue(controls)).toBe(77500);
    expect(countByPlan(controls)).toEqual({ free: 1, starter: 1, growth: 1, pro: 2 });
  });

  it("unifies billing workspace schema and plan helpers on free/starter/growth/pro", () => {
    expect(UNIFIED_PLAN_SPECS.map((p) => p.id)).toEqual(["free", "starter", "growth", "pro"]);
    expect(normalizePlanId("business")).toBe("pro");
    expect(planById("business").monthlyCredits).toBe(10000);

    const parsed = BillingWorkspaceSchema.parse({ planId: "business" });
    expect(parsed.planId).toBe("pro");
  });

  it("neutralizes CSV spreadsheet formula injection payloads", () => {
    expect(escapeCsvCell("=CMD('calc')")).toBe(`"'=CMD('calc')"`);
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe(`"'+SUM(A1:A2)"`);
    expect(escapeCsvCell("-1+1")).toBe(`"'-1+1"`);
    expect(escapeCsvCell("@evil")).toBe(`"'@evil"`);

    const csv = formatSafeCsv(["Merchant", "Notes"], [["Shop A", "=2+2"]]);
    expect(csv).toBe(`Merchant,Notes\r\nShop A,"'=2+2"`);
  });
});
