import { describe, expect, it } from "vitest";
import { adDaysAllowance, countByPlan, monthlyRecurringRevenue } from "@/lib/admin-metrics";

describe("admin metrics", () => {
  it("ad-day allowance is the plan package plus admin bonus", () => {
    expect(adDaysAllowance({ plan: "growth", status: "active", bonus_ad_days: 2 })).toBe(9);
    expect(adDaysAllowance({ plan: "free", status: "active", bonus_ad_days: 0 })).toBe(0);
  });
  it("plan revenue counts only active workspaces", () => {
    const controls = [
      { plan: "starter", status: "active", bonus_ad_days: 0 },
      { plan: "pro", status: "active", bonus_ad_days: 0 },
      { plan: "growth", status: "suspended", bonus_ad_days: 0 },
      { plan: "free", status: "active", bonus_ad_days: 0 },
    ];
    expect(monthlyRecurringRevenue(controls)).toBe(42500);
    expect(countByPlan(controls)).toEqual({ free: 1, starter: 1, growth: 1, pro: 1 });
  });
});
