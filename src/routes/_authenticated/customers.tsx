import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpDown,
  Ban,
  Check,
  ChevronRight,
  Download,
  GitMerge,
  Mail,
  MapPin,
  MessageSquare,
  MoreHorizontal,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  SlidersHorizontal,
  Star,
  Tag,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import { AppShell, Empty, naira } from "@/components/app-shell";
import {
  parseCustomerImportCsv,
  type CustomerPreferences,
  type CustomerSegment,
  type HydratedCustomer,
} from "@/lib/customers-followups";
import {
  addCustomerFeedback,
  createCustomerProfile,
  createFollowUpDraft,
  fetchCustomersWorkspace,
  importCustomersBatch,
  mergeDuplicateCustomers,
  sendFollowUpDraft,
  updateCustomerProfile,
} from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/customers")({
  validateSearch: (search: Record<string, unknown>): { segment?: string; q?: string } => ({
    ...(typeof search["segment"] === "string" ? { segment: search["segment"] } : {}),
    ...(typeof search["q"] === "string" ? { q: search["q"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Customers · selliboo" },
      {
        name: "description",
        content:
          "Customer database with automatic profiles, orders, tags, preferences, opt-out protection, segments, CSV import, and duplicate merging.",
      },
      { property: "og:title", content: "Customers · selliboo" },
      {
        property: "og:description",
        content:
          "Customer database with automatic profiles, orders, tags, preferences, opt-out protection, segments, CSV import, and duplicate merging.",
      },
    ],
  }),
  component: CustomersPage,
});

const SEGMENT_TABS: Array<{ id: CustomerSegment; label: string }> = [
  { id: "all", label: "All" },
  { id: "vip", label: "VIP" },
  { id: "repeat", label: "Repeat" },
  { id: "lapsed", label: "Lapsed 30+d" },
  { id: "unpaid", label: "Unpaid" },
  { id: "new_leads", label: "New leads" },
  { id: "opted_out", label: "Opted out" },
];

const QUICK_TAG_SUGGESTIONS = [
  "VIP",
  "Wholesale",
  "Lagos Island",
  "Lagos Mainland",
  "Abuja",
  "Fast-payer",
];

const SAMPLE_IMPORT_CSV = `name,phone,email,channel,tags,notes
Bisi Adebayo,0803 119 4501,bisi@example.com,WhatsApp,VIP|Lagos Island,Prefers weekend dispatch
Chukwuemeka Nwosu,0809 224 8810,,Instagram,Wholesale,Orders in packs of 5
Zainab Musa,0701 445 9920,zainab@example.com,Website,Abuja,Requested neutral packaging`;

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function orderStageLabel(stage: string): string {
  switch (stage) {
    case "paid":
      return "Paid";
    case "awaiting":
      return "Awaiting payment";
    case "packed":
      return "Packed";
    case "dispatched":
      return "Dispatched";
    case "delivered":
      return "Delivered";
    case "quoted":
      return "Quoted";
    case "enquiry":
      return "Enquiry";
    default:
      return stage;
  }
}

type CustomerSort = "recent" | "top_spend" | "most_orders" | "unpaid_first";

function CustomersPage() {
  const searchParams = Route.useSearch();
  const qc = useQueryClient();

  const initialSegment: CustomerSegment = SEGMENT_TABS.some((t) => t.id === searchParams.segment)
    ? (searchParams.segment as CustomerSegment)
    : "all";

  const [segment, setSegment] = useState<CustomerSegment>(initialSegment);
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<CustomerSort>("recent");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState<string>(searchParams.q ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [toast, setToast] = useState("");
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3600);
  };

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["customersWorkspace"],
    queryFn: fetchCustomersWorkspace,
    refetchInterval: 30000,
  });

  const customers = useMemo(() => workspace?.customers ?? [], [workspace?.customers]);
  const duplicateGroups = useMemo(
    () => workspace?.duplicateGroups ?? [],
    [workspace?.duplicateGroups],
  );
  const shopName = workspace?.shopName || "your shop";

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedId) ?? null,
    [customers, selectedId],
  );

  const segmentCounts = useMemo(() => {
    const counts: Record<CustomerSegment, number> = {
      all: customers.length,
      vip: 0,
      repeat: 0,
      lapsed: 0,
      unpaid: 0,
      new_leads: 0,
      opted_out: 0,
    };
    for (const c of customers) {
      if (c.segments.vip) counts.vip++;
      if (c.segments.repeat) counts.repeat++;
      if (c.segments.lapsed) counts.lapsed++;
      if (c.segments.unpaid) counts.unpaid++;
      if (c.segments.newLead) counts.new_leads++;
      if (c.segments.optedOut) counts.opted_out++;
    }
    return counts;
  }, [customers]);

  const channelOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of customers) {
      if (c.channel.trim()) set.add(c.channel.trim());
    }
    return Array.from(set).sort();
  }, [customers]);

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = customers.filter((c) => {
      if (segment === "vip" && !c.segments.vip) return false;
      if (segment === "repeat" && !c.segments.repeat) return false;
      if (segment === "lapsed" && !c.segments.lapsed) return false;
      if (segment === "unpaid" && !c.segments.unpaid) return false;
      if (segment === "new_leads" && !c.segments.newLead) return false;
      if (segment === "opted_out" && !c.segments.optedOut) return false;

      if (channelFilter !== "all" && c.channel.toLowerCase() !== channelFilter.toLowerCase()) {
        return false;
      }

      if (q) {
        const haystack = [
          c.name,
          c.phone,
          c.email,
          c.channel,
          c.notes,
          c.preferences.deliveryArea,
          c.preferences.favoriteItems,
          ...c.tags,
          ...c.orders.map((o) => `#${o.orderNumber} ${o.items}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "top_spend") {
      return [...list].sort((a, b) => b.totalSpent - a.totalSpent || b.orderCount - a.orderCount);
    }
    if (sortBy === "most_orders") {
      return [...list].sort((a, b) => b.orderCount - a.orderCount || b.totalSpent - a.totalSpent);
    }
    if (sortBy === "unpaid_first") {
      return [...list].sort((a, b) => b.owesAmount - a.owesAmount || b.totalSpent - a.totalSpent);
    }
    return list;
  }, [customers, segment, channelFilter, searchQuery, sortBy]);

  const activeFilterCount =
    (channelFilter !== "all" ? 1 : 0) + (sortBy !== "recent" ? 1 : 0) + (segment !== "all" ? 1 : 0);

  const kpis = useMemo(() => {
    const vipCount = customers.filter((c) => c.segments.vip).length;
    const repeatCount = customers.filter((c) => c.segments.repeat).length;
    const lapsedCount = customers.filter((c) => c.segments.lapsed).length;
    const unpaidCustomers = customers.filter((c) => c.owesAmount > 0);
    const unpaidTotal = unpaidCustomers.reduce((sum, c) => sum + c.owesAmount, 0);
    const optedOutCount = customers.filter((c) => c.optedOut).length;
    return {
      total: customers.length,
      vipCount,
      repeatCount,
      lapsedCount,
      unpaidCustomersCount: unpaidCustomers.length,
      unpaidTotal,
      optedOutCount,
    };
  }, [customers]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (moreMenuOpen) setMoreMenuOpen(false);
        else if (addOpen) setAddOpen(false);
        else if (importOpen) setImportOpen(false);
        else if (mergeOpen) setMergeOpen(false);
        else if (selectedId) setSelectedId(null);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [moreMenuOpen, addOpen, importOpen, mergeOpen, selectedId]);

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["customersWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["followUpsWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["customerPhones"] }),
    ]);
  };

  return (
    <AppShell
      title="Customers"
      intro="Remember every buyer with order history, preferences, opt-out status, and repeat segments."
      headerAction={
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
          {/* Desktop secondary tools */}
          <div className="hidden md:flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refetch()}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
              disabled={isFetching}
            >
              <RefreshCw
                size={14}
                className={isFetching ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>Sync</span>
            </button>
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <Upload size={14} aria-hidden="true" />
              <span>Import CSV</span>
            </button>
            <button
              type="button"
              onClick={() => setMergeOpen(true)}
              className={`btn btn-sm gap-1.5 whitespace-nowrap shrink-0 ${
                duplicateGroups.length > 0
                  ? "bg-[#FFF1D6] text-[#6B3F00] border border-[#E5B85C] hover:bg-[#FDE6BA]"
                  : "btn-ghost"
              }`}
            >
              <GitMerge size={14} aria-hidden="true" />
              <span>
                Duplicates{duplicateGroups.length > 0 ? ` (${duplicateGroups.length})` : ""}
              </span>
            </button>
          </div>

          {/* Mobile compact overflow options */}
          <div className="relative md:hidden" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setMoreMenuOpen((o) => !o)}
              aria-expanded={moreMenuOpen}
              aria-label="Customer actions"
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
              <span>Options</span>
              {duplicateGroups.length > 0 && (
                <span className="ml-0.5 text-xs font-bold text-[#8A5300] tabular-nums">
                  ({duplicateGroups.length})
                </span>
              )}
            </button>
            {moreMenuOpen && (
              <div className="absolute left-0 top-full z-30 mt-1.5 w-56 rounded-xl border border-[#E5E2F5] bg-white p-1.5 shadow-xl">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setImportOpen(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Upload size={15} className="text-[#524E6E]" aria-hidden="true" />
                  <span>Import CSV contacts</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setMergeOpen(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <GitMerge size={15} className="text-[#524E6E]" aria-hidden="true" />
                    <span>Merge duplicates</span>
                  </span>
                  {duplicateGroups.length > 0 && (
                    <span className="text-xs font-bold text-[#8A5300] tabular-nums">
                      {duplicateGroups.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void refetch();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <RefreshCw
                    size={15}
                    className={`text-[#524E6E] ${isFetching ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  <span>Sync directory</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <UserPlus size={14} aria-hidden="true" />
            <span>Add customer</span>
          </button>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-3 sm:mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#6039F5]/30 bg-[#F2EEFE] px-4 py-2.5 text-xs sm:text-sm font-medium text-[#16132B]"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            aria-label="Dismiss notification"
            className="text-[#16132B]/70 hover:text-[#16132B]"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Compact 2x2 Mobile / 4-col Desktop KPI Strip */}
      <section
        aria-label="Customer overview"
        className="mb-3.5 sm:mb-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
      >
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Customers</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {kpis.total}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">
            {(workspace?.autoCreatedCount ?? 0) > 0
              ? `${workspace?.autoCreatedCount} auto-added this sync`
              : "Synced from orders & chats"}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">VIP & repeat</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#6039F5] tabular-nums">
            {kpis.vipCount}{" "}
            <span className="text-xs sm:text-sm font-semibold text-[#524E6E]">
              · {kpis.repeatCount} repeat
            </span>
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">High-value & 2+ orders</p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Unpaid balance</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {naira(kpis.unpaidTotal)}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {kpis.unpaidCustomersCount} customer{kpis.unpaidCustomersCount === 1 ? "" : "s"} owing
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Lapsed / Opted out</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#8A5300] tabular-nums">
            {kpis.lapsedCount}{" "}
            <span className="text-xs sm:text-sm font-semibold text-[#B42318]">
              · {kpis.optedOutCount} opt-out
            </span>
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">
            30+d inactive · suppressed
          </p>
        </div>
      </section>

      {/* Duplicate notice bar */}
      {duplicateGroups.length > 0 && (
        <div className="mb-3.5 flex items-center justify-between gap-2.5 rounded-xl border border-[#E5B85C] bg-[#FFF8EA] px-3.5 py-2.5 text-xs sm:text-sm text-[#6B3F00]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={15} className="shrink-0 text-[#B4690E]" aria-hidden="true" />
            <span className="truncate sm:whitespace-normal">
              <strong>
                {duplicateGroups.length} duplicate group{duplicateGroups.length === 1 ? "" : "s"}
              </strong>{" "}
              <span className="hidden sm:inline">
                found with matching numbers or names. Merge to combine history.
              </span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMergeOpen(true)}
            className="rounded-lg bg-[#6B3F00] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#523000] whitespace-nowrap shrink-0"
          >
            Merge
          </button>
        </div>
      )}

      {/* Modern Unified Search, Filter & Options Toolbar */}
      <div className="mb-4 overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
        <div className="flex items-center gap-2 p-2.5 sm:px-3.5 sm:py-3">
          <div className="relative flex-1 min-w-0">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, phone, tag, or #order..."
              className="w-full min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] pl-9 pr-8 text-sm text-[#16132B] placeholder:text-[#6B7B74] focus:border-[#6039F5] focus:bg-white focus:outline-none"
              aria-label="Search customers"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#524E6E] hover:text-[#16132B]"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Mobile filter drawer toggle */}
          <button
            type="button"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            className={`inline-flex md:hidden min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              filtersOpen || channelFilter !== "all" || sortBy !== "recent"
                ? "border-[#6039F5] bg-[#F2EEFE] text-[#16132B]"
                : "border-[#E5E2F5] bg-white text-[#16132B]"
            }`}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Filter</span>
            {(channelFilter !== "all" || sortBy !== "recent") && (
              <span className="tabular-nums">
                ({(channelFilter !== "all" ? 1 : 0) + (sortBy !== "recent" ? 1 : 0)})
              </span>
            )}
          </button>

          {/* Desktop inline Channel & Sort controls */}
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <select
              id="channel-filter"
              aria-label="Filter by channel"
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
            >
              <option value="all">All channels</option>
              {channelOptions.map((ch) => (
                <option key={ch} value={ch}>
                  {ch}
                </option>
              ))}
            </select>
            <div className="relative flex items-center">
              <ArrowUpDown
                size={13}
                className="pointer-events-none absolute left-2.5 text-[#524E6E]"
                aria-hidden="true"
              />
              <select
                aria-label="Sort customers"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as CustomerSort)}
                className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] pl-8 pr-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
              >
                <option value="recent">Recent activity</option>
                <option value="top_spend">Highest spend</option>
                <option value="most_orders">Most orders</option>
                <option value="unpaid_first">Unpaid balance</option>
              </select>
            </div>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSegment("all");
                  setChannelFilter("all");
                  setSortBy("recent");
                }}
                className="px-2 py-1 text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Mobile collapsible Channel & Sort options */}
        {filtersOpen && (
          <div className="grid grid-cols-2 gap-2 border-t border-[#F2EEFE] bg-[#F7F6FC] p-2.5 md:hidden">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">Channel</label>
              <select
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
              >
                <option value="all">All channels</option>
                {channelOptions.map((ch) => (
                  <option key={ch} value={ch}>
                    {ch}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">Sort by</label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as CustomerSort)}
                className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
              >
                <option value="recent">Recent activity</option>
                <option value="top_spend">Highest spend</option>
                <option value="most_orders">Most orders</option>
                <option value="unpaid_first">Unpaid first</option>
              </select>
            </div>
          </div>
        )}

        {/* Horizontal scrollable segment bar */}
        <div
          className="flex items-center gap-1 overflow-x-auto border-t border-[#F2EEFE] px-2.5 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:px-3.5"
          role="tablist"
          aria-label="Customer segments"
        >
          {SEGMENT_TABS.map((t) => {
            const active = segment === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSegment(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? "bg-[#16132B] text-white"
                    : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                }`}
              >
                <span>{t.label}</span>
                <span className={`tabular-nums ${active ? "text-[#C8C3E6]" : "text-[#6B7B74]"}`}>
                  {segmentCounts[t.id]}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Directory Content */}
      {isLoading ? (
        <div className="rounded-xl border border-[#E5E2F5] bg-white p-8 text-sm text-[#524E6E]">
          Loading customer directory...
        </div>
      ) : error ? (
        <div className="rounded-xl border border-[#F2C6C2] bg-[#FEF3F2] p-5 text-sm text-[#B42318]">
          {error instanceof Error ? error.message : "Could not load customers."}
        </div>
      ) : filteredCustomers.length === 0 ? (
        <div className="rounded-xl border border-[#E5E2F5] bg-white">
          <Empty>
            {customers.length === 0
              ? "No customers yet. Profiles are created automatically whenever someone messages you or places an order, or you can import a CSV list."
              : "No customers match the current search or segment filter."}
          </Empty>
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:block">
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Channel & area</th>
                    <th>Orders & spend</th>
                    <th>Last purchase</th>
                    <th>Reviews</th>
                    <th>Tags & notes</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCustomers.map((c) => {
                    const segLabels: string[] = [];
                    if (c.segments.vip) segLabels.push("VIP");
                    else if (c.segments.repeat) segLabels.push("Repeat");
                    if (c.segments.lapsed) segLabels.push("Lapsed");
                    if (c.segments.unpaid) segLabels.push("Unpaid");
                    if (c.segments.newLead) segLabels.push("New lead");

                    return (
                      <tr
                        key={c.id}
                        className="cursor-pointer transition-colors hover:bg-[#F7F6FC]"
                        onClick={() => setSelectedId(c.id)}
                      >
                        <td>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-[#16132B]">{c.name}</span>
                            {c.optedOut && (
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318]">
                                <Ban size={12} aria-hidden="true" />
                                Opted out
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-xs text-[#524E6E] tabular-nums">
                            {c.phone || "No phone"}
                            {c.email ? ` · ${c.email}` : ""}
                          </div>
                          {segLabels.length > 0 && (
                            <div className="mt-1 text-[11px] font-semibold text-[#6039F5]">
                              {segLabels.join(" · ")}
                            </div>
                          )}
                        </td>

                        <td>
                          <div className="text-sm font-medium text-[#16132B]">{c.channel}</div>
                          <div className="mt-0.5 text-xs text-[#524E6E]">
                            {c.preferences.deliveryArea || "Area not set"}
                          </div>
                        </td>

                        <td className="tabular-nums">
                          <div className="font-semibold text-[#16132B]">{naira(c.totalSpent)}</div>
                          <div className="mt-0.5 text-xs text-[#524E6E]">
                            {c.orderCount} order{c.orderCount === 1 ? "" : "s"}
                            {c.owesAmount > 0 && (
                              <span className="font-semibold text-[#B4690E]">
                                {" "}
                                · {naira(c.owesAmount)} unpaid
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="tabular-nums">
                          <div className="text-sm text-[#16132B]">
                            {formatShortDate(c.lastPurchaseAt)}
                          </div>
                          <div className="mt-0.5 text-xs text-[#524E6E]">
                            {c.daysSinceLastPurchase !== null
                              ? c.daysSinceLastPurchase === 0
                                ? "Today"
                                : `${c.daysSinceLastPurchase}d ago`
                              : `Contact ${c.daysSinceLastContact}d ago`}
                          </div>
                        </td>

                        <td className="tabular-nums">
                          {c.averageRating !== null ? (
                            <div>
                              <span className="inline-flex items-center gap-1 text-sm font-semibold text-[#16132B]">
                                <Star
                                  size={13}
                                  className="fill-[#F4B63F] text-[#D99B1C]"
                                  aria-hidden="true"
                                />
                                {c.averageRating}/5
                              </span>
                              <div className="mt-0.5 text-xs text-[#524E6E]">
                                {c.feedbacks.length} review{c.feedbacks.length === 1 ? "" : "s"}
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs text-[#524E6E]">No reviews</span>
                          )}
                        </td>

                        <td className="max-w-[240px]">
                          {c.tags.length > 0 ? (
                            <div className="text-xs font-medium text-[#16132B] truncate">
                              {c.tags.map((t) => `#${t}`).join(" · ")}
                            </div>
                          ) : (
                            <div className="text-xs text-[#524E6E]">No tags</div>
                          )}
                          {c.notes && (
                            <div className="mt-0.5 truncate text-xs text-[#524E6E]">{c.notes}</div>
                          )}
                        </td>

                        <td className="text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedId(c.id);
                            }}
                            className="btn btn-ghost btn-sm whitespace-nowrap shrink-0"
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Sleek Mobile Card List */}
          <div className="divide-y divide-[#F2EEFE] overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:hidden">
            {filteredCustomers.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#F7F6FC] active:bg-[#F2EEFE]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-semibold text-[#16132B]">
                      {c.name}
                    </span>
                    {c.optedOut ? (
                      <span className="text-[11px] font-semibold text-[#B42318] shrink-0">
                        Opted out
                      </span>
                    ) : c.segments.vip ? (
                      <span className="text-[11px] font-semibold text-[#6039F5] shrink-0">VIP</span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[#524E6E] tabular-nums">
                    {c.phone || c.channel} · {c.orderCount} order{c.orderCount === 1 ? "" : "s"}
                    {c.lastPurchaseAt ? ` · ${formatShortDate(c.lastPurchaseAt)}` : ""}
                  </p>
                  {c.owesAmount > 0 && (
                    <p className="mt-0.5 text-xs font-semibold text-[#B4690E] tabular-nums">
                      {naira(c.owesAmount)} unpaid
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-bold text-[#16132B] tabular-nums">
                    {naira(c.totalSpent)}
                  </span>
                  <ChevronRight size={16} className="text-[#7A7499]" aria-hidden="true" />
                </div>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Customer Profile Drawer */}
      {selectedCustomer && (
        <CustomerProfileDrawer
          customer={selectedCustomer}
          shopName={shopName}
          onClose={() => setSelectedId(null)}
          onChanged={async (msg) => {
            await refreshAll();
            showToast(msg);
          }}
        />
      )}

      {/* Add Customer Modal */}
      {addOpen && (
        <AddCustomerModal
          onClose={() => setAddOpen(false)}
          onCreated={async (msg) => {
            setAddOpen(false);
            await refreshAll();
            showToast(msg);
          }}
        />
      )}

      {/* Import Contacts Modal */}
      {importOpen && (
        <ImportContactsModal
          onClose={() => setImportOpen(false)}
          onImported={async (msg) => {
            setImportOpen(false);
            await refreshAll();
            showToast(msg);
          }}
        />
      )}

      {/* Merge Duplicates Modal */}
      {mergeOpen && (
        <MergeDuplicatesModal
          groups={duplicateGroups}
          onClose={() => setMergeOpen(false)}
          onMerged={async (msg) => {
            await refreshAll();
            showToast(msg);
          }}
        />
      )}
    </AppShell>
  );
}

// ───────────────────────────── CUSTOMER PROFILE DRAWER ─────────────────────────────

function CustomerProfileDrawer({
  customer,
  shopName,
  onClose,
  onChanged,
}: {
  customer: HydratedCustomer;
  shopName: string;
  onClose: () => void;
  onChanged: (msg: string) => Promise<void>;
}) {
  const [name, setName] = useState(customer.name);
  const [phone, setPhone] = useState(customer.phone);
  const [email, setEmail] = useState(customer.email);
  const [channel, setChannel] = useState(customer.channel);
  const [notes, setNotes] = useState(customer.notes);
  const [tags, setTags] = useState<string[]>(customer.tags);
  const [newTag, setNewTag] = useState("");
  const [prefs, setPrefs] = useState<CustomerPreferences>(customer.preferences);
  const [optedOut, setOptedOut] = useState(customer.optedOut);
  const [optOutReason, setOptOutReason] = useState(customer.optOutReason);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileErr, setProfileErr] = useState("");

  // Feedback form
  const [fbRating, setFbRating] = useState(5);
  const [fbOrderNumber, setFbOrderNumber] = useState<string>(
    customer.orders[0]?.orderNumber ? String(customer.orders[0].orderNumber) : "",
  );
  const [fbSource, setFbSource] = useState<"follow_up" | "storefront" | "manual">("manual");
  const [fbComment, setFbComment] = useState("");
  const [savingFeedback, setSavingFeedback] = useState(false);

  // Quick follow-up composer
  const [fuOpen, setFuOpen] = useState(false);
  const [fuChannel, setFuChannel] = useState<"WhatsApp" | "Instagram" | "Facebook">(
    customer.preferences.preferredChannel === "Instagram"
      ? "Instagram"
      : customer.preferences.preferredChannel === "Facebook"
        ? "Facebook"
        : "WhatsApp",
  );
  const [fuAttachPaystack, setFuAttachPaystack] = useState(customer.owesAmount > 0);
  const [fuText, setFuText] = useState(() => {
    const first = customer.name.split(" ")[0] || customer.name;
    if (customer.owesAmount > 0 && customer.orders[0]) {
      return `Hi ${first}, gentle reminder that order #${customer.orders[0].orderNumber} (${naira(customer.owesAmount)}) is still reserved at ${shopName}. Let us know if you would like the payment link.`;
    }
    return `Hi ${first}, thank you for shopping with ${shopName}! Let us know if you would like to see our latest arrivals.`;
  });
  const [sendingFu, setSendingFu] = useState(false);
  const [pendingWaUrl, setPendingWaUrl] = useState<string | null>(null);
  const [pendingDraftId, setPendingDraftId] = useState<string | null>(null);

  useEffect(() => {
    setName(customer.name);
    setPhone(customer.phone);
    setEmail(customer.email);
    setChannel(customer.channel);
    setNotes(customer.notes);
    setTags(customer.tags);
    setPrefs(customer.preferences);
    setOptedOut(customer.optedOut);
    setOptOutReason(customer.optOutReason);
    setProfileErr("");
  }, [customer]);

  const addTagValue = (raw: string) => {
    const cleaned = raw.trim().replace(/^#/, "");
    if (!cleaned) return;
    if (!tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setTags((prev) => [...prev, cleaned]);
    }
    setNewTag("");
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setProfileErr("Customer name is required.");
      return;
    }
    setSavingProfile(true);
    setProfileErr("");
    const res = await updateCustomerProfile({
      customerId: customer.id,
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      channel,
      notes: notes.trim(),
      tags,
      preferences: prefs,
      optedOut,
      optOutReason: optedOut ? optOutReason.trim() || "Marked opted out by seller" : "",
    });
    setSavingProfile(false);
    if (!res.ok) {
      setProfileErr(res.error || "Could not save customer profile.");
      return;
    }
    await onChanged(`${name.trim()} updated.`);
  };

  const handleAddFeedback = async (e: FormEvent) => {
    e.preventDefault();
    if (!fbComment.trim()) return;
    setSavingFeedback(true);
    const parsedNum = fbOrderNumber ? Number(fbOrderNumber) : undefined;
    const res = await addCustomerFeedback({
      customerId: customer.id,
      rating: fbRating,
      comment: fbComment.trim(),
      ...(parsedNum && Number.isFinite(parsedNum) ? { orderNumber: parsedNum } : {}),
      source: fbSource,
    });
    setSavingFeedback(false);
    if (res.error) {
      setProfileErr(res.error);
      return;
    }
    setFbComment("");
    await onChanged(`Feedback saved for ${customer.name}.`);
  };

  const handleSendFollowUp = async (saveDraftOnly: boolean) => {
    if (optedOut) {
      setProfileErr("This customer is opted out. Turn off opt-out status before messaging.");
      return;
    }
    if (!fuText.trim()) return;
    setSendingFu(true);
    setProfileErr("");
    const unpaidOrd = customer.orders.find((o) => o.status === "awaiting") ?? customer.orders[0];
    const created = await createFollowUpDraft({
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: phone.trim(),
      channel: fuChannel,
      category: customer.owesAmount > 0 ? "unpaid_nudge" : "promo_offer",
      ...(unpaidOrd?.orderNumber ? { orderNumber: unpaidOrd.orderNumber } : {}),
      ...(unpaidOrd?.total ? { orderAmount: unpaidOrd.total } : {}),
      attachPaystackLink: fuAttachPaystack,
      message: fuText.trim(),
    });
    if (created.error || !created.draft) {
      setSendingFu(false);
      setProfileErr(created.error || "Could not queue follow-up.");
      return;
    }
    if (saveDraftOnly) {
      setSendingFu(false);
      setFuOpen(false);
      await onChanged(`Saved follow-up draft for ${customer.name}.`);
      return;
    }

    const sentRes = await sendFollowUpDraft(created.draft.id, { bypassCap: true });
    setSendingFu(false);
    if (sentRes.error && !sentRes.requiresLinkOpen) {
      setProfileErr(sentRes.error);
      return;
    }
    if (sentRes.requiresLinkOpen && sentRes.whatsappUrl) {
      setPendingWaUrl(sentRes.whatsappUrl);
      setPendingDraftId(created.draft.id);
      return;
    }
    setFuOpen(false);
    await onChanged(`Follow-up sent to ${customer.name} via ${fuChannel}.`);
  };

  const confirmWhatsAppLinkSent = async () => {
    if (!pendingDraftId) return;
    setSendingFu(true);
    await sendFollowUpDraft(pendingDraftId, { confirmLinkSent: true, bypassCap: true });
    setSendingFu(false);
    setPendingWaUrl(null);
    setPendingDraftId(null);
    setFuOpen(false);
    await onChanged(`Logged WhatsApp follow-up to ${customer.name}.`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label={`${customer.name} profile`}
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="space-y-3 border-b border-[#E5E2F5] px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-bold text-[#16132B] truncate">
                  {customer.name}
                </h2>
                {customer.segments.vip && (
                  <span className="text-xs font-bold uppercase tracking-wide text-[#6039F5]">
                    VIP
                  </span>
                )}
                {optedOut && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318]">
                    <Ban size={12} aria-hidden="true" />
                    Opted out
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[#524E6E] tabular-nums">
                {customer.orderCount} orders · {naira(customer.totalSpent)}
                {customer.owesAmount > 0 ? ` · ${naira(customer.owesAmount)} unpaid` : ""}
                {customer.averageRating !== null ? ` · ★ ${customer.averageRating}/5` : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close profile"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
            >
              <X size={18} />
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFuOpen((v) => !v)}
              disabled={optedOut}
              className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-initial"
              title={optedOut ? "Customer opted out of follow-ups" : "Send follow-up message"}
            >
              <Send size={13} aria-hidden="true" />
              <span>Follow-up</span>
            </button>
            <Link
              to="/inbox"
              className="btn btn-ghost btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-initial"
            >
              <MessageSquare size={13} aria-hidden="true" />
              <span>Inbox</span>
            </Link>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
          {profileErr && (
            <div className="rounded-lg border border-[#F2C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-medium text-[#B42318]">
              {profileErr}
            </div>
          )}

          {/* Quick follow-up composer */}
          {fuOpen && !optedOut && (
            <div className="rounded-xl border border-[#6039F5]/30 bg-[#F7F6FC] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#16132B]">Send quick follow-up</h3>
                <select
                  value={fuChannel}
                  onChange={(e) =>
                    setFuChannel(e.target.value as "WhatsApp" | "Instagram" | "Facebook")
                  }
                  className="field min-h-[36px] w-auto text-xs"
                  aria-label="Follow-up channel"
                >
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Instagram">Instagram</option>
                  <option value="Facebook">Facebook</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={fuText}
                onChange={(e) => setFuText(e.target.value)}
                className="field text-sm"
              />
              {customer.owesAmount > 0 && (
                <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
                  <input
                    type="checkbox"
                    checked={fuAttachPaystack}
                    onChange={(e) => setFuAttachPaystack(e.target.checked)}
                    className="h-4 w-4 accent-[#6039F5]"
                  />
                  <span>Attach Paystack payment link ({naira(customer.owesAmount)})</span>
                </label>
              )}
              {pendingWaUrl ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#E5E2F5] bg-white p-3 text-xs">
                  <span className="flex-1 text-[#16132B]">
                    WhatsApp Cloud API is in Easy Link mode. Open WhatsApp to send, then confirm:
                  </span>
                  <a
                    href={pendingWaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-ghost btn-sm"
                  >
                    Open WhatsApp
                  </a>
                  <button
                    type="button"
                    onClick={() => void confirmWhatsAppLinkSent()}
                    disabled={sendingFu}
                    className="btn btn-primary btn-sm"
                  >
                    Mark as sent
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSendFollowUp(true)}
                    disabled={sendingFu}
                    className="btn btn-ghost btn-sm"
                  >
                    Save to draft queue
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSendFollowUp(false)}
                    disabled={sendingFu}
                    className="btn btn-primary btn-sm gap-1.5"
                  >
                    <Send size={13} aria-hidden="true" />
                    <span>{sendingFu ? "Sending..." : "Approve & send"}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Profile Form: Contact, Opt-out, Tags, Notes, Preferences */}
          <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-5">
            <div className="space-y-3">
              <h3 className="text-sm font-bold text-[#16132B]">Contact & channel</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Customer name
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="field text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Primary channel
                  </label>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value)}
                    className="field text-sm"
                  >
                    <option value="WhatsApp">WhatsApp</option>
                    <option value="Instagram">Instagram</option>
                    <option value="Facebook">Facebook</option>
                    <option value="Website">Website</option>
                    <option value="In-person">In-person</option>
                    <option value="Imported list">Imported list</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-[#524E6E]">
                    <Phone size={12} aria-hidden="true" /> WhatsApp / Phone
                  </label>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g. 0803 451 2210"
                    className="field text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-[#524E6E]">
                    <Mail size={12} aria-hidden="true" /> Email
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="customer@email.com"
                    className="field text-sm"
                  />
                </div>
              </div>
            </div>

            {/* Opt-out governance */}
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={optedOut}
                  onChange={(e) => setOptedOut(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#B42318]"
                />
                <div>
                  <span className="text-sm font-semibold text-[#16132B]">
                    Opted out of automated follow-ups & promos
                  </span>
                  <p className="text-xs text-[#524E6E]">
                    Automatically triggered when a customer replies STOP / UNSUBSCRIBE in chat, and
                    synced with Settings privacy suppression list.
                  </p>
                </div>
              </label>
              {optedOut && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Opt-out reason
                  </label>
                  <input
                    value={optOutReason}
                    onChange={(e) => setOptOutReason(e.target.value)}
                    placeholder="e.g. Customer replied STOP"
                    className="field min-h-[38px] text-xs"
                  />
                </div>
              )}
            </div>

            {/* Tags & Notes */}
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                <Tag size={14} aria-hidden="true" /> Tags & notes
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-md border border-[#E5E2F5] bg-[#F7F6FC] px-2.5 py-1 text-xs font-semibold text-[#16132B]"
                  >
                    <span>#{t}</span>
                    <button
                      type="button"
                      onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                      aria-label={`Remove tag ${t}`}
                      className="text-[#524E6E] hover:text-[#B42318]"
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
                <div className="flex items-center gap-1.5">
                  <input
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addTagValue(newTag);
                      }
                    }}
                    placeholder="Add tag..."
                    className="field min-h-[34px] w-32 px-2.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => addTagValue(newTag)}
                    className="btn btn-ghost btn-sm min-h-[34px] px-2.5 text-xs"
                  >
                    Add
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#524E6E]">
                <span>Quick add:</span>
                {QUICK_TAG_SUGGESTIONS.filter(
                  (sug) => !tags.some((t) => t.toLowerCase() === sug.toLowerCase()),
                ).map((sug) => (
                  <button
                    key={sug}
                    type="button"
                    onClick={() => addTagValue(sug)}
                    className="rounded-md border border-[#E5E2F5] px-2 py-0.5 text-[11px] font-medium text-[#16132B] hover:bg-[#F2EEFE]"
                  >
                    + {sug}
                  </button>
                ))}
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                  Seller notes
                </label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Sizing details, delivery instructions, anniversary dates, gift notes..."
                  className="field text-sm"
                />
              </div>
            </div>

            {/* Preferences */}
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                <MapPin size={14} aria-hidden="true" /> Customer preferences
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Preferred channel
                  </label>
                  <select
                    value={prefs.preferredChannel}
                    onChange={(e) =>
                      setPrefs((p) => ({
                        ...p,
                        preferredChannel: e.target.value as CustomerPreferences["preferredChannel"],
                      }))
                    }
                    className="field text-sm"
                  >
                    <option value="WhatsApp">WhatsApp</option>
                    <option value="Instagram">Instagram</option>
                    <option value="Facebook">Facebook</option>
                    <option value="Website">Website</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Payment preference
                  </label>
                  <select
                    value={prefs.paymentPreference}
                    onChange={(e) =>
                      setPrefs((p) => ({
                        ...p,
                        paymentPreference: e.target
                          .value as CustomerPreferences["paymentPreference"],
                      }))
                    }
                    className="field text-sm"
                  >
                    <option value="Paystack link">Paystack link</option>
                    <option value="Bank transfer">Bank transfer</option>
                    <option value="Pay on delivery">Pay on delivery</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Delivery area
                  </label>
                  <input
                    value={prefs.deliveryArea}
                    onChange={(e) => setPrefs((p) => ({ ...p, deliveryArea: e.target.value }))}
                    placeholder="e.g. Lekki Phase 1, Ikeja"
                    className="field text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Favorite items / sizes
                  </label>
                  <input
                    value={prefs.favoriteItems}
                    onChange={(e) => setPrefs((p) => ({ ...p, favoriteItems: e.target.value }))}
                    placeholder="e.g. Size 12, Shea Body Butter"
                    className="field text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Saved delivery address
                  </label>
                  <input
                    value={prefs.deliveryAddress}
                    onChange={(e) => setPrefs((p) => ({ ...p, deliveryAddress: e.target.value }))}
                    placeholder="Street address & nearest landmark"
                    className="field text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="btn btn-primary btn-sm gap-1.5"
              >
                <Check size={14} aria-hidden="true" />
                <span>{savingProfile ? "Saving..." : "Save profile"}</span>
              </button>
            </div>
          </form>

          {/* Orders with status */}
          <section className="space-y-2.5 border-t border-[#E5E2F5] pt-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                <ShoppingBag size={14} aria-hidden="true" /> Orders ({customer.orders.length})
              </h3>
              <Link
                to="/orders"
                search={{ q: customer.name }}
                className="text-xs font-semibold text-[#6039F5] hover:underline"
              >
                Open in Orders pipeline
              </Link>
            </div>
            {customer.orders.length === 0 ? (
              <p className="text-xs text-[#524E6E]">
                No orders yet — profile was created from an inquiry or contact import.
              </p>
            ) : (
              <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
                {customer.orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="flex items-start justify-between gap-3 px-4 py-3 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[#16132B] tabular-nums">
                        #{ord.orderNumber} · {ord.items || "Order items"}
                      </div>
                      <div className="mt-0.5 text-xs text-[#524E6E]">
                        {orderStageLabel(ord.effectiveStage)} · {ord.channel} ·{" "}
                        {formatShortDate(ord.createdAt)}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-semibold text-[#16132B] tabular-nums">
                      {naira(ord.total)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Feedbacks & reviews */}
          <section className="space-y-3 border-t border-[#E5E2F5] pt-5">
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
              <Star size={14} aria-hidden="true" /> Feedback & reviews ({customer.feedbacks.length})
            </h3>
            {customer.feedbacks.length > 0 ? (
              <div className="space-y-2">
                {customer.feedbacks.map((fb) => (
                  <div
                    key={fb.id}
                    className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-3 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-[#8A5300] tabular-nums">
                        {"★".repeat(fb.rating)}
                        {"☆".repeat(5 - fb.rating)} ({fb.rating}/5)
                      </span>
                      <span className="text-xs text-[#524E6E] tabular-nums">
                        {fb.orderNumber ? `Order #${fb.orderNumber} · ` : ""}
                        {fb.source.replace("_", " ")} · {formatShortDate(fb.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm text-[#16132B]">{fb.comment}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#524E6E]">
                No feedback logged yet. Record replies from thank-you follow-ups or storefront
                reviews below.
              </p>
            )}

            <form
              onSubmit={(e) => void handleAddFeedback(e)}
              className="rounded-xl border border-[#E5E2F5] bg-white p-3.5 space-y-2.5"
            >
              <p className="text-xs font-bold text-[#16132B]">Log feedback or review</p>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <select
                  value={fbRating}
                  onChange={(e) => setFbRating(Number(e.target.value))}
                  className="field min-h-[38px] text-xs"
                  aria-label="Rating"
                >
                  <option value={5}>5 stars — Excellent</option>
                  <option value={4}>4 stars — Good</option>
                  <option value={3}>3 stars — Okay</option>
                  <option value={2}>2 stars — Issue</option>
                  <option value={1}>1 star — Unhappy</option>
                </select>
                <select
                  value={fbSource}
                  onChange={(e) =>
                    setFbSource(e.target.value as "follow_up" | "storefront" | "manual")
                  }
                  className="field min-h-[38px] text-xs"
                  aria-label="Feedback source"
                >
                  <option value="follow_up">Follow-up reply</option>
                  <option value="storefront">Storefront review</option>
                  <option value="manual">Direct chat / call</option>
                </select>
                <input
                  value={fbOrderNumber}
                  onChange={(e) => setFbOrderNumber(e.target.value.replace(/\D/g, ""))}
                  placeholder="Order # (optional)"
                  className="field min-h-[38px] text-xs tabular-nums"
                />
              </div>
              <div className="flex gap-2">
                <input
                  value={fbComment}
                  onChange={(e) => setFbComment(e.target.value)}
                  placeholder="Write what the customer said about quality, fit, or delivery..."
                  className="field min-h-[38px] flex-1 text-xs"
                  required
                />
                <button
                  type="submit"
                  disabled={savingFeedback}
                  className="btn btn-ghost btn-sm min-h-[38px] whitespace-nowrap shrink-0"
                >
                  {savingFeedback ? "Saving..." : "Log review"}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── ADD CUSTOMER MODAL ─────────────────────────────

function AddCustomerModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (msg: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [channel, setChannel] = useState("WhatsApp");
  const [deliveryArea, setDeliveryArea] = useState("");
  const [rawTags, setRawTags] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Enter the customer's name.");
      return;
    }
    setBusy(true);
    setError("");
    const tags = rawTags
      .split(",")
      .map((t) => t.trim().replace(/^#/, ""))
      .filter(Boolean);
    const res = await createCustomerProfile({
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim(),
      channel,
      tags,
      notes: notes.trim(),
      preferences: {
        preferredChannel:
          channel === "Instagram"
            ? "Instagram"
            : channel === "Facebook"
              ? "Facebook"
              : channel === "Website"
                ? "Website"
                : "WhatsApp",
        deliveryArea: deliveryArea.trim(),
        deliveryAddress: "",
        favoriteItems: "",
        paymentPreference: "Paystack link",
        language: "English",
      },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error || "Could not add customer.");
      return;
    }
    await onCreated(`${name.trim()} added to Customers.`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Add customer"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#16132B]">Add customer</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
            {error}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Full name *</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Amaka Osei"
              className="field text-sm"
              required
              autoFocus
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              WhatsApp / Phone
            </label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0803 123 4567"
              className="field text-sm tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="amaka@email.com"
              className="field text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Channel</label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="field text-sm"
            >
              <option value="WhatsApp">WhatsApp</option>
              <option value="Instagram">Instagram</option>
              <option value="Facebook">Facebook</option>
              <option value="Website">Website</option>
              <option value="In-person">In-person</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Delivery area</label>
            <input
              value={deliveryArea}
              onChange={(e) => setDeliveryArea(e.target.value)}
              placeholder="e.g. Surulere, Lagos"
              className="field text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Tags (comma separated)
            </label>
            <input
              value={rawTags}
              onChange={(e) => setRawTags(e.target.value)}
              placeholder="VIP, Lagos Mainland, Wholesale"
              className="field text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Preferred size, colors, or dispatch preference"
              className="field text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary btn-sm gap-1.5">
            <Plus size={14} aria-hidden="true" />
            <span>{busy ? "Adding..." : "Add customer"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

// ───────────────────────────── IMPORT CONTACTS MODAL ─────────────────────────────

function ImportContactsModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (msg: string) => Promise<void>;
}) {
  const [rawText, setRawText] = useState("");
  const [updateExisting, setUpdateExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const parsed = useMemo(() => {
    if (!rawText.trim()) return { rows: [], errors: [] };
    return parseCustomerImportCsv(rawText);
  }, [rawText]);

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setRawText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const downloadSample = () => {
    const blob = new Blob([SAMPLE_IMPORT_CSV], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "oja-customers-sample.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    if (parsed.rows.length === 0) {
      setError("Paste CSV/spreadsheet rows or upload a CSV file first.");
      return;
    }
    setBusy(true);
    setError("");
    const res = await importCustomersBatch({
      rows: parsed.rows,
      updateExisting,
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    await onImported(
      `Imported ${res.imported ?? 0} new contacts, updated ${res.updated ?? 0}, skipped ${res.skipped ?? 0}.`,
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Import contacts"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Import contacts (CSV or paste)</h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Supports columns: name, phone, email, channel, tags (separated by |), notes.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="btn btn-ghost btn-sm gap-1.5 cursor-pointer">
            <Upload size={14} aria-hidden="true" />
            <span>Upload CSV / TSV file</span>
            <input
              type="file"
              accept=".csv,.tsv,.txt"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRawText(SAMPLE_IMPORT_CSV)}
              className="text-xs font-semibold text-[#6039F5] hover:underline"
            >
              Load sample rows
            </button>
            <button
              type="button"
              onClick={downloadSample}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
            >
              <Download size={13} aria-hidden="true" /> Sample CSV
            </button>
          </div>
        </div>

        <textarea
          rows={6}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder={`name,phone,email,channel,tags,notes\nBisi Adebayo,0803 119 4501,bisi@example.com,WhatsApp,VIP|Lagos,Weekend buyer`}
          className="field font-mono text-xs"
        />

        {rawText.trim() && (
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs space-y-2">
            <div className="flex items-center justify-between font-semibold text-[#16132B] tabular-nums">
              <span>Ready to import: {parsed.rows.length} contacts</span>
              {parsed.errors.length > 0 && (
                <span className="text-[#B42318]">{parsed.errors.length} skipped lines</span>
              )}
            </div>
            {parsed.rows.slice(0, 4).map((row, idx) => (
              <div key={idx} className="truncate text-[#524E6E]">
                {row.name} · {row.phone || "No phone"} · {row.channel}
                {row.tags.length > 0 ? ` · #${row.tags.join(" #")}` : ""}
              </div>
            ))}
            {parsed.rows.length > 4 && (
              <div className="text-[#524E6E]">+ {parsed.rows.length - 4} more contacts</div>
            )}
          </div>
        )}

        <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
          <input
            type="checkbox"
            checked={updateExisting}
            onChange={(e) => setUpdateExisting(e.target.checked)}
            className="h-4 w-4 accent-[#6039F5]"
          />
          <span>Update existing customers when WhatsApp phone or name matches</span>
        </label>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleImport()}
            disabled={busy || parsed.rows.length === 0}
            className="btn btn-primary btn-sm"
          >
            {busy ? "Importing..." : `Import ${parsed.rows.length || ""} contacts`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── MERGE DUPLICATES MODAL ─────────────────────────────

function MergeDuplicatesModal({
  groups,
  onClose,
  onMerged,
}: {
  groups: Array<{ key: string; reason: string; customers: HydratedCustomer[] }>;
  onClose: () => void;
  onMerged: (msg: string) => Promise<void>;
}) {
  const [selectedPrimary, setSelectedPrimary] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const g of groups) {
      if (g.customers[0]) map[g.key] = g.customers[0].id;
    }
    return map;
  });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setSelectedPrimary((prev) => {
      const next = { ...prev };
      for (const g of groups) {
        if (!next[g.key] && g.customers[0]) {
          next[g.key] = g.customers[0].id;
        }
      }
      return next;
    });
  }, [groups]);

  const handleMergeGroup = async (group: {
    key: string;
    reason: string;
    customers: HydratedCustomer[];
  }) => {
    const primaryId = selectedPrimary[group.key] || group.customers[0]?.id;
    if (!primaryId) return;
    const secondaryIds = group.customers.map((c) => c.id).filter((id) => id !== primaryId);
    if (secondaryIds.length === 0) return;

    setBusyKey(group.key);
    setError("");
    const res = await mergeDuplicateCustomers({ primaryId, secondaryIds });
    setBusyKey(null);
    if (res.error) {
      setError(res.error);
      return;
    }
    const primary = group.customers.find((c) => c.id === primaryId);
    await onMerged(
      `Merged ${secondaryIds.length} duplicate profile${secondaryIds.length === 1 ? "" : "s"} into ${primary?.name || "primary profile"}.`,
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Merge duplicate customers"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-[#E5E2F5] bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E2F5] px-4 py-3.5 sm:px-6 sm:py-4">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Duplicate customer detection</h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Choose the primary profile to keep. Tags, notes, preferences, orders, and inbox
              history are combined automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close duplicates modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
          {error && (
            <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
              {error}
            </p>
          )}

          {groups.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-6 text-center text-sm text-[#524E6E]">
              No duplicate customer profiles detected. All phone numbers and names are unique.
            </div>
          ) : (
            groups.map((group) => {
              const primaryId = selectedPrimary[group.key] || group.customers[0]?.id || "";
              return (
                <div
                  key={group.key}
                  className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-[#8A5300]">
                      {group.reason} · {group.customers.length} profiles
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleMergeGroup(group)}
                      disabled={busyKey === group.key}
                      className="btn btn-primary btn-sm gap-1.5"
                    >
                      <GitMerge size={13} aria-hidden="true" />
                      <span>
                        {busyKey === group.key ? "Merging..." : "Merge into selected primary"}
                      </span>
                    </button>
                  </div>
                  <div className="space-y-2">
                    {group.customers.map((c) => (
                      <label
                        key={c.id}
                        className={`flex cursor-pointer items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-sm ${
                          primaryId === c.id
                            ? "border-[#6039F5] bg-white"
                            : "border-[#E5E2F5] bg-white/70"
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <input
                            type="radio"
                            name={`primary-${group.key}`}
                            checked={primaryId === c.id}
                            onChange={() =>
                              setSelectedPrimary((prev) => ({ ...prev, [group.key]: c.id }))
                            }
                            className="mt-1 accent-[#6039F5]"
                          />
                          <div>
                            <div className="font-semibold text-[#16132B]">
                              {c.name}{" "}
                              {primaryId === c.id && (
                                <span className="text-xs font-semibold text-[#6039F5]">
                                  (Primary)
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[#524E6E] tabular-nums">
                              {c.phone || "No phone"} · {c.channel}
                              {c.tags.length > 0 ? ` · #${c.tags.join(" #")}` : ""}
                            </div>
                          </div>
                        </div>
                        <div className="text-right text-xs tabular-nums">
                          <div className="font-semibold text-[#16132B]">{naira(c.totalSpent)}</div>
                          <div className="text-[#524E6E]">
                            {c.orderCount} order{c.orderCount === 1 ? "" : "s"}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex justify-end border-t border-[#E5E2F5] px-6 py-3.5">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
