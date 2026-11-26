import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Columns3,
  List,
  MapPin,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Store,
  Truck,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { OrderCreateModal } from "@/components/order-create-modal";
import { OrderDetailDrawer } from "@/components/order-detail-drawer";
import { isPaidRevenueStatus, type OrderPipelineStage } from "@/lib/storefront-types";
import { PIPELINE_STAGES, STAGE_META_MAP, type HydratedPipelineOrder } from "@/lib/orders-pipeline";
import { fetchOrdersWorkspace, updatePipelineOrder } from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/orders")({
  validateSearch: (search: Record<string, unknown>): { stage?: string; q?: string } => ({
    ...(typeof search["stage"] === "string" ? { stage: search["stage"] } : {}),
    ...(typeof search["q"] === "string" ? { q: search["q"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Oja orders pipeline" },
      {
        name: "description",
        content:
          "Track every enquiry, quote, payment, delivery fee and repeat buyer in one pipeline.",
      },
      { property: "og:title", content: "Oja orders pipeline" },
      {
        property: "og:description",
        content:
          "Track every enquiry, quote, payment, delivery fee and repeat buyer in one pipeline.",
      },
    ],
  }),
  component: OrdersPage,
});

function formatRelativeTime(iso?: string): string {
  if (!iso) return "";
  const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (Number.isNaN(diffMin)) return "";
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}

function OrdersPage() {
  const searchParams = Route.useSearch();
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const initialStageParam = PIPELINE_STAGES.some((s) => s.id === searchParams.stage)
    ? (searchParams.stage as OrderPipelineStage)
    : "all";

  const [stageFilter, setStageFilter] = useState<"all" | OrderPipelineStage>(initialStageParam);
  const [searchQuery, setSearchQuery] = useState(searchParams.q ?? "");
  const [channelFilter, setChannelFilter] = useState("all");
  const [flagFilter, setFlagFilter] = useState<"active" | "all" | "flagged">("active");
  const [viewMode, setViewMode] = useState<"board" | "list">("board");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [quickBusyKey, setQuickBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3400);
  };

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["ordersWorkspace"],
    queryFn: fetchOrdersWorkspace,
    refetchInterval: 20000,
  });

  const { data: dbCustomers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error: err } = await supabase
        .from("customers")
        .select("id,name,phone")
        .order("name");
      if (err) throw err;
      return data ?? [];
    },
  });

  const cards = useMemo(() => workspace?.cards ?? [], [workspace?.cards]);
  const deliveryAreas = workspace?.deliveryAreas ?? [];
  const products = workspace?.products ?? [];

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((card) => {
      if (flagFilter === "active" && (card.cancelled || card.refundFlag === "refunded")) {
        return false;
      }
      if (flagFilter === "flagged" && !card.cancelled && card.refundFlag === "none") {
        return false;
      }
      if (channelFilter !== "all") {
        if (!card.channel.toLowerCase().includes(channelFilter.toLowerCase())) {
          return false;
        }
      }
      if (q) {
        const itemsText = card.items.map((i) => `${i.name} ${i.size}`).join(" ");
        const haystack = [
          card.customerName,
          card.customerPhone,
          card.orderNumber ? `#${card.orderNumber}` : "enquiry",
          card.channel,
          card.deliveryArea,
          itemsText,
          card.notes,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [cards, channelFilter, flagFilter, searchQuery]);

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = { all: filteredCards.length };
    for (const s of PIPELINE_STAGES) counts[s.id] = 0;
    for (const c of filteredCards) {
      counts[c.effectiveStage] = (counts[c.effectiveStage] ?? 0) + 1;
    }
    return counts;
  }, [filteredCards]);

  const visibleCards = useMemo(() => {
    if (stageFilter === "all") return filteredCards;
    return filteredCards.filter((c) => c.effectiveStage === stageFilter);
  }, [filteredCards, stageFilter]);

  const visibleColumns = useMemo(() => {
    if (stageFilter === "all") return PIPELINE_STAGES;
    return PIPELINE_STAGES.filter((s) => s.id === stageFilter);
  }, [stageFilter]);

  const selectedCard = useMemo(
    () => cards.find((c) => c.key === selectedKey) ?? null,
    [cards, selectedKey],
  );

  // Summary KPIs
  const kpis = useMemo(() => {
    const activeOrders = cards.filter((c) => !c.cancelled && c.refundFlag !== "refunded");
    const paidValue = activeOrders
      .filter((c) => c.orderId && isPaidRevenueStatus(c.supabaseStatus))
      .reduce((sum, c) => sum + c.total, 0);
    const awaitingList = activeOrders.filter((c) => c.supabaseStatus === "awaiting");
    const awaitingTotal = awaitingList.reduce((sum, c) => sum + c.total, 0);
    const readyDeliverCount = activeOrders.filter((c) => c.effectiveStage === "paid").length;
    const followUpCount = activeOrders.filter((c) => c.effectiveStage === "follow_up_due").length;

    return {
      paidValue,
      awaitingCount: awaitingList.length,
      awaitingTotal,
      readyDeliverCount,
      followUpCount,
    };
  }, [cards]);

  const handleQuickMarkDelivered = async (card: HydratedPipelineOrder) => {
    setQuickBusyKey(card.key);
    const { data, error: err } = await updatePipelineOrder({
      key: card.key,
      action: "mark_delivered",
    });
    setQuickBusyKey(null);
    if (err || !data) {
      showToast(err || "Could not mark delivered.");
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["ordersWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["orders"] }),
      qc.invalidateQueries({ queryKey: ["dashboard"] }),
    ]);
    showToast(`Order #${card.orderNumber ?? ""} marked delivered`);
  };

  return (
    <AppShell
      title="Orders pipeline"
      intro="Every enquiry, price quote, payment, delivery fee and repeat buyer from first message to repeat order."
      headerAction={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#B7C6BE] bg-white px-3.5 text-sm font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
            aria-label="Refresh pipeline"
          >
            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            New order / quote
          </button>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="fixed bottom-4 right-4 z-50 rounded-xl bg-[#08392C] px-4 py-3 text-sm font-semibold text-white shadow-lg"
        >
          {toast}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-[#F2B8B5] bg-[#FEF2F2] px-4 py-3 text-sm text-[#B42318]"
        >
          Could not load pipeline: {error instanceof Error ? error.message : "Unknown error"}
        </div>
      )}

      {/* KPI summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <button
          type="button"
          onClick={() => setStageFilter("all")}
          className="rounded-xl border border-[#DCE6E0] bg-white p-3.5 text-left hover:border-[#0B7A5A] transition-colors"
        >
          <span className="block text-xs font-medium text-[#4B5B54]">Paid & fulfilled</span>
          <span className="mt-1 block font-display text-xl font-bold text-[#0E1B16] font-mono tabular-nums">
            {naira(kpis.paidValue)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setStageFilter("awaiting_payment")}
          className="rounded-xl border border-[#DCE6E0] bg-white p-3.5 text-left hover:border-[#0B7A5A] transition-colors"
        >
          <span className="block text-xs font-medium text-[#4B5B54]">
            Awaiting payment ({kpis.awaitingCount})
          </span>
          <span className="mt-1 block font-display text-xl font-bold text-[#92400E] font-mono tabular-nums">
            {naira(kpis.awaitingTotal)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setStageFilter("paid")}
          className="rounded-xl border border-[#DCE6E0] bg-white p-3.5 text-left hover:border-[#0B7A5A] transition-colors"
        >
          <span className="block text-xs font-medium text-[#4B5B54]">Ready to deliver</span>
          <span className="mt-1 block font-display text-xl font-bold text-[#0B7A5A] font-mono tabular-nums">
            {kpis.readyDeliverCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setStageFilter("follow_up_due")}
          className="rounded-xl border border-[#DCE6E0] bg-white p-3.5 text-left hover:border-[#0B7A5A] transition-colors"
        >
          <span className="block text-xs font-medium text-[#4B5B54]">Follow-up due</span>
          <span className="mt-1 block font-display text-xl font-bold text-[#C2410C] font-mono tabular-nums">
            {kpis.followUpCount}
          </span>
        </button>
      </div>

      {/* Compact Command Bar & Pipeline Stage Rail */}
      <div className="rounded-xl border border-[#DCE6E0] bg-white mb-4 overflow-hidden">
        <div className="p-2.5 sm:p-3 flex flex-col lg:flex-row lg:items-center gap-2">
          {/* Search + View Switcher on one compact top row */}
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#4B5B54]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search customer, #order, item..."
                className="w-full h-10 rounded-lg border border-transparent bg-[#F4F7F5] pl-9 pr-3 text-sm text-[#0E1B16] placeholder:text-[#64748B] focus:border-[#0B7A5A] focus:bg-white focus:outline-none transition-colors"
              />
            </div>

            <div
              className="inline-flex shrink-0 items-center rounded-lg bg-[#F4F7F5] p-1 border border-[#E5ECE8]"
              role="group"
              aria-label="Pipeline view mode"
            >
              <button
                type="button"
                onClick={() => setViewMode("board")}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-all ${
                  viewMode === "board"
                    ? "bg-white text-[#08392C] shadow-xs"
                    : "text-[#4B5B54] hover:text-[#0E1B16]"
                }`}
              >
                <Columns3 className="h-3.5 w-3.5" />
                <span>Board</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-all ${
                  viewMode === "list"
                    ? "bg-white text-[#08392C] shadow-xs"
                    : "text-[#4B5B54] hover:text-[#0E1B16]"
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span>List</span>
              </button>
            </div>
          </div>

          {/* Balanced 2-column filters on mobile, inline on desktop */}
          <div className="grid grid-cols-2 lg:flex items-center gap-2 shrink-0">
            <div className="relative">
              <select
                aria-label="Filter by channel"
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="w-full h-9 appearance-none rounded-lg border border-[#DCE6E0] bg-white pl-3 pr-8 text-xs font-semibold text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
              >
                <option value="all">All channels</option>
                <option value="WhatsApp">WhatsApp</option>
                <option value="Instagram">Instagram</option>
                <option value="Facebook">Facebook</option>
                <option value="Website">Website</option>
                <option value="Walk-in">Walk-in</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#4B5B54]" />
            </div>

            <div className="relative">
              <select
                aria-label="Filter cancelled or refunded"
                value={flagFilter}
                onChange={(e) => setFlagFilter(e.target.value as "active" | "all" | "flagged")}
                className="w-full h-9 appearance-none rounded-lg border border-[#DCE6E0] bg-white pl-3 pr-8 text-xs font-semibold text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
              >
                <option value="active">Active pipeline</option>
                <option value="all">All + archived</option>
                <option value="flagged">Cancelled / refund</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#4B5B54]" />
            </div>
          </div>
        </div>

        {/* Scrollbar-free underline stage rail with right swipe fade */}
        <div className="relative border-t border-[#E5ECE8] bg-[#FAFCFB]">
          <div
            className="no-scrollbar flex items-center gap-1 overflow-x-auto px-2.5 sm:px-3 pr-8"
            role="tablist"
            aria-label="Pipeline stages"
          >
            <button
              type="button"
              role="tab"
              aria-selected={stageFilter === "all"}
              onClick={() => setStageFilter("all")}
              className={`inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                stageFilter === "all"
                  ? "border-[#0B7A5A] text-[#08392C]"
                  : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
              }`}
            >
              <span>All stages</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                  stageFilter === "all" ? "bg-[#0B7A5A] text-white" : "bg-[#EAEFED] text-[#4B5B54]"
                }`}
              >
                {stageCounts["all"] ?? 0}
              </span>
            </button>

            {PIPELINE_STAGES.map((stage) => {
              const active = stageFilter === stage.id;
              const count = stageCounts[stage.id] ?? 0;
              return (
                <button
                  key={stage.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStageFilter(stage.id)}
                  className={`inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                    active
                      ? "border-[#0B7A5A] text-[#08392C]"
                      : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${stage.accentDot}`} />
                  <span>{stage.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                      active ? "bg-[#E5F2EC] text-[#08392C]" : "bg-[#EAEFED] text-[#4B5B54]"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-[#FAFCFB] to-transparent"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="rounded-xl border border-[#DCE6E0] bg-white p-8 text-sm text-[#4B5B54]">
          Loading pipeline…
        </div>
      ) : visibleCards.length === 0 ? (
        <div className="rounded-xl border border-[#DCE6E0] bg-white p-6">
          <Empty>
            No orders or enquiries match this filter. Tap{" "}
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="font-semibold text-[#0B7A5A] underline"
            >
              New order / quote
            </button>{" "}
            to add one.
          </Empty>
        </div>
      ) : viewMode === "board" ? (
        <div
          className={`grid gap-3.5 ${
            visibleColumns.length === 1
              ? "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
              : "no-scrollbar snap-x snap-mandatory grid-flow-col auto-cols-[minmax(285px,315px)] overflow-x-auto pb-4"
          }`}
        >
          {visibleColumns.map((col) => {
            const colCards = filteredCards.filter((c) => c.effectiveStage === col.id);
            const colTotal = colCards.reduce((sum, c) => sum + c.total, 0);

            if (stageFilter !== "all") {
              // Single-stage grid renders cards directly across columns
              return colCards.map((card) => (
                <PipelineOrderCard
                  key={card.key}
                  card={card}
                  busy={quickBusyKey === card.key}
                  onOpen={() => setSelectedKey(card.key)}
                  onQuickDeliver={() => void handleQuickMarkDelivered(card)}
                />
              ));
            }

            return (
              <section
                key={col.id}
                aria-label={col.label}
                className="snap-center flex flex-col rounded-2xl border border-[#DCE6E0] bg-[#FAFCFB] min-h-[380px] max-h-[75vh]"
              >
                <header className="flex items-center justify-between gap-2 border-b border-[#E5ECE8] bg-white rounded-t-2xl px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${col.accentDot}`} />
                      <h2 className="font-display text-sm font-bold text-[#0E1B16] truncate">
                        {col.label}
                      </h2>
                      <span className="font-mono text-xs font-semibold text-[#4B5B54] tabular-nums">
                        {colCards.length}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] font-mono text-[#4B5B54] tabular-nums">
                      {colTotal > 0 ? naira(colTotal) : "—"}
                    </p>
                  </div>
                </header>

                <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
                  {colCards.length === 0 ? (
                    <p className="px-2 py-6 text-center text-xs text-[#64748B]">
                      {col.description}
                    </p>
                  ) : (
                    colCards.map((card) => (
                      <PipelineOrderCard
                        key={card.key}
                        card={card}
                        busy={quickBusyKey === card.key}
                        onOpen={() => setSelectedKey(card.key)}
                        onQuickDeliver={() => void handleQuickMarkDelivered(card)}
                      />
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        /* Compact List / Table View */
        <div className="rounded-2xl border border-[#DCE6E0] bg-white overflow-hidden">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E5ECE8] bg-[#FAFCFB] text-xs font-semibold text-[#4B5B54]">
                  <th className="px-4 py-3">Order / Customer</th>
                  <th className="px-4 py-3">Items & sizes</th>
                  <th className="px-4 py-3">Delivery & area</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-4 py-3 text-right">Totals</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF3F0] text-sm">
                {visibleCards.map((card) => {
                  const meta = STAGE_META_MAP[card.effectiveStage];
                  return (
                    <tr
                      key={card.key}
                      onClick={() => setSelectedKey(card.key)}
                      className="cursor-pointer hover:bg-[#FAFCFB] transition-colors"
                    >
                      <td className="px-4 py-3.5 align-top">
                        <div className="font-semibold text-[#0E1B16]">
                          {card.orderNumber ? `#${card.orderNumber} · ` : ""}
                          {card.customerName}
                        </div>
                        <div className="mt-0.5 text-xs text-[#4B5B54]">
                          {card.channel} · {formatRelativeTime(card.updatedAt)}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top max-w-[260px]">
                        {card.items.length > 0 ? (
                          <div className="space-y-0.5 text-xs text-[#0E1B16]">
                            {card.items.slice(0, 3).map((it) => (
                              <div key={it.id} className="truncate">
                                {it.name}
                                {it.size ? (
                                  <span className="text-[#4B5B54]"> ({it.size})</span>
                                ) : null}{" "}
                                <span className="font-mono text-[#4B5B54]">×{it.qty}</span>
                              </div>
                            ))}
                            {card.items.length > 3 && (
                              <div className="text-[#4B5B54]">+{card.items.length - 3} more</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-[#4B5B54]">
                            {card.latestMessagePreview || "Service / product inquiry"}
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top text-xs text-[#0E1B16]">
                        <div>
                          {card.deliveryMethod === "pickup" ? "Store pickup" : "Delivery"}
                          {card.deliveryArea ? ` · ${card.deliveryArea}` : ""}
                        </div>
                        <div className="mt-0.5 font-mono text-[#4B5B54] tabular-nums">
                          Fee: {naira(card.deliveryFee)}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 align-top">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold ${meta.badgeBg} ${meta.badgeText}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.accentDot}`} />
                          {meta.label}
                        </span>
                        {(card.cancelled || card.refundFlag !== "none") && (
                          <div className="mt-1 text-[11px] font-semibold text-[#B42318]">
                            {card.cancelled ? "Cancelled" : `Refund: ${card.refundFlag}`}
                          </div>
                        )}
                      </td>

                      <td className="px-4 py-3.5 align-top text-right font-mono tabular-nums">
                        <div className="font-bold text-[#0E1B16]">
                          {card.total > 0 ? naira(card.total) : "Quote"}
                        </div>
                        {card.deliveryFee > 0 && (
                          <div className="text-[11px] text-[#4B5B54]">
                            incl. {naira(card.deliveryFee)} deliv
                          </div>
                        )}
                      </td>

                      <td
                        className="px-4 py-3.5 align-top text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {card.effectiveStage === "paid" ? (
                          <button
                            type="button"
                            disabled={quickBusyKey === card.key}
                            onClick={() => void handleQuickMarkDelivered(card)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#0B7A5A] px-3 text-xs font-semibold text-white hover:bg-[#08614A]"
                          >
                            <Check className="h-3.5 w-3.5" /> Mark delivered
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setSelectedKey(card.key)}
                            className="inline-flex min-h-[36px] items-center rounded-lg border border-[#C6D5CD] bg-white px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
                          >
                            Manage
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked Cards */}
          <div className="md:hidden divide-y divide-[#EEF3F0] p-3 space-y-2.5">
            {visibleCards.map((card) => (
              <PipelineOrderCard
                key={card.key}
                card={card}
                busy={quickBusyKey === card.key}
                onOpen={() => setSelectedKey(card.key)}
                onQuickDeliver={() => void handleQuickMarkDelivered(card)}
              />
            ))}
          </div>
        </div>
      )}

      <OrderDetailDrawer
        card={selectedCard}
        onClose={() => setSelectedKey(null)}
        products={products}
        deliveryAreas={deliveryAreas}
        businessName={profile?.business_name || ""}
        onToast={showToast}
        onKeyChanged={(newKey) => setSelectedKey(newKey)}
      />

      <OrderCreateModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        products={products}
        deliveryAreas={deliveryAreas}
        customers={dbCustomers}
        onCreated={(key, label) => {
          void Promise.all([
            qc.invalidateQueries({ queryKey: ["ordersWorkspace"] }),
            qc.invalidateQueries({ queryKey: ["orders"] }),
            qc.invalidateQueries({ queryKey: ["dashboard"] }),
            qc.invalidateQueries({ queryKey: ["customers"] }),
            qc.invalidateQueries({ queryKey: ["conversations"] }),
          ]);
          setSelectedKey(key);
          showToast(label);
        }}
      />
    </AppShell>
  );
}

interface PipelineOrderCardProps {
  card: HydratedPipelineOrder;
  busy: boolean;
  onOpen: () => void;
  onQuickDeliver: () => void;
}

function PipelineOrderCard({ card, busy, onOpen, onQuickDeliver }: PipelineOrderCardProps) {
  const stageMeta = STAGE_META_MAP[card.effectiveStage];

  return (
    <article className="rounded-xl border border-[#DCE6E0] bg-white p-3.5 transition-colors hover:border-[#0B7A5A]">
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen();
          }
        }}
        className="cursor-pointer focus:outline-none"
      >
        {/* Top Row: ID + Time */}
        <div className="flex items-center justify-between gap-2 text-xs text-[#4B5B54]">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <span className="font-mono font-bold text-[#0E1B16] tabular-nums">
              {card.orderNumber ? `#${card.orderNumber}` : "ENQUIRY"}
            </span>
            <span>·</span>
            <span className="truncate">{card.channel}</span>
          </div>
          <span className="font-mono text-[11px] shrink-0 tabular-nums">
            {formatRelativeTime(card.updatedAt)}
          </span>
        </div>

        {/* Customer Name & Stage */}
        <div className="mt-1.5 flex items-start justify-between gap-2">
          <h3 className="font-display text-sm font-bold text-[#0E1B16] truncate">
            {card.customerName}
          </h3>
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold ${stageMeta.badgeBg} ${stageMeta.badgeText}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${stageMeta.accentDot}`} />
            {stageMeta.shortLabel}
          </span>
        </div>

        {/* Flags / Override line */}
        {(card.cancelled ||
          card.refundFlag !== "none" ||
          card.useManualOverride ||
          card.isRepeatBuyer) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-semibold">
            {card.cancelled && (
              <span className="inline-flex items-center gap-1 text-[#B42318]">
                <AlertTriangle className="h-3 w-3" /> Cancelled
              </span>
            )}
            {card.refundFlag !== "none" && (
              <span className="inline-flex items-center gap-1 text-[#B45309]">
                <ShieldAlert className="h-3 w-3" /> Refund: {card.refundFlag}
              </span>
            )}
            {card.useManualOverride && <span className="text-[#6D28D9]">Manual override</span>}
            {card.isRepeatBuyer && (
              <span className="text-[#0F766E]">Repeat ({card.customerOrderCount}×)</span>
            )}
          </div>
        )}

        {/* Items & Sizes */}
        <div className="mt-2.5 space-y-1 text-xs text-[#0E1B16]">
          {card.items.length > 0 ? (
            card.items.slice(0, 2).map((item) => (
              <div key={item.id} className="flex items-baseline justify-between gap-2">
                <span className="truncate">
                  {item.name}
                  {item.size ? <span className="text-[#4B5B54]"> · {item.size}</span> : null}
                </span>
                <span className="font-mono text-[#4B5B54] shrink-0 tabular-nums">×{item.qty}</span>
              </div>
            ))
          ) : (
            <p className="line-clamp-2 text-[#4B5B54]">
              {card.latestMessagePreview || "Customer enquiry — tap to quote items"}
            </p>
          )}
          {card.items.length > 2 && (
            <p className="text-[11px] text-[#4B5B54]">+{card.items.length - 2} more item(s)</p>
          )}
        </div>

        {/* Delivery method, area & cost breakdown */}
        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#EEF3F0] pt-2 text-xs">
          <div className="flex items-center gap-1.5 min-w-0 text-[#4B5B54] truncate">
            {card.deliveryMethod === "pickup" ? (
              <Store className="h-3.5 w-3.5 shrink-0 text-[#0B7A5A]" />
            ) : (
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#0B7A5A]" />
            )}
            <span className="truncate">
              {card.deliveryMethod === "pickup" ? "Pickup" : card.deliveryArea || "Delivery"}
            </span>
          </div>

          <div className="text-right shrink-0">
            <span className="font-mono text-sm font-bold text-[#0E1B16] tabular-nums">
              {card.total > 0 ? naira(card.total) : "No quote"}
            </span>
            {card.deliveryFee > 0 && (
              <span className="block font-mono text-[10px] text-[#4B5B54] tabular-nums">
                +{naira(card.deliveryFee)} fee
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Quick Action Footer */}
      {card.effectiveStage === "paid" && !card.cancelled && (
        <div className="mt-2.5 pt-2 border-t border-[#EEF3F0] flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0B6048]">
            {card.supabaseStatus === "delivery" ? (
              <>
                <Truck className="h-3 w-3" /> In delivery
              </>
            ) : (
              <>
                <PackageCheck className="h-3 w-3" /> Paid
              </>
            )}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onQuickDeliver();
            }}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#0B7A5A] px-3 text-xs font-semibold text-white hover:bg-[#08614A] disabled:opacity-60"
          >
            <Check className="h-3.5 w-3.5" />
            {busy ? "Updating…" : "Mark delivered"}
          </button>
        </div>
      )}
    </article>
  );
}
