import { describe, expect, it } from "vitest";
import { PLANS } from "@/lib/plans";

describe("Pricing plans", () => {
  it("has exactly 4 plans", () => {
    expect(PLANS).toHaveLength(4);
  });
  it("has exactly 1 free plan", () => {
    expect(PLANS.filter((p) => p.price === 0)).toHaveLength(1);
  });
  it("has 3 paid plans, each with a social ads package in days", () => {
    const paid = PLANS.filter((p) => p.price > 0);
    expect(paid).toHaveLength(3);
    for (const p of paid) expect(p.adDays).toBeGreaterThan(0);
  });
});
