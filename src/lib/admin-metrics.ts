import { getUnifiedPlanSpec, PLANS, type Plan, type UnifiedPlanSpec } from "@/lib/plans";

export type PlanId = Plan["id"];
export type WorkspaceStatus = "active" | "suspended";

export interface WorkspaceControl {
  plan: string;
  status: string;
  bonus_ad_days: number;
}

export function planById(id: string): UnifiedPlanSpec {
  return getUnifiedPlanSpec(id);
}

/** Ad days a workspace may use this month: the plan's package plus any bonus an admin granted. */
export function adDaysAllowance(control: WorkspaceControl): number {
  return planById(control.plan).adDays + Math.max(0, control.bonus_ad_days || 0);
}

/** Monthly recurring revenue in naira from active workspaces only. */
export function monthlyRecurringRevenue(controls: readonly WorkspaceControl[]): number {
  return controls
    .filter((c) => c.status === "active")
    .reduce((sum, c) => sum + planById(c.plan).price, 0);
}

export function countByPlan(controls: readonly WorkspaceControl[]): Record<PlanId, number> {
  const out: Record<PlanId, number> = { free: 0, starter: 0, growth: 0, pro: 0 };
  for (const c of controls) out[planById(c.plan).id] += 1;
  return out;
}

export function unusedPlansNote(): number {
  return PLANS.length;
}
