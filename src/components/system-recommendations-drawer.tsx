import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Lightbulb,
  RefreshCw,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { computeEffectiveStock } from "@/lib/catalog";
import { naira } from "@/components/app-shell";
import {
  fetchCatalogWorkspace,
  fetchFollowUpsWorkspace,
  fetchInboxWorkspace,
  fetchInsightsWorkspace,
  fetchMyStorefrontState,
  fetchOrdersWorkspace,
  fetchSettingsWorkspace,
  generateInsightsAiAdvisor,
} from "@/lib/storefront-sync";
import type { OrderPipelineStage } from "@/lib/storefront-types";

type RecommendationLinkTarget =
  | { to: "/inbox" }
  | { to: "/orders"; search?: { stage?: string; q?: string } }
  | { to: "/payments"; search?: { tab?: string; q?: string } }
  | { to: "/customers"; search?: { segment?: string; q?: string } }
  | { to: "/follow-ups"; search?: { tab?: string } }
  | { to: "/catalog" }
  | { to: "/website" }
  | {
      to: "/settings";
      search?: {
        tab?:
          | "profile"
          | "channels"
          | "payments"
          | "templates"
          | "notifications"
          | "billing"
          | "region"
          | "privacy"
          | "security";
      };
    }
  | { to: "/insights" };

type SystemRecommendation = RecommendationLinkTarget & {
  id: string;
  priority: "high" | "medium" | "setup";
  category: string;
  title: string;
  reason: string;
  impact: string;
  actionLabel: string;
  source: "system" | "ai";
};

function RecommendationActionLink({
  rec,
  onNavigate,
}: {
  rec: SystemRecommendation;
  onNavigate: () => void;
}) {
  const cls =
    "inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#16132B] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#6039F5] whitespace-nowrap";
  const content = (
    <>
      <span>{rec.actionLabel}</span>
      <ArrowRight size={13} />
    </>
  );

  switch (rec.to) {
    case "/orders":
      return (
        <Link to="/orders" search={rec.search ?? {}} onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/payments":
      return (
        <Link to="/payments" search={rec.search ?? {}} onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/customers":
      return (
        <Link to="/customers" search={rec.search ?? {}} onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/follow-ups":
      return (
        <Link to="/follow-ups" search={rec.search ?? {}} onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/settings":
      return (
        <Link to="/settings" search={rec.search ?? {}} onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/inbox":
      return (
        <Link to="/inbox" onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/catalog":
      return (
        <Link to="/catalog" onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/website":
      return (
        <Link to="/website" onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
    case "/insights":
      return (
        <Link to="/insights" onClick={onNavigate} className={cls}>
          {content}
        </Link>
      );
  }
}

export function SystemRecommendationsDrawer() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [aiError, setAiError] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["systemRecommendations"],
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: async () => {
      const [
        insightsRes,
        ordersRes,
        inboxRes,
        followUpsRes,
        catalogRes,
        settingsRes,
        storefrontRes,
        convsRes,
      ] = await Promise.allSettled([
        fetchInsightsWorkspace(30),
        fetchOrdersWorkspace(),
        fetchInboxWorkspace(),
        fetchFollowUpsWorkspace(),
        fetchCatalogWorkspace(),
        fetchSettingsWorkspace(),
        fetchMyStorefrontState(),
        supabase.from("conversations").select("id, mode").eq("mode", "you"),
      ]);

      return {
        insights: insightsRes.status === "fulfilled" ? insightsRes.value : null,
        orders: ordersRes.status === "fulfilled" ? ordersRes.value : null,
        inbox: inboxRes.status === "fulfilled" ? inboxRes.value : null,
        followUps: followUpsRes.status === "fulfilled" ? followUpsRes.value : null,
        catalog: catalogRes.status === "fulfilled" ? catalogRes.value : null,
        settings: settingsRes.status === "fulfilled" ? settingsRes.value : null,
        storefront: storefrontRes.status === "fulfilled" ? storefrontRes.value : null,
        waitingChatsCount:
          convsRes.status === "fulfilled" && !convsRes.value.error
            ? (convsRes.value.data?.length ?? 0)
            : 0,
      };
    },
  });

  const aiMutation = useMutation({
    mutationFn: () => generateInsightsAiAdvisor(30),
    onSuccess: (res) => {
      if (res.error || !res.aiBrief) {
        setAiError(res.error || "Could not refresh AI recommendations.");
        return;
      }
      setAiError("");
      void qc.invalidateQueries({ queryKey: ["systemRecommendations"] });
      void qc.invalidateQueries({ queryKey: ["executiveDashboard"] });
    },
    onError: (err) => {
      setAiError(err instanceof Error ? err.message : "Could not refresh AI recommendations.");
    },
  });

  const recommendations = useMemo<SystemRecommendation[]>(() => {
    if (!data) return [];
    const items: SystemRecommendation[] = [];
    const summary = data.insights?.summary;
    const orderCards = data.orders?.cards ?? [];

    const stageBuckets: Record<OrderPipelineStage, { count: number; total: number }> = {
      enquiry: { count: 0, total: 0 },
      quoted: { count: 0, total: 0 },
      awaiting_payment: { count: 0, total: 0 },
      paid: { count: 0, total: 0 },
      delivered: { count: 0, total: 0 },
      follow_up_due: { count: 0, total: 0 },
      repeat: { count: 0, total: 0 },
    };

    for (const card of orderCards) {
      if (card.cancelled || card.refundFlag === "refunded") continue;
      const bucket = stageBuckets[card.effectiveStage];
      if (bucket) {
        bucket.count += 1;
        bucket.total += card.total;
      }
    }

    const unpaidCount = summary?.unpaidOrdersCount ?? stageBuckets.awaiting_payment.count;
    const unpaidTotal = summary?.unpaidTotal ?? stageBuckets.awaiting_payment.total;
    const paidReadyToDeliver = stageBuckets.paid.count;
    const paidReadyTotal = stageBuckets.paid.total;
    const waitingChats = data.waitingChatsCount;
    const pendingSuggestedRepliesCount = Object.values(
      data.inbox?.workspace.pendingSuggestions ?? {},
    ).filter((s) => s.status === "pending").length;
    const pendingFollowUpDraftsCount = (data.followUps?.drafts ?? []).filter(
      (d) => d.status === "draft",
    ).length;
    const lapsedCount = summary?.lapsedCustomersCount ?? 0;
    const lapsedSpend = summary?.lapsedAtRiskSpend ?? 0;

    const lowStockProducts = (data.catalog?.products ?? []).filter((p) => {
      if (!p.trackStock) return false;
      const eff = computeEffectiveStock(p);
      return eff.lowStock || eff.outOfStock;
    });

    if (unpaidTotal > 0 && unpaidCount > 0) {
      const topUnpaidNames = (data.insights?.unpaidCustomers ?? [])
        .slice(0, 2)
        .map((c) => c.name)
        .join(" & ");
      items.push({
        id: "sys-unpaid-recovery",
        priority: "high",
        category: "Cash collection",
        title: `Recover ${naira(unpaidTotal)} across ${unpaidCount} unpaid order${unpaidCount === 1 ? "" : "s"}`,
        reason: topUnpaidNames
          ? `${topUnpaidNames}${unpaidCount > 2 ? ` and ${unpaidCount - 2} other${unpaidCount - 2 === 1 ? "" : "s"}` : ""} still have awaiting Paystack links.`
          : "Orders are confirmed but awaiting verified Paystack payment.",
        impact: `+${naira(unpaidTotal)} cash flow`,
        actionLabel: "Chase unpaid orders",
        to: "/payments",
        search: { tab: "unpaid" },
        source: "system",
      });
    }

    if (waitingChats > 0 || pendingSuggestedRepliesCount > 0) {
      items.push({
        id: "sys-inbox-replies",
        priority: "high",
        category: "Customer response",
        title:
          waitingChats > 0
            ? `Reply to ${waitingChats} active customer chat${waitingChats === 1 ? "" : "s"}`
            : `Approve ${pendingSuggestedRepliesCount} drafted reply suggestion${pendingSuggestedRepliesCount === 1 ? "" : "s"}`,
        reason:
          pendingSuggestedRepliesCount > 0
            ? `${pendingSuggestedRepliesCount} AI reply draft${pendingSuggestedRepliesCount === 1 ? " is" : "s are"} queued and waiting for your approval in Inbox.`
            : "Unanswered WhatsApp and Instagram enquiries cool off quickly when buyers compare sellers.",
        impact: "Protects conversion",
        actionLabel: "Open Inbox",
        to: "/inbox",
        source: "system",
      });
    }

    if (paidReadyToDeliver > 0) {
      items.push({
        id: "sys-paid-dispatch",
        priority: "medium",
        category: "Fulfillment",
        title: `Dispatch ${paidReadyToDeliver} paid order${paidReadyToDeliver === 1 ? "" : "s"} (${naira(paidReadyTotal)})`,
        reason:
          "Payment is verified. Pack items, assign dispatch, and mark delivered to trigger thank-you follow-ups.",
        impact: "Faster delivery & trust",
        actionLabel: "View paid orders",
        to: "/orders",
        search: { stage: "paid" },
        source: "system",
      });
    }

    if (pendingFollowUpDraftsCount > 0) {
      items.push({
        id: "sys-followup-drafts",
        priority: "medium",
        category: "Retention",
        title: `Review ${pendingFollowUpDraftsCount} scheduled follow-up draft${pendingFollowUpDraftsCount === 1 ? "" : "s"}`,
        reason:
          "Automated nudges, thank-you messages, and reorder prompts are ready for your one-tap approval.",
        impact: "Drives repeat sales",
        actionLabel: "Approve drafts",
        to: "/follow-ups",
        source: "system",
      });
    }

    if (lapsedCount > 0) {
      items.push({
        id: "sys-lapsed-buyers",
        priority: "medium",
        category: "Win-back",
        title: `Re-engage ${lapsedCount} quiet past buyer${lapsedCount === 1 ? "" : "s"}`,
        reason: `These customers previously spent ${naira(lapsedSpend)} and have not purchased in 30+ days.`,
        impact: `${naira(lapsedSpend)} past spend`,
        actionLabel: "Run win-back rule",
        to: "/follow-ups",
        search: { tab: "rules" },
        source: "system",
      });
    }

    if (lowStockProducts.length > 0) {
      const sampleNames = lowStockProducts
        .slice(0, 2)
        .map((p) => p.name)
        .join(", ");
      items.push({
        id: "sys-low-stock",
        priority: "medium",
        category: "Inventory",
        title: `Restock ${lowStockProducts.length} low-inventory item${lowStockProducts.length === 1 ? "" : "s"}`,
        reason: `${sampleNames}${lowStockProducts.length > 2 ? ` +${lowStockProducts.length - 2} more` : ""} ${lowStockProducts.length === 1 ? "is" : "are"} at or below your low-stock threshold.`,
        impact: "Prevents missed orders",
        actionLabel: "Manage stock",
        to: "/catalog",
        source: "system",
      });
    }

    const paySetup = data.settings?.settings.payments;
    if (data.settings && !paySetup?.subaccountCode && !paySetup?.accountNumber) {
      items.push({
        id: "setup-paystack",
        priority: "setup",
        category: "Setup",
        title: "Connect your Paystack settlement bank account",
        reason:
          "Required so every order payment link verifies automatically and settles directly to your bank.",
        impact: "Stops fake alert screenshots",
        actionLabel: "Set up payouts",
        to: "/settings",
        search: { tab: "payments" },
        source: "system",
      });
    }

    const totalCatalogCount =
      (data.catalog?.products.length ?? 0) || (data.storefront?.storefront?.products.length ?? 0);
    if (data.catalog && data.storefront && totalCatalogCount === 0) {
      items.push({
        id: "setup-catalog",
        priority: "setup",
        category: "Setup",
        title: "Add your first products and delivery zones",
        reason:
          "Structured Naira pricing and area fees let you send accurate quotes and live shop checkout links.",
        impact: "Enables instant quotes",
        actionLabel: "Add products",
        to: "/catalog",
        source: "system",
      });
    } else if (data.storefront?.storefront && !data.storefront.storefront.published) {
      items.push({
        id: "setup-storefront-publish",
        priority: "setup",
        category: "Setup",
        title: "Publish your online storefront link",
        reason:
          "Your shop draft is saved, but buyers cannot browse or check out online until you publish it.",
        impact: "24/7 self-serve checkout",
        actionLabel: "Storefront setup",
        to: "/website",
        source: "system",
      });
    }

    if (data.inbox?.channels && !data.inbox.channels.whatsapp.connected) {
      items.push({
        id: "setup-whatsapp",
        priority: "setup",
        category: "Setup",
        title: "Connect your WhatsApp Business number",
        reason:
          "Link your WhatsApp number to handle inquiries, voice notes, and payment receipts from one inbox.",
        impact: "Centralizes DMs",
        actionLabel: "Connect channel",
        to: "/settings",
        search: { tab: "channels" },
        source: "system",
      });
    }

    const aiSteps = data.insights?.lastAiBrief?.recommendedNextSteps ?? [];
    for (const step of aiSteps.slice(0, 2)) {
      const duplicateCategory = items.some(
        (existing) =>
          (existing.id === "sys-unpaid-recovery" && step.category === "Revenue recovery") ||
          (existing.id === "sys-lapsed-buyers" && step.category === "Repeat buyers"),
      );
      if (!duplicateCategory) {
        items.push({
          id: `ai-${step.id}`,
          priority: step.priority === "high" ? "high" : "medium",
          category: step.category,
          title: step.title,
          reason: step.whyItMatters,
          impact: step.expectedImpact,
          actionLabel: step.actionLabel,
          to: step.actionRoute,
          source: "ai",
        });
      }
    }

    if (items.length === 0) {
      const topItem = data.insights?.bestSellers[0];
      items.push({
        id: "sys-steady-growth",
        priority: "medium",
        category: "Growth",
        title: topItem
          ? `Spotlight "${topItem.name}" to your past customers`
          : "Share your storefront link across WhatsApp Status and Instagram Bio",
        reason: topItem
          ? `"${topItem.name}" leads your recent sales at ${naira(topItem.revenue)}. Turning past buyers into repeat orders is your lowest-cost growth lever.`
          : "All chats, unpaid orders, and dispatches are caught up. Drive fresh inquiries into your checkout flow.",
        impact: "Grows repeat volume",
        actionLabel: topItem ? "Create follow-up" : "Open Storefront",
        to: topItem ? "/follow-ups" : "/website",
        source: "system",
      });
    }

    return items.filter((item) => !dismissedIds.includes(item.id));
  }, [data, dismissedIds]);

  const urgentCount = recommendations.filter((r) => r.priority === "high").length;
  const badgeCount = urgentCount > 0 ? urgentCount : recommendations.length;

  return (
    <>
      {/* Sticky right-edge trigger icon across all authenticated pages */}
      <button
        type="button"
        aria-label="Open system recommendations"
        aria-expanded={open}
        title="System recommendations"
        onClick={() => {
          setOpen(true);
          void refetch();
        }}
        className="fixed right-0 top-[44%] z-30 flex h-12 w-10 -translate-y-1/2 items-center justify-center rounded-l-xl border border-r-0 border-[#2B2552] bg-[#16132B] text-[#D8FA78] shadow-lg transition-all hover:w-11 hover:bg-[#231E44] sm:w-11 sm:hover:w-12"
      >
        <Lightbulb size={18} strokeWidth={2.1} aria-hidden="true" />
        {badgeCount > 0 && (
          <span className="absolute -left-2 -top-2 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#6039F5] px-1 text-[10px] font-bold leading-none text-white tabular-nums shadow-sm">
            {badgeCount}
          </span>
        )}
      </button>

      {/* Right-side recommendations drawer */}
      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
          onClick={() => setOpen(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="drawer-recs-title"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full max-h-dvh w-full max-w-[440px] flex-col border-l border-[#E5E2F5] bg-white text-[#16132B] shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[#E5E2F5] px-5 py-4">
              <div className="flex items-start gap-3">
                <div
                  aria-hidden="true"
                  className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#16132B] text-[#D8FA78]"
                >
                  <Lightbulb size={18} />
                </div>
                <div>
                  <h2 id="drawer-recs-title" className="text-base font-bold text-[#16132B]">
                    System recommendations
                  </h2>
                  <p className="mt-0.5 text-xs text-[#524E6E]">
                    Prioritized next decisions from your live store data
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close recommendations"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
              >
                <X size={16} />
              </button>
            </div>

            {/* Sub-toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F1EFF9] bg-[#FAF9FE] px-5 py-2.5">
              <span className="text-xs font-semibold text-[#524E6E] tabular-nums">
                {recommendations.length} recommendation{recommendations.length === 1 ? "" : "s"}
              </span>
              <div className="flex items-center gap-2">
                {data?.insights?.geminiConfigured && (
                  <button
                    type="button"
                    disabled={aiMutation.isPending}
                    onClick={() => aiMutation.mutate()}
                    className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:border-[#C6C0DE] hover:bg-[#F2EEFE] disabled:opacity-60"
                  >
                    <Sparkles size={12} className="text-[#6039F5]" />
                    <span>{aiMutation.isPending ? "Analyzing…" : "AI brief"}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isFetching}
                  onClick={() => void refetch()}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                >
                  <RefreshCw size={12} className={isFetching ? "animate-spin" : ""} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {aiError && (
              <div className="border-b border-[#FEE2E2] bg-[#FEF2F2] px-5 py-2.5 text-xs font-medium text-[#991B1B]">
                {aiError}
              </div>
            )}

            {/* Scrollable recommendations list */}
            <div className="sidebar-scroll flex-1 overflow-y-auto divide-y divide-[#F1EFF9]">
              {isLoading ? (
                <div className="space-y-3 p-5">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="h-28 animate-pulse rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]"
                    />
                  ))}
                </div>
              ) : recommendations.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <CheckCircle2 size={24} className="mx-auto text-[#16A34A]" />
                  <p className="mt-2.5 text-sm font-semibold text-[#16132B]">
                    All caught up for now
                  </p>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    New operational and growth recommendations will surface here automatically.
                  </p>
                </div>
              ) : (
                recommendations.map((rec) => {
                  const priorityMeta =
                    rec.priority === "high"
                      ? {
                          label: "Action needed",
                          textClass: "text-[#B42318]",
                          Icon: AlertTriangle,
                        }
                      : rec.priority === "setup"
                        ? {
                            label: "Setup",
                            textClass: "text-[#6039F5]",
                            Icon: Store,
                          }
                        : {
                            label: "Recommended",
                            textClass: "text-[#16A34A]",
                            Icon: CheckCircle2,
                          };
                  const PriorityIcon = priorityMeta.Icon;

                  return (
                    <div key={rec.id} className="space-y-2.5 px-5 py-4 hover:bg-[#FAF9FE]">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${priorityMeta.textClass}`}
                          >
                            <PriorityIcon size={13} aria-hidden="true" />
                            <span>{priorityMeta.label}</span>
                          </span>
                          <span aria-hidden="true" className="text-[#C6C0DE]">
                            ·
                          </span>
                          <span className="font-medium text-[#524E6E]">{rec.category}</span>
                          {rec.source === "ai" && (
                            <>
                              <span aria-hidden="true" className="text-[#C6C0DE]">
                                ·
                              </span>
                              <span className="font-medium text-[#6039F5]">AI brief</span>
                            </>
                          )}
                        </div>
                        {recommendations.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Dismiss recommendation: ${rec.title}`}
                            onClick={() => setDismissedIds((prev) => [...prev, rec.id])}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#7B7699] hover:bg-[#F2EEFE] hover:text-[#16132B]"
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>

                      <div>
                        <h3 className="text-sm font-bold text-[#16132B]">{rec.title}</h3>
                        <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">{rec.reason}</p>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-1">
                        <span className="text-xs font-semibold text-[#16132B] tabular-nums">
                          {rec.impact}
                        </span>
                        <RecommendationActionLink rec={rec} onNavigate={() => setOpen(false)} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-[#E5E2F5] bg-[#FAF9FE] px-5 py-3.5">
              {dismissedIds.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setDismissedIds([])}
                  className="text-xs font-semibold text-[#524E6E] hover:text-[#16132B] hover:underline"
                >
                  Restore dismissed ({dismissedIds.length})
                </button>
              ) : (
                <span className="text-xs text-[#524E6E]">Updated from live store data</span>
              )}
              <Link
                to="/insights"
                onClick={() => setOpen(false)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
              >
                <span>Open Insights</span>
                <ArrowRight size={13} />
              </Link>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
