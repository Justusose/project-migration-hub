import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Instagram,
  MessageCircle,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Tag,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import { AppShell, naira } from "@/components/app-shell";
import {
  buildSocialLeadDmDraft,
  buildSocialLeadPublicReplyDraft,
  classifyCommentIntent,
  formatAverageResponseTime,
  formatRelativeLeadAge,
  INTENT_CATEGORY_META,
  sanitizeLeadAvatarUrl,
  splitCommentByMatches,
  type SocialLeadCatalogOption,
  type SocialLeadIntentCategory,
  type SocialLeadPlatform,
  type SocialLeadRecord,
} from "@/lib/social-leads";
import { isSafeHttpOrLocalUrl } from "@/lib/storefront-types";
import {
  convertSocialLeadToCustomer,
  fetchSocialLeadsWorkspace,
  ingestManualSocialComment,
  sendSocialLeadDm,
  sendSocialLeadPublicReply,
  updateSocialLeadStatus,
} from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/social-leads")({
  head: () => ({
    meta: [
      { title: "Social Leads · selliboo" },
      {
        name: "description",
        content:
          "Filter out comment noise and turn high-intent Instagram, TikTok, and Facebook comments into private DMs, orders, and customers.",
      },
      { property: "og:title", content: "Social Leads · selliboo" },
      {
        property: "og:description",
        content:
          "Filter out comment noise and turn high-intent Instagram, TikTok, and Facebook comments into private DMs, orders, and customers.",
      },
    ],
  }),
  component: SocialLeadsPage,
});

type QueueView = "action" | "handled" | "all";
type ChannelFilter = "all" | SocialLeadPlatform;
type IntentFilter = "all" | SocialLeadIntentCategory;

const INTENT_FILTER_OPTIONS: Array<{ id: IntentFilter; label: string }> = [
  { id: "all", label: "All High Intent" },
  { id: "price", label: "Price Inquiry" },
  { id: "purchase", label: "Purchase / Acct" },
  { id: "stock_size", label: "Size & Stock" },
  { id: "delivery", label: "Delivery & Location" },
  { id: "contact_dm", label: "DM / WhatsApp" },
  { id: "wholesale", label: "Wholesale" },
];

function PlatformBadge({ platform }: { platform: SocialLeadPlatform }) {
  if (platform === "instagram") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#C026D3]">
        <Instagram size={13} aria-hidden="true" />
        Instagram
      </span>
    );
  }
  if (platform === "tiktok") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16132B]">
        <span
          aria-hidden="true"
          className="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-[#16132B] text-[9px] font-bold text-white"
        >
          T
        </span>
        TikTok
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8]">
      <span
        aria-hidden="true"
        className="inline-flex h-3.5 w-3.5 items-center justify-center rounded bg-[#1D4ED8] text-[9px] font-bold text-white"
      >
        f
      </span>
      Facebook
    </span>
  );
}

function statusLabel(status: SocialLeadRecord["status"]): string {
  switch (status) {
    case "replied_dm":
      return "DM sent";
    case "replied_public":
      return "Public reply sent";
    case "converted":
      return "Added to Customers";
    case "dismissed":
      return "Dismissed";
    default:
      return "Action needed";
  }
}

function HighlightedComment({
  commentText,
  matchedKeywords,
}: {
  commentText: string;
  matchedKeywords: string[];
}) {
  const segments = useMemo(
    () => splitCommentByMatches(commentText, matchedKeywords),
    [commentText, matchedKeywords],
  );
  return (
    <p className="text-[15px] leading-relaxed text-[#16132B]">
      &ldquo;
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark
            key={`${idx}_${seg.text}`}
            className="rounded bg-[#F2EEFE] px-1 py-0.5 font-semibold text-[#4C26DC]"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={`${idx}_${seg.text}`}>{seg.text}</span>
        ),
      )}
      &rdquo;
    </p>
  );
}

function SocialLeadsPage() {
  const qc = useQueryClient();
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");
  const [queueView, setQueueView] = useState<QueueView>("action");
  const [intentFilter, setIntentFilter] = useState<IntentFilter>("all");
  const [postFilter, setPostFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [busyLeadId, setBusyLeadId] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const [dmModalLead, setDmModalLead] = useState<SocialLeadRecord | null>(null);
  const [publicModalLead, setPublicModalLead] = useState<SocialLeadRecord | null>(null);
  const [logModalOpen, setLogModalOpen] = useState(false);

  useEffect(() => {
    if (!filterDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterDrawerOpen]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 4200);
  };

  const [syncingComments, setSyncingComments] = useState(false);
  const autoSyncedLeadsRef = useRef(false);

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["socialLeadsWorkspace"],
    queryFn: () => fetchSocialLeadsWorkspace(false),
    refetchInterval: 20000,
  });

  const leads = useMemo(() => workspace?.leads ?? [], [workspace?.leads]);
  const posts = useMemo(() => workspace?.posts ?? [], [workspace?.posts]);
  const catalogProducts = useMemo(
    () => workspace?.catalogProducts ?? [],
    [workspace?.catalogProducts],
  );
  const metrics = workspace?.metrics ?? {
    activeLeadsCount: 0,
    totalLeadsCount: 0,
    handledCount: 0,
    suppressedNoiseCount: 0,
    categoryBreakdown: {
      price: 0,
      purchase: 0,
      stock_size: 0,
      delivery: 0,
      contact_dm: 0,
      wholesale: 0,
    },
    potentialPipelineValue: 0,
    pricedLeadCount: 0,
    avgResponseMinutes: null,
  };
  const connectedChannels = workspace?.connectedChannels ?? {
    instagram: false,
    tiktok: false,
    facebook: false,
  };

  const invalidateLeads = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["socialLeadsWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] }),
    ]);
  };

  useEffect(() => {
    if (!workspace || autoSyncedLeadsRef.current) return;
    const anyLive =
      workspace.connectedChannels.instagram ||
      workspace.connectedChannels.facebook ||
      workspace.connectedChannels.tiktok;
    if (!anyLive || workspace.leads.length > 0) return;

    autoSyncedLeadsRef.current = true;
    let active = true;
    setSyncingComments(true);
    void fetchSocialLeadsWorkspace(true)
      .then((fresh) => {
        if (active) {
          qc.setQueryData(["socialLeadsWorkspace"], fresh);
          void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
        }
      })
      .catch(() => {
        // Non-fatal background sync error
      })
      .finally(() => {
        setSyncingComments(false);
      });
    return () => {
      active = false;
    };
  }, [workspace, qc]);

  async function handleManualSync() {
    setSyncingComments(true);
    try {
      const fresh = await fetchSocialLeadsWorkspace(true);
      qc.setQueryData(["socialLeadsWorkspace"], fresh);
      await qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
      const tt = fresh.tiktokSyncStatus;
      const meta = fresh.metaSyncStatus;
      const metaActive = Boolean(meta?.facebookConnected || meta?.instagramConnected);
      const totalImported = (meta?.importedCount ?? 0) + (tt?.importedCount ?? 0);
      const notes = [meta?.note, tt?.note].filter((n): n is string => Boolean(n && n.trim()));

      if (totalImported > 0) {
        showToast(
          `Synced comments — ${totalImported} new ${totalImported === 1 ? "lead" : "leads"} captured.`,
        );
      } else if (notes.length > 0) {
        showToast(notes.join(" · "));
      } else if (metaActive || tt?.connected) {
        const parts: string[] = [];
        if (metaActive) {
          parts.push(
            `${meta?.postsScanned ?? 0} ${meta?.postsScanned === 1 ? "FB/IG post" : "FB/IG posts"}`,
          );
        }
        if (tt?.connected) {
          parts.push(
            `${tt.videoCount ?? 0} ${tt.videoCount === 1 ? "TikTok video" : "TikTok videos"}`,
          );
        }
        showToast(`Checked ${parts.join(" & ")} — no new buying comments found.`);
      } else {
        showToast("Social Leads refreshed.");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not refresh Social Leads.");
    } finally {
      setSyncingComments(false);
    }
  }

  const channelCounts = useMemo(() => {
    const counts = { all: 0, instagram: 0, tiktok: 0, facebook: 0 };
    for (const l of leads) {
      if (queueView === "action" && l.status !== "pending") continue;
      if (queueView === "handled" && l.status === "pending") continue;
      counts.all++;
      counts[l.platform]++;
    }
    return counts;
  }, [leads, queueView]);

  const selectedPostSummary = useMemo(() => {
    if (postFilter === "all") return null;
    return posts.find((p) => `${p.platform}:${p.postId}` === postFilter) ?? null;
  }, [posts, postFilter]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leads.filter((lead) => {
      if (queueView === "action" && lead.status !== "pending") return false;
      if (queueView === "handled" && lead.status === "pending") return false;
      if (channelFilter !== "all" && lead.platform !== channelFilter) return false;
      if (
        intentFilter !== "all" &&
        lead.intentCategory !== intentFilter &&
        !lead.secondaryCategories.includes(intentFilter)
      ) {
        return false;
      }
      if (postFilter !== "all" && `${lead.platform}:${lead.postId}` !== postFilter) {
        return false;
      }
      if (q) {
        const hay = [
          lead.commenterHandle,
          lead.commenterName,
          lead.commentText,
          lead.postCaption,
          lead.productName ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, queueView, channelFilter, intentFilter, postFilter, searchQuery]);

  async function handleConvertToCustomer(lead: SocialLeadRecord) {
    setBusyLeadId(lead.id);
    const res = await convertSocialLeadToCustomer(lead.id);
    setBusyLeadId(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await Promise.all([
      invalidateLeads(),
      qc.invalidateQueries({ queryKey: ["customersWorkspace"] }),
    ]);
    showToast(
      res.alreadyExisted
        ? `Updated ${lead.commenterHandle} in Customers with "Social Lead" tag.`
        : `Added ${lead.commenterHandle} to Customers as a Social Lead.`,
    );
  }

  async function handleStatusUpdate(
    leadId: string,
    status: SocialLeadRecord["status"],
    successMsg: string,
  ) {
    setBusyLeadId(leadId);
    const res = await updateSocialLeadStatus({ leadId, status });
    setBusyLeadId(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await invalidateLeads();
    showToast(successMsg);
  }

  async function handleLinkProduct(lead: SocialLeadRecord, productId: string) {
    setBusyLeadId(lead.id);
    const res = await updateSocialLeadStatus({
      leadId: lead.id,
      productId: productId || null,
      applyProductToPost: true,
    });
    setBusyLeadId(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await invalidateLeads();
    showToast(productId ? "Linked catalog product to lead." : "Cleared product link.");
  }

  const anySocialConnected =
    connectedChannels.instagram || connectedChannels.tiktok || connectedChannels.facebook;

  const activeFilterCount =
    (channelFilter !== "all" ? 1 : 0) +
    (intentFilter !== "all" ? 1 : 0) +
    (postFilter !== "all" ? 1 : 0) +
    (queueView !== "action" ? 1 : 0);

  function resetAllFilters() {
    setChannelFilter("all");
    setIntentFilter("all");
    setPostFilter("all");
    setSearchQuery("");
    setQueueView("action");
  }

  return (
    <AppShell
      title="Social Leads"
      headerAction={
        <>
          <button
            type="button"
            onClick={() => void handleManualSync()}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            disabled={isFetching || syncingComments}
          >
            <RefreshCw
              size={14}
              className={isFetching || syncingComments ? "animate-spin" : ""}
              aria-hidden="true"
            />
            <span>
              {syncingComments
                ? "Syncing..."
                : connectedChannels.tiktok
                  ? "Sync & Refresh"
                  : "Refresh"}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setLogModalOpen(true)}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <MessageSquarePlus size={14} aria-hidden="true" />
            <span>Log comment</span>
          </button>
        </>
      }
    >
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#C6C0DE] bg-white px-4 py-2.5 text-xs sm:text-sm font-medium text-[#16132B] shadow-sm"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            aria-label="Dismiss message"
            className="text-[#524E6E] hover:text-[#16132B]"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* A. Top Stat Bar — 2 columns x 2 rows on mobile/tablet, 4 columns on xl */}
      <section
        aria-label="Social Leads performance summary"
        className="mb-4 grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4"
      >
        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3 sm:p-4">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
              Active Leads
            </span>
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#16A34A]"
              title="Live queue"
            />
          </div>
          <p className="mt-1.5 text-xl font-bold text-[#16132B] tabular-nums sm:text-2xl">
            {isLoading ? "—" : metrics.activeLeadsCount}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#524E6E] tabular-nums">
            {metrics.suppressedNoiseCount > 0
              ? `${metrics.suppressedNoiseCount} noise filtered`
              : `${metrics.handledCount} handled`}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3 sm:p-4">
          <span className="block truncate text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
            Top Intents
          </span>
          <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
            {(["price", "purchase", "stock_size", "delivery"] as SocialLeadIntentCategory[]).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setIntentFilter((cur) => (cur === cat ? "all" : cat))}
                  className={`flex items-center justify-between gap-1 rounded px-1 py-0.5 text-left transition-colors ${
                    intentFilter === cat
                      ? "bg-[#F2EEFE] font-semibold text-[#4C26DC]"
                      : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                  }`}
                >
                  <span className="truncate">{INTENT_CATEGORY_META[cat].shortLabel}</span>
                  <span className="font-bold text-[#16132B] tabular-nums">
                    {metrics.categoryBreakdown[cat]}
                  </span>
                </button>
              ),
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3 sm:p-4">
          <span className="block truncate text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
            Pipeline Value
          </span>
          <p className="mt-1.5 truncate text-xl font-bold text-[#16132B] tabular-nums sm:text-2xl">
            {isLoading ? "—" : naira(metrics.potentialPipelineValue)}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#524E6E] tabular-nums">
            {metrics.pricedLeadCount > 0
              ? `${metrics.pricedLeadCount} linked ${metrics.pricedLeadCount === 1 ? "item" : "items"}`
              : "Tag products to price"}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3 sm:p-4">
          <span className="block truncate text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
            Avg. Response
          </span>
          <p className="mt-1.5 text-xl font-bold text-[#16132B] tabular-nums sm:text-2xl">
            {isLoading ? "—" : formatAverageResponseTime(metrics.avgResponseMinutes)}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#524E6E]">Goal: under 1h</p>
        </div>
      </section>

      {/* B. Compact Search + Filter Drawer Trigger Bar */}
      <div className="mb-4 flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7B7699]"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search @handle or comment..."
            aria-label="Search social leads"
            className="field !pl-9 !min-h-[40px] !text-sm"
          />
        </div>

        <button
          type="button"
          onClick={() => setFilterDrawerOpen(true)}
          aria-expanded={filterDrawerOpen}
          aria-controls="social-leads-filter-drawer"
          className={`btn btn-sm gap-1.5 whitespace-nowrap shrink-0 !min-h-[40px] ${
            activeFilterCount > 0 ? "btn-primary" : "btn-ghost"
          }`}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>Filters</span>
          {activeFilterCount > 0 && (
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums">
              {activeFilterCount}
            </span>
          )}
        </button>

        {activeFilterCount > 0 && (
          <button
            type="button"
            onClick={resetAllFilters}
            className="btn btn-ghost btn-sm whitespace-nowrap shrink-0 !min-h-[40px] !px-3 text-xs"
          >
            Reset
          </button>
        )}
      </div>

      {/* Selected post context pill only when filtered to a specific post */}
      {selectedPostSummary && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-xs">
          <p className="min-w-0 truncate text-[#524E6E]">
            Post:{" "}
            <span className="font-semibold text-[#16132B]">{selectedPostSummary.caption}</span>
          </p>
          <button
            type="button"
            onClick={() => setPostFilter("all")}
            className="font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
          >
            Clear
          </button>
        </div>
      )}

      {/* Filter Slide-Over Side Drawer (All Devices) */}
      {filterDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
          onClick={() => setFilterDrawerOpen(false)}
        >
          <aside
            id="social-leads-filter-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="filter-drawer-title"
            className="flex h-full w-full max-w-sm flex-col border-l border-[#E5E2F5] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E5E2F5] px-5 py-4">
              <div>
                <h2 id="filter-drawer-title" className="text-base font-bold text-[#16132B]">
                  Filter Leads
                </h2>
                <p className="text-xs text-[#524E6E] tabular-nums">
                  {filteredLeads.length} matching {filteredLeads.length === 1 ? "lead" : "leads"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFilterDrawerOpen(false)}
                aria-label="Close filters"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
              {/* Queue Status */}
              <div>
                <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  Queue Status
                </p>
                <div className="grid grid-cols-1 gap-1.5" role="group" aria-label="Queue status">
                  {(
                    [
                      { id: "action", label: "Action Needed" },
                      { id: "handled", label: "Handled & Converted" },
                      { id: "all", label: "All Leads" },
                    ] as Array<{ id: QueueView; label: string }>
                  ).map((item) => {
                    const active = queueView === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setQueueView(item.id)}
                        className={`flex min-h-[40px] items-center justify-between rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                          active
                            ? "bg-[#16132B] text-white"
                            : "border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                        }`}
                      >
                        <span>{item.label}</span>
                        {active && <Check size={14} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Channel */}
              <div>
                <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  Channel
                </p>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Channel filter">
                  {(
                    [
                      { id: "all", label: "All Channels" },
                      { id: "instagram", label: "Instagram" },
                      { id: "tiktok", label: "TikTok" },
                      { id: "facebook", label: "Facebook" },
                    ] as Array<{ id: ChannelFilter; label: string }>
                  ).map((tab) => {
                    const active = channelFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setChannelFilter(tab.id)}
                        className={`flex min-h-[40px] items-center justify-between gap-2 rounded-xl px-3 text-xs font-semibold transition-colors ${
                          active
                            ? "bg-[#6039F5] text-white"
                            : "border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                        }`}
                      >
                        <span className="truncate">{tab.label}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] tabular-nums ${
                            active ? "bg-white/20 text-white" : "bg-white text-[#16132B]"
                          }`}
                        >
                          {channelCounts[tab.id]}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Buying Intent */}
              <div>
                <p className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  Buying Intent
                </p>
                <div
                  className="flex flex-wrap gap-1.5"
                  role="group"
                  aria-label="Buying intent filter"
                >
                  {INTENT_FILTER_OPTIONS.map((opt) => {
                    const active = intentFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setIntentFilter(opt.id)}
                        className={`min-h-[36px] rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                          active
                            ? "bg-[#F2EEFE] font-semibold text-[#4C26DC] ring-1 ring-[#6039F5]/40"
                            : "border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Post or Reel */}
              <div>
                <label
                  htmlFor="drawer-post-filter"
                  className="mb-2 block text-xs font-bold uppercase tracking-wider text-[#524E6E]"
                >
                  Post or Reel
                </label>
                <select
                  id="drawer-post-filter"
                  value={postFilter}
                  onChange={(e) => setPostFilter(e.target.value)}
                  className="field !min-h-[42px] !text-sm"
                >
                  <option value="all">All Posts &amp; Reels ({posts.length})</option>
                  {posts.map((post) => {
                    const key = `${post.platform}:${post.postId}`;
                    return (
                      <option key={key} value={key}>
                        [{post.platform.toUpperCase()}] {post.caption.slice(0, 40)} (
                        {post.leadCount})
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[#E5E2F5] px-5 py-4">
              <button
                type="button"
                onClick={resetAllFilters}
                className="btn btn-ghost btn-sm whitespace-nowrap"
              >
                Reset all
              </button>
              <button
                type="button"
                onClick={() => setFilterDrawerOpen(false)}
                className="btn btn-primary btn-sm whitespace-nowrap"
              >
                Show {filteredLeads.length} {filteredLeads.length === 1 ? "lead" : "leads"}
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* TikTok Business Account Required Prompt when viewing TikTok tab without Business connection */}
      {!isLoading && !error && channelFilter === "tiktok" && !connectedChannels.tiktok && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C6C0DE] bg-[#F7F6FC] px-4 py-3.5 text-xs sm:text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-bold text-[#16132B]">
              TikTok requires a free Business Account for automatic comments &amp; DMs
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-[#524E6E]">
              Personal TikTok accounts cannot sync comments or DMs into Selliboo. In TikTok, go to{" "}
              <strong className="text-[#16132B]">
                Settings and privacy → Account → Switch to Business Account
              </strong>{" "}
              (free), then connect it in Selliboo Settings.
            </p>
          </div>
          <Link
            to="/settings"
            search={{ tab: "channels" }}
            className="btn btn-primary btn-sm shrink-0 gap-1.5 whitespace-nowrap"
          >
            <span>Connect TikTok Business</span>
            <ExternalLink size={14} aria-hidden="true" />
          </Link>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-4 text-sm text-[#991B1B]">
          <p className="font-semibold">Could not load Social Leads</p>
          <p className="mt-1">{error instanceof Error ? error.message : "Unexpected error."}</p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="btn btn-ghost btn-sm mt-3"
          >
            Try again
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {isLoading && (
        <div className="space-y-3" aria-busy="true" aria-label="Loading social leads">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="animate-pulse rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-full bg-[#F1EFF9]" />
                  <div className="h-4 w-36 rounded bg-[#F1EFF9]" />
                </div>
                <div className="h-6 w-24 rounded-md bg-[#F2EEFE]" />
              </div>
              <div className="h-5 w-4/5 rounded bg-[#F1EFF9]" />
              <div className="flex gap-2 pt-1">
                <div className="h-8 w-28 rounded-lg bg-[#F2EEFE]" />
                <div className="h-8 w-24 rounded-lg bg-[#F7F6FC]" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State: No Leads Yet */}
      {!isLoading && !error && leads.length === 0 && (
        <div className="rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-7">
          <div className="max-w-xl">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F2EEFE] px-2.5 py-1 text-xs font-semibold text-[#4C26DC]">
              <Sparkles size={13} aria-hidden="true" />
              Noise Filter Active
            </span>
            <h2 className="mt-3 text-lg font-bold text-[#16132B]">
              No commercial comments captured yet
            </h2>
            <p className="mt-1.5 text-sm text-[#524E6E]">
              Questions asking for price, sizes, delivery, or account details on your posts appear
              here automatically while emoji tags and praise are filtered out.
            </p>
            {workspace?.metaSyncStatus?.note && (
              <p className="mt-2.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-xs text-[#524E6E]">
                {workspace.metaSyncStatus.note}
              </p>
            )}
            {workspace?.tiktokSyncStatus?.connected && workspace.tiktokSyncStatus.note && (
              <p className="mt-2.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-xs text-[#524E6E]">
                {workspace.tiktokSyncStatus.note}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setLogModalOpen(true)}
                className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
              >
                <MessageSquarePlus size={15} aria-hidden="true" />
                <span>Log a comment</span>
              </button>
              {connectedChannels.tiktok && (
                <Link
                  to="/settings"
                  search={{ tab: "channels" }}
                  className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
                >
                  <span>Check TikTok channel</span>
                  <ExternalLink size={14} aria-hidden="true" />
                </Link>
              )}
              {!anySocialConnected && (
                <Link
                  to="/settings"
                  search={{ tab: "channels" }}
                  className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
                >
                  <span>Connect social channels (TikTok Business, IG, FB)</span>
                  <ExternalLink size={14} aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Filtered Empty State */}
      {!isLoading && !error && leads.length > 0 && filteredLeads.length === 0 && (
        <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6 text-center">
          <p className="text-sm font-semibold text-[#16132B]">
            No leads match your current filters
          </p>
          <button
            type="button"
            onClick={() => {
              resetAllFilters();
              setQueueView("all");
            }}
            className="btn btn-ghost btn-sm mt-3 whitespace-nowrap"
          >
            Show all leads
          </button>
        </div>
      )}

      {/* C. Lead Feed Cards */}
      {!isLoading && !error && filteredLeads.length > 0 && (
        <div className="space-y-3">
          {filteredLeads.map((lead) => {
            const meta = INTENT_CATEGORY_META[lead.intentCategory];
            const avatarUrl = sanitizeLeadAvatarUrl(lead.commenterAvatar);
            const postImg =
              lead.postMediaUrl && isSafeHttpOrLocalUrl(lead.postMediaUrl)
                ? lead.postMediaUrl
                : undefined;
            const initials =
              lead.commenterHandle.replace(/^@/, "").slice(0, 2).toUpperCase() || "SL";
            const isBusy = busyLeadId === lead.id;

            return (
              <article
                key={lead.id}
                className="rounded-2xl border border-[#E5E2F5] bg-white p-4 transition-colors hover:border-[#C6C0DE]"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {avatarUrl ? (
                      <img
                        src={avatarUrl}
                        alt={lead.commenterHandle}
                        referrerPolicy="no-referrer"
                        className="h-9 w-9 shrink-0 rounded-full object-cover border border-[#E5E2F5]"
                      />
                    ) : (
                      <div
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F2EEFE] text-xs font-bold text-[#4C26DC]"
                      >
                        {initials}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
                      <span className="truncate text-sm font-bold text-[#16132B]">
                        {lead.commenterHandle}
                      </span>
                      <span aria-hidden="true" className="text-[#C6C0DE]">
                        ·
                      </span>
                      <PlatformBadge platform={lead.platform} />
                      <span aria-hidden="true" className="text-[#C6C0DE]">
                        ·
                      </span>
                      <span className="text-xs text-[#524E6E] tabular-nums">
                        {formatRelativeLeadAge(lead.createdAt)}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${meta.accentBg} ${meta.accentText}`}
                    >
                      {meta.label}
                    </span>
                    {lead.status !== "pending" && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A]">
                        <CheckCircle2 size={13} aria-hidden="true" />
                        {statusLabel(lead.status)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Comment Text with Highlighted Intent Signals */}
                <div className="mt-3">
                  <HighlightedComment
                    commentText={lead.commentText}
                    matchedKeywords={lead.matchedKeywords}
                  />
                </div>

                {/* Compact Post & Product Link Row */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-[#F7F6FC] px-3 py-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {postImg ? (
                      <img
                        src={postImg}
                        alt={lead.postCaption || "Post thumbnail"}
                        referrerPolicy="no-referrer"
                        className="h-8 w-8 shrink-0 rounded-md object-cover border border-[#E5E2F5]"
                      />
                    ) : (
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#E5E2F5] bg-white text-[#7B7699]">
                        <ImageIcon size={14} aria-hidden="true" />
                      </div>
                    )}
                    <p className="min-w-0 truncate text-xs font-medium text-[#524E6E]">
                      {lead.postCaption || "Social post"}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 w-full sm:w-auto">
                    <Tag size={12} aria-hidden="true" className="shrink-0 text-[#7B7699]" />
                    <select
                      aria-label={`Link product to ${lead.commenterHandle}'s comment`}
                      value={lead.productId ?? ""}
                      disabled={isBusy}
                      onChange={(e) => void handleLinkProduct(lead, e.target.value)}
                      className="min-h-[32px] w-full sm:w-48 rounded-lg border border-[#E5E2F5] bg-white px-2 text-xs font-medium text-[#16132B] focus:border-[#6039F5]"
                    >
                      <option value="">Tag product...</option>
                      {catalogProducts.map((prod) => (
                        <option key={prod.id} value={prod.id}>
                          {prod.name} ({naira(prod.price)})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Sent Reply Log Preview (compact 1-line) */}
                {(lead.dmReplyText || lead.publicReplyText) && (
                  <p className="mt-2.5 truncate text-xs text-[#524E6E]">
                    <span className="font-semibold text-[#16132B]">
                      {lead.dmReplyText ? "DM sent:" : "Reply:"}
                    </span>{" "}
                    {lead.dmReplyText || lead.publicReplyText}
                  </p>
                )}

                {/* D. One-Click Response Bar */}
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#F1EFF9] pt-3">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setDmModalLead(lead)}
                    className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
                  >
                    <Send size={13} aria-hidden="true" />
                    <span>{lead.dmReplyText ? "Follow-up DM" : "Send Private DM"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setPublicModalLead(lead)}
                    className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
                  >
                    <MessageCircle size={13} aria-hidden="true" />
                    <span>Public Reply</span>
                  </button>

                  {lead.customerId ? (
                    <Link
                      to="/customers"
                      search={{ q: lead.commenterHandle.replace(/^@/, "") }}
                      className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap !text-[#065F46]"
                    >
                      <UserCheck size={13} aria-hidden="true" />
                      <span>Customer</span>
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleConvertToCustomer(lead)}
                      className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
                    >
                      <UserPlus size={13} aria-hidden="true" />
                      <span>Add to Customers</span>
                    </button>
                  )}

                  {lead.status === "pending" ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleStatusUpdate(lead.id, "dismissed", "Lead dismissed.")
                      }
                      className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                    >
                      <Check size={13} aria-hidden="true" />
                      <span>Dismiss</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        void handleStatusUpdate(lead.id, "pending", "Moved back to Action Queue.")
                      }
                      className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                    >
                      <span>Reopen</span>
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal 1: Send Private DM */}
      {dmModalLead && (
        <SendDmModal
          lead={dmModalLead}
          businessName={workspace?.businessName ?? "Your shop"}
          storefrontSlug={workspace?.storefrontSlug ?? ""}
          catalogProducts={catalogProducts}
          onClose={() => setDmModalLead(null)}
          onSent={async (info) => {
            await invalidateLeads();
            setDmModalLead(null);
            showToast(info);
          }}
        />
      )}

      {/* Modal 2: Public Reply */}
      {publicModalLead && (
        <PublicReplyModal
          lead={publicModalLead}
          onClose={() => setPublicModalLead(null)}
          onSent={async (info) => {
            await invalidateLeads();
            setPublicModalLead(null);
            showToast(info);
          }}
        />
      )}

      {/* Modal 3: Log / Classify Social Comment */}
      {logModalOpen && (
        <LogCommentModal
          defaultPlatform={
            connectedChannels.tiktok && !connectedChannels.instagram ? "tiktok" : "instagram"
          }
          catalogProducts={catalogProducts}
          onClose={() => setLogModalOpen(false)}
          onSaved={async (msg) => {
            await invalidateLeads();
            setLogModalOpen(false);
            showToast(msg);
          }}
        />
      )}
    </AppShell>
  );
}

function SendDmModal({
  lead,
  businessName,
  storefrontSlug,
  catalogProducts,
  onClose,
  onSent,
}: {
  lead: SocialLeadRecord;
  businessName: string;
  storefrontSlug: string;
  catalogProducts: SocialLeadCatalogOption[];
  onClose: () => void;
  onSent: (message: string) => Promise<void>;
}) {
  const [selectedProductId, setSelectedProductId] = useState(lead.productId ?? "");
  const activeProduct = useMemo(
    () => catalogProducts.find((p) => p.id === selectedProductId) ?? null,
    [catalogProducts, selectedProductId],
  );
  const [message, setMessage] = useState(() =>
    lead.dmReplyText?.trim()
      ? lead.dmReplyText
      : buildSocialLeadDmDraft({
          lead,
          businessName,
          product: activeProduct,
          storefrontSlug,
        }),
  );
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function handleProductChange(nextId: string) {
    setSelectedProductId(nextId);
    const nextProd = catalogProducts.find((p) => p.id === nextId) ?? null;
    setMessage(
      buildSocialLeadDmDraft({
        lead,
        businessName,
        product: nextProd,
        storefrontSlug,
      }),
    );
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setErr("Could not copy to clipboard.");
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!message.trim()) {
      setErr("Write a message before sending.");
      return;
    }
    setSubmitting(true);
    setErr("");
    const res = await sendSocialLeadDm({
      leadId: lead.id,
      message: message.trim(),
      productId: selectedProductId || null,
    });
    setSubmitting(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    if (res.delivered) {
      await onSent(`Private DM sent to ${lead.commenterHandle}.`);
    } else {
      await onSent(
        res.reason ||
          `DM saved for ${lead.commenterHandle}. Copy and paste it into ${lead.platform} DM.`,
      );
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="send-dm-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="send-dm-title" className="text-lg font-bold text-[#16132B]">
              Send Private DM to {lead.commenterHandle}
            </h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Includes item price and instant storefront checkout link.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:text-[#16132B]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5 text-xs text-[#524E6E]">
          <span className="font-semibold text-[#16132B]">Comment:</span> &ldquo;{lead.commentText}
          &rdquo;
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          <div>
            <label
              htmlFor="dm-product-select"
              className="mb-1.5 block text-xs font-semibold text-[#16132B]"
            >
              Featured Product &amp; Price Link
            </label>
            <select
              id="dm-product-select"
              value={selectedProductId}
              onChange={(e) => handleProductChange(e.target.value)}
              className="field !min-h-[40px] !text-sm"
            >
              <option value="">General shop link (no specific product)</option>
              {catalogProducts.map((prod) => (
                <option key={prod.id} value={prod.id}>
                  {prod.name} — {naira(prod.price)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="dm-message-box"
              className="mb-1.5 block text-xs font-semibold text-[#16132B]"
            >
              DM Message
            </label>
            <textarea
              id="dm-message-box"
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="field text-sm"
            />
          </div>

          {err && <p className="text-xs font-semibold text-[#DC2626]">{err}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              <span>{copied ? "Copied" : "Copy DM"}</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="btn btn-ghost btn-sm whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
              >
                <Send size={14} aria-hidden="true" />
                <span>{submitting ? "Sending..." : "Send Private DM"}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function PublicReplyModal({
  lead,
  onClose,
  onSent,
}: {
  lead: SocialLeadRecord;
  onClose: () => void;
  onSent: (message: string) => Promise<void>;
}) {
  const [message, setMessage] = useState(
    () => lead.publicReplyText || buildSocialLeadPublicReplyDraft(lead),
  );
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const presets = [
    "Sent you a DM with the full details! ❤️",
    "Yes it's available! Check your DM for price & order link.",
    "We deliver! Sent you a quick DM now.",
  ];

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!message.trim()) {
      setErr("Write a reply before posting.");
      return;
    }
    setSubmitting(true);
    setErr("");
    const res = await sendSocialLeadPublicReply({
      leadId: lead.id,
      message: message.trim(),
    });
    setSubmitting(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    await onSent(
      res.delivered
        ? `Public reply posted under ${lead.commenterHandle}'s comment.`
        : res.reason || `Public reply recorded for ${lead.commenterHandle}.`,
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="public-reply-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="public-reply-title" className="text-lg font-bold text-[#16132B]">
              Public Reply to {lead.commenterHandle}
            </h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Replies directly on the comment thread so other buyers see fast service.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:text-[#16132B]"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setMessage(preset)}
                className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-2.5 py-1 text-left text-xs font-medium text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
              >
                {preset}
              </button>
            ))}
          </div>

          <div>
            <label
              htmlFor="public-reply-box"
              className="mb-1.5 block text-xs font-semibold text-[#16132B]"
            >
              Comment Reply
            </label>
            <textarea
              id="public-reply-box"
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="field text-sm"
            />
          </div>

          {err && <p className="text-xs font-semibold text-[#DC2626]">{err}</p>}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
            >
              <MessageCircle size={14} aria-hidden="true" />
              <span>{submitting ? "Posting..." : "Post Public Reply"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function LogCommentModal({
  defaultPlatform = "instagram",
  catalogProducts,
  onClose,
  onSaved,
}: {
  defaultPlatform?: SocialLeadPlatform | undefined;
  catalogProducts: SocialLeadCatalogOption[];
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const [platform, setPlatform] = useState<SocialLeadPlatform>(defaultPlatform);
  const [commenterHandle, setCommenterHandle] = useState("");
  const [postCaption, setPostCaption] = useState("");
  const [productId, setProductId] = useState("");
  const [commentText, setCommentText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const livePreview = useMemo(() => classifyCommentIntent(commentText), [commentText]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!commenterHandle.trim() || !commentText.trim()) {
      setErr("Enter both the commenter handle and comment text.");
      return;
    }
    setSubmitting(true);
    setErr("");
    const res = await ingestManualSocialComment({
      platform,
      commenterHandle: commenterHandle.trim(),
      commentText: commentText.trim(),
      postCaption: postCaption.trim() || undefined,
      productId: productId || undefined,
    });
    setSubmitting(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    if (res.stored && res.lead) {
      const catLabel = INTENT_CATEGORY_META[res.lead.intentCategory].label;
      await onSaved(`Captured lead from ${res.lead.commenterHandle} (${catLabel}).`);
    } else {
      await onSaved(
        `Comment filtered out as noise (${res.suppressedLabel || "no buying intent"}).`,
      );
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="log-comment-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="log-comment-title" className="text-lg font-bold text-[#16132B]">
              Log &amp; Classify Social Comment
            </h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Paste a comment from Instagram, TikTok, or Facebook to classify buying intent.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:text-[#16132B]"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="log-platform"
                className="mb-1 block text-xs font-semibold text-[#16132B]"
              >
                Platform
              </label>
              <select
                id="log-platform"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as SocialLeadPlatform)}
                className="field !min-h-[40px] !text-sm"
              >
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
                <option value="facebook">Facebook</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="log-handle"
                className="mb-1 block text-xs font-semibold text-[#16132B]"
              >
                Commenter Handle
              </label>
              <input
                id="log-handle"
                type="text"
                value={commenterHandle}
                onChange={(e) => setCommenterHandle(e.target.value)}
                placeholder="@chinedu_styles"
                className="field !min-h-[40px] !text-sm"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="log-caption"
                className="mb-1 block text-xs font-semibold text-[#16132B]"
              >
                Post / Reel Caption (optional)
              </label>
              <input
                id="log-caption"
                type="text"
                value={postCaption}
                onChange={(e) => setPostCaption(e.target.value)}
                placeholder="New silk boubou restock..."
                className="field !min-h-[40px] !text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="log-product"
                className="mb-1 block text-xs font-semibold text-[#16132B]"
              >
                Catalog Product (optional)
              </label>
              <select
                id="log-product"
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className="field !min-h-[40px] !text-sm"
              >
                <option value="">Auto-detect from caption</option>
                {catalogProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({naira(p.price)})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="log-comment-text"
              className="mb-1 block text-xs font-semibold text-[#16132B]"
            >
              Comment Text
            </label>
            <textarea
              id="log-comment-text"
              rows={3}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="e.g. Abeg how much for size 42, can you deliver to Lekki?"
              className="field text-sm"
            />
          </div>

          {commentText.trim() && (
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2.5 text-xs">
              {livePreview.isLead && livePreview.category ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#065F46]">
                    Detected Intent: {INTENT_CATEGORY_META[livePreview.category].label} (
                    {livePreview.confidence} confidence)
                  </span>
                  <span className="text-[#524E6E]">
                    Signals: {livePreview.matchedKeywords.join(", ")}
                  </span>
                </div>
              ) : (
                <span className="font-semibold text-[#524E6E]">
                  Suppressed as noise ({livePreview.suppressedLabel || "no buying signal"}) — will
                  not clutter your Leads feed.
                </span>
              )}
            </div>
          )}

          {err && <p className="text-xs font-semibold text-[#DC2626]">{err}</p>}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary btn-sm whitespace-nowrap"
            >
              {submitting ? "Classifying..." : "Classify & Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
