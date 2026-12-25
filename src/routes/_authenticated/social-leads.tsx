import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Image as ImageIcon,
  Instagram,
  Lock,
  MessageCircle,
  MessageSquarePlus,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Tag,
  TrendingUp,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import { AppShell, naira } from "@/components/app-shell";
import { useLiveSync } from "@/components/live-sync-provider";
import {
  getVisiblePollInterval,
  patchSocialLeadInWorkspace,
  postLiveSyncBroadcast,
} from "@/lib/live-sync";
import type { MetaLeadFormRecord, PaidLeadRecord } from "@/lib/meta-capabilities";
import {
  backfillPaidLeadsClient,
  convertPaidLeadClient,
  fetchMetaLeadFormsAndLeads,
  ingestManualPaidLeadClient,
  moderateSocialCommentClient,
  revealPaidLeadContactClient,
  saveLeadFormMappingClient,
  syncMetaLeadFormsClient,
} from "@/lib/meta-sync";
import {
  buildSocialLeadDmDraft,
  buildSocialLeadPublicReplyDraft,
  classifyCommentIntent,
  formatAverageResponseTime,
  formatRelativeLeadAge,
  getLeadLastActionIso,
  getLeadLastActionMs,
  INTENT_CATEGORY_META,
  sanitizeLeadAvatarUrl,
  splitCommentByMatches,
  type SocialLeadCatalogOption,
  type SocialLeadIntentCategory,
  type SocialLeadPlatform,
  type SocialLeadRecord,
  type SocialLeadsWorkspaceResponse,
} from "@/lib/social-leads";
import { isSafeHttpOrLocalUrl } from "@/lib/storefront-types";
import {
  convertSocialLeadToCustomer,
  fetchSocialLeadsWorkspace,
  fetchSocialLeadThread,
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

function LeadAvatar({
  avatarUrl,
  handle,
  size = "md",
}: {
  avatarUrl?: string | undefined;
  handle: string;
  size?: "sm" | "md";
}) {
  const cleanUrl = sanitizeLeadAvatarUrl(avatarUrl);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [cleanUrl]);
  const initials = handle.replace(/^@/, "").slice(0, 2).toUpperCase() || "SL";
  const dims = size === "sm" ? "h-7 w-7 text-[11px]" : "h-9 w-9 text-xs";

  if (cleanUrl && !imgFailed) {
    return (
      <img
        src={cleanUrl}
        alt={handle}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${dims} shrink-0 rounded-full border border-[#E5E2F5] object-cover`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${dims} flex shrink-0 items-center justify-center rounded-full bg-[#F2EEFE] font-bold text-[#4C26DC]`}
    >
      {initials}
    </div>
  );
}

function PostMediaThumb({
  mediaUrl,
  caption,
  size = "md",
}: {
  mediaUrl?: string | undefined;
  caption?: string | undefined;
  size?: "sm" | "md" | "lg";
}) {
  const safeUrl = mediaUrl && isSafeHttpOrLocalUrl(mediaUrl) ? mediaUrl : undefined;
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [safeUrl]);
  const dims = size === "sm" ? "h-9 w-9" : size === "lg" ? "h-14 w-14" : "h-12 w-12";

  if (safeUrl && !imgFailed) {
    return (
      <img
        src={safeUrl}
        alt={caption || "Post thumbnail"}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${dims} shrink-0 rounded-lg border border-[#E5E2F5] object-cover`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${dims} flex shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#7B7699]`}
    >
      <ImageIcon size={size === "sm" ? 14 : 18} />
    </div>
  );
}

type SplitPostGroup = {
  key: string;
  platform: SocialLeadPlatform;
  postId: string;
  caption: string;
  mediaUrl?: string | undefined;
  postTimestamp?: string | undefined;
  productId?: string | undefined;
  productName?: string | undefined;
  productPrice?: number | undefined;
  leads: SocialLeadRecord[];
  totalCount: number;
  pendingCount: number;
  repliedCount: number;
  latestActionAt: string;
  latestActionMs: number;
  categoryCounts: Record<SocialLeadIntentCategory, number>;
};

function SocialLeadsPage() {
  const qc = useQueryClient();
  const [activeSurface, setActiveSurface] = useState<"organic" | "paid_forms">("organic");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");
  const [queueView, setQueueView] = useState<QueueView>("all");
  const [intentFilter, setIntentFilter] = useState<IntentFilter>("all");
  const [postFilter, setPostFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [busyLeadId, setBusyLeadId] = useState<string | null>(null);
  const [hiddenLeadMap, setHiddenLeadMap] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState("");

  const [selectedPostKey, setSelectedPostKey] = useState<string | null>(null);
  const [mobilePostViewOpen, setMobilePostViewOpen] = useState(false);
  const [mobileProductSheetOpen, setMobileProductSheetOpen] = useState(false);
  const [openLeadMenuId, setOpenLeadMenuId] = useState<string | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [activeDrawerLeadId, setActiveDrawerLeadId] = useState<string | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<"dm" | "public">("dm");
  const [logModalOpen, setLogModalOpen] = useState(false);

  // M04 Paid Lead Ads state
  const [syncingForms, setSyncingForms] = useState(false);
  const [backfillingFormId, setBackfillingFormId] = useState<string | null>(null);
  const [mappingForm, setMappingForm] = useState<MetaLeadFormRecord | null>(null);
  const [sandboxLeadModalOpen, setSandboxLeadModalOpen] = useState(false);
  const [revealedContacts, setRevealedContacts] = useState<
    Record<string, { phone: string; email: string; city: string }>
  >({});
  const [paidLeadBusyId, setPaidLeadBusyId] = useState<string | null>(null);

  const {
    data: paidFormsWorkspace,
    isLoading: loadingPaidForms,
    refetch: refetchPaidForms,
  } = useQuery({
    queryKey: ["metaLeadFormsWorkspace"],
    queryFn: async () => {
      const res = await fetchMetaLeadFormsAndLeads();
      return res.ok && res.data ? res.data : { forms: [], paidLeads: [] };
    },
  });

  useEffect(() => {
    if (!filterDrawerOpen && !mobileProductSheetOpen && !openLeadMenuId && !headerMenuOpen) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFilterDrawerOpen(false);
        setMobileProductSheetOpen(false);
        setOpenLeadMenuId(null);
        setHeaderMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterDrawerOpen, mobileProductSheetOpen, openLeadMenuId, headerMenuOpen]);

  useEffect(() => {
    if (!openLeadMenuId && !headerMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (openLeadMenuId && !target?.closest("[data-lead-menu-root]")) {
        setOpenLeadMenuId(null);
      }
      if (headerMenuOpen && !target?.closest("[data-header-menu-root]")) {
        setHeaderMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openLeadMenuId, headerMenuOpen]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 4200);
  };

  const { realtimeHealthy, setActiveLeadId } = useLiveSync();
  const [syncingComments, setSyncingComments] = useState(false);
  const autoSyncedLeadsRef = useRef(false);
  const lastTabSyncAtRef = useRef(0);

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["socialLeadsWorkspace"],
    queryFn: () => fetchSocialLeadsWorkspace(false),
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 30000, 6000),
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
    lastTabSyncAtRef.current = Date.now();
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

  // Report active lead drawer ID to LiveSyncProvider so arrival banners skip it
  useEffect(() => {
    setActiveLeadId(activeDrawerLeadId);
    return () => setActiveLeadId(null);
  }, [activeDrawerLeadId, setActiveLeadId]);

  // Cooldown-gated background comment sync when returning to the tab
  const hasAnyLiveSocialChannel = Boolean(
    connectedChannels.instagram || connectedChannels.facebook || connectedChannels.tiktok,
  );
  useEffect(() => {
    if (!hasAnyLiveSocialChannel) return;
    let active = true;
    const runTabSync = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastTabSyncAtRef.current < 60_000) return;
      lastTabSyncAtRef.current = now;
      void fetchSocialLeadsWorkspace(true)
        .then((fresh) => {
          if (!active) return;
          qc.setQueryData(["socialLeadsWorkspace"], fresh);
          void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
        })
        .catch(() => {
          // Non-fatal background sync error
        });
    };

    document.addEventListener("visibilitychange", runTabSync);
    window.addEventListener("focus", runTabSync);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", runTabSync);
      window.removeEventListener("focus", runTabSync);
    };
  }, [hasAnyLiveSocialChannel, qc]);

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

  const splitPosts = useMemo<SplitPostGroup[]>(() => {
    const postSummaryMap = new Map(posts.map((p) => [`${p.platform}:${p.postId}`, p]));
    const groups = new Map<string, SplitPostGroup>();

    for (const lead of filteredLeads) {
      const key = `${lead.platform}:${lead.postId}`;
      const leadActionMs = getLeadLastActionMs(lead);
      const leadActionIso = getLeadLastActionIso(lead);
      let group = groups.get(key);
      if (!group) {
        const summary = postSummaryMap.get(key);
        group = {
          key,
          platform: lead.platform,
          postId: lead.postId,
          caption: summary?.caption || lead.postCaption || "Social post",
          mediaUrl: summary?.mediaUrl || lead.postMediaUrl,
          postTimestamp: summary?.postTimestamp || lead.postTimestamp,
          productId: summary?.productId || lead.productId,
          productName: summary?.productName || lead.productName,
          productPrice: summary?.productPrice ?? lead.productPrice,
          leads: [],
          totalCount: 0,
          pendingCount: 0,
          repliedCount: 0,
          latestActionAt: leadActionIso,
          latestActionMs: leadActionMs,
          categoryCounts: {
            price: 0,
            purchase: 0,
            stock_size: 0,
            delivery: 0,
            contact_dm: 0,
            wholesale: 0,
          },
        };
        groups.set(key, group);
      }

      group.leads.push(lead);
      group.totalCount++;
      if (lead.status === "pending") group.pendingCount++;
      else if (lead.status !== "dismissed") group.repliedCount++;
      if (leadActionMs > group.latestActionMs) {
        group.latestActionMs = leadActionMs;
        group.latestActionAt = leadActionIso;
      }
      if (!group.mediaUrl && lead.postMediaUrl) group.mediaUrl = lead.postMediaUrl;
      if (!group.productId && lead.productId) {
        group.productId = lead.productId;
        group.productName = lead.productName;
        group.productPrice = lead.productPrice;
      }
      group.categoryCounts[lead.intentCategory]++;
    }

    const sortedGroups = Array.from(groups.values());
    for (const group of sortedGroups) {
      group.leads.sort((a, b) => getLeadLastActionMs(b) - getLeadLastActionMs(a));
    }
    return sortedGroups.sort((a, b) => b.latestActionMs - a.latestActionMs);
  }, [filteredLeads, posts]);

  const effectiveSelectedPost = useMemo(() => {
    if (splitPosts.length === 0) return null;
    if (postFilter !== "all") {
      const filteredMatch = splitPosts.find((p) => p.key === postFilter);
      if (filteredMatch) return filteredMatch;
    }
    if (selectedPostKey) {
      const match = splitPosts.find((p) => p.key === selectedPostKey);
      if (match) return match;
    }
    return splitPosts[0] ?? null;
  }, [splitPosts, postFilter, selectedPostKey]);

  useEffect(() => {
    if (!effectiveSelectedPost || activeSurface !== "organic") {
      setMobilePostViewOpen(false);
      setMobileProductSheetOpen(false);
    }
  }, [effectiveSelectedPost, activeSurface]);

  const activeDrawerLead = useMemo(() => {
    if (!activeDrawerLeadId) return null;
    return leads.find((l) => l.id === activeDrawerLeadId) ?? null;
  }, [leads, activeDrawerLeadId]);

  const openMenuLead = useMemo(() => {
    if (!openLeadMenuId) return null;
    return leads.find((l) => l.id === openLeadMenuId) ?? null;
  }, [leads, openLeadMenuId]);

  function openCommentDrawer(lead: SocialLeadRecord, tab: "dm" | "public" = "dm") {
    setOpenLeadMenuId(null);
    setSelectedPostKey(`${lead.platform}:${lead.postId}`);
    setDrawerInitialTab(tab);
    setActiveDrawerLeadId(lead.id);
  }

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
    postLiveSyncBroadcast({ type: "social:updated", leadId: lead.id, updatedLead: res.lead });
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
    const previousWorkspace = qc.getQueryData<SocialLeadsWorkspaceResponse>([
      "socialLeadsWorkspace",
    ]);
    const previousUnread = qc.getQueryData<number>(["socialLeadsUnreadCount"]);

    if (previousWorkspace) {
      const patched = patchSocialLeadInWorkspace(previousWorkspace, { leadId, status });
      qc.setQueryData(["socialLeadsWorkspace"], patched);
      qc.setQueryData(["socialLeadsUnreadCount"], patched.metrics.activeLeadsCount);
    }

    setBusyLeadId(leadId);
    const res = await updateSocialLeadStatus({ leadId, status });
    setBusyLeadId(null);
    if (res.error) {
      if (previousWorkspace) {
        qc.setQueryData(["socialLeadsWorkspace"], previousWorkspace);
      }
      if (previousUnread !== undefined) {
        qc.setQueryData(["socialLeadsUnreadCount"], previousUnread);
      }
      showToast(res.error);
      return;
    }
    if (res.lead) {
      qc.setQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"], (old) =>
        old
          ? patchSocialLeadInWorkspace(old, { leadId, status, updatedLead: res.lead })
          : old,
      );
    }
    postLiveSyncBroadcast({
      type: "social:updated",
      leadId,
      status,
      updatedLead: res.lead,
    });
    void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
    showToast(successMsg);
  }

  async function handleLinkProduct(lead: SocialLeadRecord, productId: string) {
    const previousWorkspace = qc.getQueryData<SocialLeadsWorkspaceResponse>([
      "socialLeadsWorkspace",
    ]);
    const nextProductId = productId || null;

    if (previousWorkspace) {
      const patched = patchSocialLeadInWorkspace(previousWorkspace, {
        leadId: lead.id,
        productId: nextProductId,
        applyProductToPost: true,
      });
      qc.setQueryData(["socialLeadsWorkspace"], patched);
    }

    setBusyLeadId(lead.id);
    const res = await updateSocialLeadStatus({
      leadId: lead.id,
      productId: nextProductId,
      applyProductToPost: true,
    });
    setBusyLeadId(null);
    if (res.error) {
      if (previousWorkspace) {
        qc.setQueryData(["socialLeadsWorkspace"], previousWorkspace);
      }
      showToast(res.error);
      return;
    }
    if (res.lead) {
      qc.setQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"], (old) =>
        old
          ? patchSocialLeadInWorkspace(old, {
              leadId: lead.id,
              productId: nextProductId,
              applyProductToPost: true,
              updatedLead: res.lead,
            })
          : old,
      );
    }
    postLiveSyncBroadcast({
      type: "social:updated",
      leadId: lead.id,
      productId: nextProductId,
      applyProductToPost: true,
      updatedLead: res.lead,
    });
    showToast(productId ? "Linked catalog product to lead." : "Cleared product link.");
  }

  async function handleModerateComment(lead: SocialLeadRecord) {
    const currentlyHidden = Boolean(hiddenLeadMap[lead.id]);
    const action = currentlyHidden ? "unhide" : "hide";
    setBusyLeadId(lead.id);
    try {
      const res = await moderateSocialCommentClient(lead.id, action);
      if (!res.ok) {
        showToast(res.structuredError?.remediation || res.error || "Could not moderate comment.");
        return;
      }
      setHiddenLeadMap((prev) => ({ ...prev, [lead.id]: action === "hide" }));
      showToast(
        res.data?.delivered
          ? `Comment ${action === "hide" ? "hidden" : "restored"} on ${lead.platform}.`
          : `Comment ${action === "hide" ? "marked hidden" : "restored"} (${res.data?.reason || "live remote delivery pending"} ).`,
      );
    } finally {
      setBusyLeadId(null);
    }
  }

  async function handleSyncLeadForms() {
    setSyncingForms(true);
    try {
      const res = await syncMetaLeadFormsClient();
      if (!res.ok) {
        showToast(res.structuredError?.remediation || res.error || "Could not sync Instant Forms.");
        return;
      }
      await refetchPaidForms();
      showToast(`Synced ${res.data?.forms?.length ?? 0} Facebook Instant Form(s).`);
    } finally {
      setSyncingForms(false);
    }
  }

  async function handleBackfillForm(formId: string) {
    setBackfillingFormId(formId);
    try {
      const res = await backfillPaidLeadsClient(formId);
      if (!res.ok) {
        showToast(
          res.structuredError?.remediation || res.error || "Could not backfill paid leads.",
        );
        return;
      }
      await refetchPaidForms();
      showToast(
        `Backfilled ${res.data?.insertedCount ?? 0} paid lead(s) with AES-256-GCM encryption.`,
      );
    } finally {
      setBackfillingFormId(null);
    }
  }

  async function handleRevealPaidLead(leadId: string) {
    if (revealedContacts[leadId]) {
      setRevealedContacts((prev) => {
        const next = { ...prev };
        delete next[leadId];
        return next;
      });
      return;
    }
    setPaidLeadBusyId(leadId);
    try {
      const res = await revealPaidLeadContactClient(leadId);
      if (!res.ok || !res.data?.contact) {
        showToast(res.error || "Could not decrypt lead contact.");
        return;
      }
      setRevealedContacts((prev) => ({ ...prev, [leadId]: res.data!.contact }));
    } finally {
      setPaidLeadBusyId(null);
    }
  }

  async function handleConvertPaidLead(leadId: string, createOrder: boolean) {
    setPaidLeadBusyId(leadId);
    try {
      const res = await convertPaidLeadClient(leadId, createOrder);
      if (!res.ok) {
        showToast(res.error || "Could not convert paid lead.");
        return;
      }
      await Promise.all([
        refetchPaidForms(),
        qc.invalidateQueries({ queryKey: ["customersWorkspace"] }),
        qc.invalidateQueries({ queryKey: ["ordersWorkspace"] }),
      ]);
      showToast(
        createOrder && res.data?.orderNumber
          ? `Converted lead to Customer & created Order #${res.data.orderNumber}.`
          : "Converted paid lead to Customer.",
      );
    } finally {
      setPaidLeadBusyId(null);
    }
  }

  const anySocialConnected =
    connectedChannels.instagram || connectedChannels.tiktok || connectedChannels.facebook;

  const activeFilterCount =
    (channelFilter !== "all" ? 1 : 0) +
    (intentFilter !== "all" ? 1 : 0) +
    (postFilter !== "all" ? 1 : 0) +
    (queueView !== "all" ? 1 : 0);

  function resetAllFilters() {
    setChannelFilter("all");
    setIntentFilter("all");
    setPostFilter("all");
    setSearchQuery("");
    setQueueView("all");
  }

  const paidLeadsCount = paidFormsWorkspace?.paidLeads?.length ?? 0;

  return (
    <AppShell
      title="Social Leads"
      inlineHeaderAction
      headerAction={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              void (activeSurface === "paid_forms" ? handleSyncLeadForms() : handleManualSync())
            }
            disabled={isFetching || syncingComments || syncingForms}
            aria-label={
              activeSurface === "paid_forms"
                ? syncingForms
                  ? "Syncing Forms"
                  : "Sync Forms"
                : syncingComments
                  ? "Syncing social leads"
                  : connectedChannels.tiktok
                    ? "Sync & Refresh"
                    : "Refresh"
            }
            title={
              activeSurface === "paid_forms"
                ? "Sync Forms"
                : connectedChannels.tiktok
                  ? "Sync & Refresh"
                  : "Refresh"
            }
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] disabled:opacity-60"
          >
            <RefreshCw
              size={17}
              className={
                isFetching || syncingComments || syncingForms ? "animate-spin text-[#6039F5]" : ""
              }
              aria-hidden="true"
            />
          </button>

          <div className="relative" data-header-menu-root>
            <button
              type="button"
              onClick={() => setHeaderMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={headerMenuOpen}
              aria-label="Social leads options"
              title="Options"
              className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border transition-colors ${
                headerMenuOpen
                  ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                  : "border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
              }`}
            >
              <MoreHorizontal size={18} aria-hidden="true" />
            </button>

            {headerMenuOpen && (
              <div
                role="menu"
                aria-label="Social leads options"
                className="absolute right-0 top-full z-40 mt-2 w-60 rounded-2xl border border-[#E5E2F5] bg-white p-1.5 shadow-xl"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setHeaderMenuOpen(false);
                    setLogModalOpen(true);
                  }}
                  className="flex min-h-[40px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-semibold text-[#16132B] transition-colors hover:bg-[#F7F6FC]"
                >
                  <MessageSquarePlus
                    size={15}
                    className="shrink-0 text-[#6039F5]"
                    aria-hidden="true"
                  />
                  <span>Log comment</span>
                </button>

                <div className="my-1 border-t border-[#F1EFF9]" />
                <p className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-[#7B7699]">
                  Lead Source
                </p>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeSurface === "organic"}
                  onClick={() => {
                    setActiveSurface("organic");
                    setHeaderMenuOpen(false);
                  }}
                  className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold transition-colors ${
                    activeSurface === "organic"
                      ? "bg-[#F2EEFE] text-[#4C26DC]"
                      : "text-[#16132B] hover:bg-[#F7F6FC]"
                  }`}
                >
                  <span className="truncate">Organic ({leads.length})</span>
                  {activeSurface === "organic" && <Check size={14} aria-hidden="true" />}
                </button>

                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeSurface === "paid_forms"}
                  onClick={() => {
                    setActiveSurface("paid_forms");
                    setHeaderMenuOpen(false);
                  }}
                  className={`mt-0.5 flex min-h-[40px] w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold transition-colors ${
                    activeSurface === "paid_forms"
                      ? "bg-[#F2EEFE] text-[#4C26DC]"
                      : "text-[#16132B] hover:bg-[#F7F6FC]"
                  }`}
                >
                  <span className="truncate">Paid Lead Ads ({paidLeadsCount})</span>
                  {activeSurface === "paid_forms" && <Check size={14} aria-hidden="true" />}
                </button>
              </div>
            )}
          </div>
        </div>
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

      {activeSurface === "paid_forms" && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E5E2F5] bg-white px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveSurface("organic")}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>Organic</span>
            </button>
            <span className="text-xs font-bold text-[#16132B]">
              Paid Lead Ads ({paidLeadsCount})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={syncingForms}
              onClick={() => void handleSyncLeadForms()}
              className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
            >
              <RefreshCw
                size={13}
                className={syncingForms ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>{syncingForms ? "Syncing Forms…" : "Sync Forms"}</span>
            </button>
            <button
              type="button"
              onClick={() => setSandboxLeadModalOpen(true)}
              className="btn btn-primary btn-sm gap-1.5 text-xs whitespace-nowrap"
            >
              <FileSpreadsheet size={13} aria-hidden="true" />
              <span>Add Sandbox Paid Lead</span>
            </button>
          </div>
        </div>
      )}

      {activeSurface === "paid_forms" ? (
        <div className="space-y-4">
          <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-[#16132B]">
                  Facebook Instant Forms &amp; Retention Mapping
                </h2>
                <p className="text-xs text-[#524E6E]">
                  Confirm field mappings and Meta Leads privacy notice before backfilling or
                  converting leads. All PII is encrypted at rest with AES-256-GCM.
                </p>
              </div>
              <span className="inline-flex items-center gap-1 rounded-md bg-[#ECFDF5] px-2.5 py-1 text-[11px] font-semibold text-[#065F46]">
                <Lock size={12} aria-hidden="true" />
                AES-256-GCM Encrypted
              </span>
            </div>

            {loadingPaidForms ? (
              <p className="mt-3 text-xs text-[#524E6E]">Loading Instant Forms…</p>
            ) : !(paidFormsWorkspace?.forms?.length ?? 0) ? (
              <div className="mt-3 rounded-xl border border-dashed border-[#D9D3F5] bg-[#FAF9FE] p-4 text-xs text-[#524E6E]">
                No Facebook Instant Forms synced yet. Connect your Facebook Page with{" "}
                <code>leads_retrieval</code> and click <strong>Sync Forms</strong>, or log a sandbox
                lead.
              </div>
            ) : (
              <div className="mt-3 divide-y divide-[#F1EFF9] rounded-xl border border-[#E5E2F5]">
                {paidFormsWorkspace!.forms.map((form) => (
                  <div
                    key={form.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-[#16132B]">{form.formName}</span>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            form.retentionNoticeConfirmed
                              ? "bg-[#ECFDF5] text-[#065F46]"
                              : "bg-[#FFFBEB] text-[#8A5300]"
                          }`}
                        >
                          {form.retentionNoticeConfirmed
                            ? "Retention Notice Confirmed"
                            : "Retention Confirmation Needed"}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#524E6E]">
                        Form ID: {form.formId} · {form.leadsCount} lead(s) · Webhook:{" "}
                        {form.subscribed ? "Subscribed" : "Manual"}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setMappingForm(form)}
                        className="btn btn-ghost btn-sm text-xs"
                      >
                        Configure Mapping &amp; Retention
                      </button>
                      <button
                        type="button"
                        disabled={backfillingFormId === form.formId}
                        onClick={() => void handleBackfillForm(form.formId)}
                        className="btn btn-primary btn-sm text-xs"
                      >
                        {backfillingFormId === form.formId ? "Backfilling…" : "Backfill Leads"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-bold text-[#16132B]">
              Captured Paid Leads ({paidFormsWorkspace?.paidLeads?.length ?? 0})
            </h2>
            {!(paidFormsWorkspace?.paidLeads?.length ?? 0) ? (
              <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6 text-center text-xs text-[#524E6E]">
                No paid leads captured yet.
              </div>
            ) : (
              paidFormsWorkspace!.paidLeads.map((pl) => {
                const revealed = revealedContacts[pl.id];
                const isBusy = paidLeadBusyId === pl.id;
                return (
                  <article
                    key={pl.id}
                    className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-[#16132B]">{pl.fullName}</p>
                        <p className="text-xs text-[#524E6E]">
                          {pl.formName}
                          {pl.campaignName ? ` · ${pl.campaignName}` : ""} ·{" "}
                          {formatRelativeLeadAge(pl.createdAt)}
                        </p>
                      </div>
                      <span
                        className={`rounded-md px-2.5 py-0.5 text-xs font-semibold ${
                          pl.status === "converted"
                            ? "bg-[#ECFDF5] text-[#065F46]"
                            : "bg-[#F2EEFE] text-[#4C26DC]"
                        }`}
                      >
                        {pl.status === "converted" ? "Converted" : "New Paid Lead"}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2 rounded-xl bg-[#F7F6FC] p-3 text-xs sm:grid-cols-3">
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">Phone</span>
                        <p className="font-mono font-semibold text-[#16132B]">
                          {revealed ? revealed.phone || "—" : pl.contactPreview.phoneMasked || "—"}
                        </p>
                      </div>
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">Email</span>
                        <p className="font-mono font-semibold text-[#16132B]">
                          {revealed ? revealed.email || "—" : pl.contactPreview.emailMasked || "—"}
                        </p>
                      </div>
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">City</span>
                        <p className="font-semibold text-[#16132B]">
                          {revealed ? revealed.city || "—" : pl.contactPreview.city || "—"}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-[#F1EFF9] pt-2.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRevealPaidLead(pl.id)}
                        className="btn btn-ghost btn-sm gap-1.5 text-xs"
                      >
                        {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                        <span>{revealed ? "Mask Contact" : "Reveal Contact"}</span>
                      </button>

                      {pl.status !== "converted" ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConvertPaidLead(pl.id, false)}
                            className="btn btn-ghost btn-sm gap-1.5 text-xs"
                          >
                            <UserPlus size={13} />
                            <span>Convert to Customer</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConvertPaidLead(pl.id, true)}
                            className="btn btn-primary btn-sm gap-1.5 text-xs"
                          >
                            <ShieldCheck size={13} />
                            <span>Convert &amp; Create Order</span>
                          </button>
                        </>
                      ) : (
                        <Link
                          to="/customers"
                          search={{ q: pl.fullName }}
                          className="btn btn-ghost btn-sm gap-1.5 text-xs !text-[#065F46]"
                        >
                          <UserCheck size={13} />
                          <span>View Customer</span>
                        </Link>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </section>
        </div>
      ) : (
        <>
          {/* A. Compact Top Stat Bar — 2x2 on mobile/tablet, 4 across on lg+ */}
          <section
            aria-label="Social Leads performance summary"
            className="mb-3 grid grid-cols-2 gap-2 sm:gap-2.5 lg:grid-cols-4"
          >
            <div className="rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 sm:px-3.5 sm:py-2.5">
              <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                Active Leads
              </span>
              <p className="mt-0.5 text-base font-bold leading-snug text-[#16132B] tabular-nums sm:text-lg">
                {isLoading ? "—" : metrics.activeLeadsCount}
              </p>
              <p className="mt-0.5 truncate text-[10.5px] leading-tight text-[#524E6E] tabular-nums">
                {metrics.suppressedNoiseCount > 0
                  ? `${metrics.suppressedNoiseCount} noise filtered`
                  : `${metrics.handledCount} handled`}
              </p>
            </div>

            <div className="rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 sm:px-3.5 sm:py-2.5">
              <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                Top Intents
              </span>
              <div className="mt-1 grid grid-cols-2 gap-1 text-[10.5px]">
                {(
                  ["price", "purchase", "stock_size", "delivery"] as SocialLeadIntentCategory[]
                ).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setIntentFilter((cur) => (cur === cat ? "all" : cat))}
                    className={`flex min-h-[22px] items-center justify-between gap-1 rounded px-1.5 py-0.5 text-left transition-colors ${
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
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 sm:px-3.5 sm:py-2.5">
              <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                Pipeline Value
              </span>
              <p className="mt-0.5 truncate text-base font-bold leading-snug text-[#16132B] tabular-nums sm:text-lg">
                {isLoading ? "—" : naira(metrics.potentialPipelineValue)}
              </p>
              <p className="mt-0.5 truncate text-[10.5px] leading-tight text-[#524E6E] tabular-nums">
                {metrics.pricedLeadCount > 0
                  ? `${metrics.pricedLeadCount} linked ${metrics.pricedLeadCount === 1 ? "item" : "items"}`
                  : "Tag products to price"}
              </p>
            </div>

            <div className="rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 sm:px-3.5 sm:py-2.5">
              <span className="block truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                Avg. Response
              </span>
              <p className="mt-0.5 text-base font-bold leading-snug text-[#16132B] tabular-nums sm:text-lg">
                {isLoading ? "—" : formatAverageResponseTime(metrics.avgResponseMinutes)}
              </p>
              <p className="mt-0.5 truncate text-[10.5px] leading-tight text-[#524E6E]">
                Goal: under 1h
              </p>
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
                className="field !pl-9 !min-h-[44px] !text-sm sm:!min-h-[40px]"
              />
            </div>

            <button
              type="button"
              onClick={() => setFilterDrawerOpen(true)}
              aria-expanded={filterDrawerOpen}
              aria-controls="social-leads-filter-drawer"
              className={`btn btn-sm gap-1.5 whitespace-nowrap shrink-0 !min-h-[44px] sm:!min-h-[40px] ${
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
                className="btn btn-ghost btn-sm whitespace-nowrap shrink-0 !min-h-[44px] !px-3 text-xs sm:!min-h-[40px]"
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
                      {filteredLeads.length} matching{" "}
                      {filteredLeads.length === 1 ? "lead" : "leads"}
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
                    <div
                      className="grid grid-cols-1 gap-1.5"
                      role="group"
                      aria-label="Queue status"
                    >
                      {(
                        [
                          { id: "all", label: "All Leads" },
                          { id: "action", label: "Action Needed" },
                          { id: "handled", label: "Handled & Converted" },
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
                    <div
                      className="grid grid-cols-2 gap-2"
                      role="group"
                      aria-label="Channel filter"
                    >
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
                  Personal TikTok accounts cannot sync comments or DMs into Selliboo. In TikTok, go
                  to{" "}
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
                  Questions asking for price, sizes, delivery, or account details on your posts
                  appear here automatically while emoji tags and praise are filtered out.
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

          {/* C. Mobile Standalone Pages (Posts Feed -> Full-Page Post Detail) & Desktop 2-Column Split */}
          {!isLoading && !error && effectiveSelectedPost && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[330px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)] lg:items-start">
              {/* Mobile Page 1 / Desktop Left Column: Social Posts with Sales Comments */}
              <aside
                aria-label="Posts with sales comments"
                className="overflow-hidden rounded-2xl border border-[#E5E2F5] bg-white"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[#E5E2F5] px-4 py-3.5">
                  <div>
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                      Posts with Sales Comments
                    </h2>
                    <p className="mt-0.5 text-[11px] text-[#7B7699] lg:hidden">
                      Tap a post to view buyers &amp; reply
                    </p>
                  </div>
                  <span className="text-xs font-bold text-[#16132B] tabular-nums">
                    {splitPosts.length}
                  </span>
                </div>

                <div className="divide-y divide-[#F1EFF9] lg:max-h-[calc(100vh-260px)] lg:overflow-y-auto">
                  {splitPosts.map((postGroup) => {
                    const isSelected = effectiveSelectedPost.key === postGroup.key;
                    const topIntents = (
                      Object.entries(postGroup.categoryCounts) as Array<
                        [SocialLeadIntentCategory, number]
                      >
                    )
                      .filter(([, count]) => count > 0)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 2);

                    return (
                      <button
                        key={postGroup.key}
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => {
                          setSelectedPostKey(postGroup.key);
                          setOpenLeadMenuId(null);
                          if (postFilter !== "all" && postFilter !== postGroup.key) {
                            setPostFilter("all");
                          }
                          setMobilePostViewOpen(true);
                        }}
                        className={`flex min-h-[76px] w-full items-start gap-3.5 px-4 py-4 text-left transition-colors ${
                          isSelected
                            ? "bg-white hover:bg-[#FAF9FE] lg:bg-[#F7F6FC] lg:ring-1 lg:ring-inset lg:ring-[#6039F5]"
                            : "bg-white hover:bg-[#FAF9FE]"
                        }`}
                      >
                        <PostMediaThumb
                          mediaUrl={postGroup.mediaUrl}
                          caption={postGroup.caption}
                          size="lg"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5 text-xs">
                              <PlatformBadge platform={postGroup.platform} />
                              <span aria-hidden="true" className="text-[#C6C0DE]">
                                ·
                              </span>
                              <span className="truncate text-[11px] text-[#524E6E] tabular-nums">
                                {formatRelativeLeadAge(postGroup.latestActionAt)}
                              </span>
                            </div>
                            <ChevronRight
                              size={16}
                              aria-hidden="true"
                              className={
                                isSelected
                                  ? "shrink-0 text-[#524E6E] lg:text-[#6039F5]"
                                  : "shrink-0 text-[#9B95B8]"
                              }
                            />
                          </div>

                          <p className="line-clamp-2 text-[13px] font-semibold leading-snug text-[#16132B]">
                            {postGroup.caption}
                          </p>

                          {postGroup.productName && (
                            <p className="truncate text-[11px] font-semibold text-[#4C26DC]">
                              {postGroup.productName}
                              {typeof postGroup.productPrice === "number"
                                ? ` · ${naira(postGroup.productPrice)}`
                                : ""}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-[#524E6E] tabular-nums">
                            <span
                              className={
                                postGroup.pendingCount > 0 ? "font-semibold text-[#16132B]" : ""
                              }
                            >
                              {postGroup.pendingCount} pending
                            </span>
                            <span aria-hidden="true" className="text-[#C6C0DE]">
                              ·
                            </span>
                            <span>
                              {postGroup.totalCount}{" "}
                              {postGroup.totalCount === 1 ? "comment" : "comments"}
                            </span>
                            {topIntents.map(([cat, count]) => (
                              <span key={cat} className="inline-flex items-center gap-1">
                                <span aria-hidden="true" className="text-[#C6C0DE]">
                                  ·
                                </span>
                                <span>
                                  {INTENT_CATEGORY_META[cat].shortLabel} {count}
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Mobile Page 2 (Full-Page Overlay) / Desktop Right Column: Selected Post Header + Sales Comments */}
              <section
                aria-label="Sales comments for selected post"
                className={
                  mobilePostViewOpen
                    ? "fixed inset-0 z-40 flex flex-col bg-[#F7F6FC] lg:static lg:inset-auto lg:z-auto lg:block lg:overflow-visible lg:rounded-2xl lg:border lg:border-[#E5E2F5] lg:bg-white"
                    : "hidden lg:block lg:overflow-visible lg:rounded-2xl lg:border lg:border-[#E5E2F5] lg:bg-white"
                }
              >
                {/* Mobile Full-Page Top App Bar (<= 15% mobile height) */}
                <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#E5E2F5] bg-white/95 px-2 backdrop-blur-md lg:hidden">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenLeadMenuId(null);
                      setMobileProductSheetOpen(false);
                      setMobilePostViewOpen(false);
                    }}
                    aria-label="Back to posts"
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#16132B] transition-colors hover:bg-[#F7F6FC] active:scale-[0.97]"
                  >
                    <ArrowLeft size={20} aria-hidden="true" />
                  </button>

                  <div className="min-w-0 flex-1 text-center">
                    <p className="truncate text-sm font-bold text-[#16132B]">
                      {effectiveSelectedPost.caption || "Sales Comments"}
                    </p>
                    <p className="truncate text-[11px] text-[#524E6E] tabular-nums">
                      {effectiveSelectedPost.platform.charAt(0).toUpperCase() +
                        effectiveSelectedPost.platform.slice(1)}{" "}
                      · {effectiveSelectedPost.totalCount}{" "}
                      {effectiveSelectedPost.totalCount === 1 ? "comment" : "comments"}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setMobileProductSheetOpen(true)}
                    aria-label="Tag post product"
                    title={
                      effectiveSelectedPost.productName
                        ? `Tagged: ${effectiveSelectedPost.productName}`
                        : "Tag post product"
                    }
                    className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors active:scale-[0.97] ${
                      effectiveSelectedPost.productId
                        ? "bg-[#F2EEFE] text-[#4C26DC]"
                        : "text-[#16132B] hover:bg-[#F7F6FC]"
                    }`}
                  >
                    <Tag size={19} aria-hidden="true" />
                  </button>
                </header>

                {/* Scrollable Body on Mobile Full Page / Normal Flow on Desktop */}
                <div className="flex-1 overflow-y-auto overscroll-contain lg:overflow-visible">
                  {/* Selected Post Context Header */}
                  <div className="m-3 rounded-2xl border border-[#E5E2F5] bg-white p-4 lg:m-0 lg:rounded-none lg:rounded-t-2xl lg:border-0 lg:border-b lg:bg-[#FAF9FE] lg:px-5 lg:py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <PostMediaThumb
                          mediaUrl={effectiveSelectedPost.mediaUrl}
                          caption={effectiveSelectedPost.caption}
                          size="lg"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <PlatformBadge platform={effectiveSelectedPost.platform} />
                            <span aria-hidden="true" className="text-[#C6C0DE]">
                              ·
                            </span>
                            <span className="text-[#524E6E] tabular-nums">
                              Active {formatRelativeLeadAge(effectiveSelectedPost.latestActionAt)}
                            </span>
                            <span aria-hidden="true" className="text-[#C6C0DE]">
                              ·
                            </span>
                            <span className="font-semibold text-[#16132B] tabular-nums">
                              {effectiveSelectedPost.pendingCount} pending of{" "}
                              {effectiveSelectedPost.totalCount}
                            </span>
                          </div>
                          <p className="text-sm font-semibold leading-snug text-[#16132B]">
                            {effectiveSelectedPost.caption}
                          </p>
                          {effectiveSelectedPost.productName && (
                            <button
                              type="button"
                              onClick={() => setMobileProductSheetOpen(true)}
                              className="inline-flex items-center gap-1.5 pt-0.5 text-xs font-semibold text-[#4C26DC] hover:underline lg:hidden"
                            >
                              <Tag size={12} aria-hidden="true" />
                              <span className="truncate">
                                {effectiveSelectedPost.productName}
                                {typeof effectiveSelectedPost.productPrice === "number"
                                  ? ` · ${naira(effectiveSelectedPost.productPrice)}`
                                  : ""}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {effectiveSelectedPost.leads[0] && (
                        <div className="hidden items-center gap-1.5 lg:flex">
                          <Tag size={13} aria-hidden="true" className="shrink-0 text-[#7B7699]" />
                          <select
                            aria-label="Tag catalog product for all comments on this post"
                            value={effectiveSelectedPost.productId ?? ""}
                            disabled={busyLeadId === effectiveSelectedPost.leads[0].id}
                            onChange={(e) => {
                              const rep = effectiveSelectedPost.leads[0];
                              if (rep) void handleLinkProduct(rep, e.target.value);
                            }}
                            className="min-h-[34px] w-52 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-medium text-[#16132B] focus:border-[#6039F5]"
                          >
                            <option value="">Tag post product...</option>
                            {catalogProducts.map((prod) => (
                              <option key={prod.id} value={prod.id}>
                                {prod.name} ({naira(prod.price)})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    {/* Inline Post Comment Trend Breakdown */}
                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#E5E2F5]/70 pt-2.5 text-[11px] text-[#524E6E] tabular-nums">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#16132B]">
                        <TrendingUp size={12} aria-hidden="true" className="text-[#6039F5]" />
                        Post trend:
                      </span>
                      {(
                        Object.entries(effectiveSelectedPost.categoryCounts) as Array<
                          [SocialLeadIntentCategory, number]
                        >
                      )
                        .filter(([, count]) => count > 0)
                        .sort((a, b) => b[1] - a[1])
                        .map(([cat, count]) => (
                          <span key={cat}>
                            {INTENT_CATEGORY_META[cat].label}:{" "}
                            <strong className="font-semibold text-[#16132B]">{count}</strong>
                          </span>
                        ))}
                    </div>
                  </div>

                  {/* Sales Comments List for Selected Post */}
                  <div className="space-y-3 px-3 pb-8 lg:space-y-0 lg:px-0 lg:pb-0 lg:divide-y lg:divide-[#F1EFF9]">
                    {effectiveSelectedPost.leads.map((lead, leadIdx) => {
                      const meta = INTENT_CATEGORY_META[lead.intentCategory];
                      const isBusy = busyLeadId === lead.id;
                      const isDrawerOpen = activeDrawerLead?.id === lead.id;
                      const isMenuOpen = openLeadMenuId === lead.id;
                      const isManualOnly =
                        (lead.status === "replied_dm" &&
                          Boolean(lead.dmDeliveryProvider?.endsWith("_manual"))) ||
                        (lead.status === "replied_public" &&
                          Boolean(lead.publicDeliveryProvider?.endsWith("_manual")));
                      const replyCount = lead.replyHistory?.length ?? 0;
                      const isLastDesktopRow = leadIdx === effectiveSelectedPost.leads.length - 1;

                      return (
                        <article
                          key={lead.id}
                          onClick={() => openCommentDrawer(lead, "dm")}
                          className={`cursor-pointer rounded-2xl border border-[#E5E2F5] bg-white p-4 transition-colors lg:rounded-none lg:border-0 lg:px-5 lg:py-4 ${
                            isLastDesktopRow ? "lg:rounded-b-2xl" : ""
                          } ${isDrawerOpen ? "lg:bg-[#FAF9FE]" : "hover:bg-[#FAF9FE]/75"}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <LeadAvatar
                                avatarUrl={lead.commenterAvatar}
                                handle={lead.commenterHandle}
                              />
                              <div className="min-w-0">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate text-sm font-bold text-[#16132B]">
                                    {lead.commenterHandle}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className="hidden text-[#C6C0DE] sm:inline"
                                  >
                                    ·
                                  </span>
                                  <span className="hidden text-xs text-[#524E6E] tabular-nums sm:inline">
                                    {formatRelativeLeadAge(lead.createdAt)}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] sm:text-xs">
                                  <span className="text-[#524E6E] tabular-nums sm:hidden">
                                    {formatRelativeLeadAge(lead.createdAt)}
                                  </span>
                                  <span aria-hidden="true" className="text-[#C6C0DE] sm:hidden">
                                    ·
                                  </span>
                                  <span className={`font-semibold ${meta.accentText}`}>
                                    {meta.label}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5 text-[11px] sm:text-xs">
                              {lead.status !== "pending" ? (
                                <span
                                  className={`inline-flex items-center gap-1 font-semibold whitespace-nowrap ${
                                    isManualOnly ? "text-[#B45309]" : "text-[#16A34A]"
                                  }`}
                                >
                                  <CheckCircle2 size={13} aria-hidden="true" />
                                  {lead.status === "replied_dm" && isManualOnly
                                    ? "DM logged"
                                    : lead.status === "replied_public" && isManualOnly
                                      ? "Reply logged"
                                      : statusLabel(lead.status)}
                                </span>
                              ) : (
                                <span className="font-semibold text-[#6039F5] whitespace-nowrap">
                                  Action needed
                                </span>
                              )}
                              <ChevronRight
                                size={14}
                                aria-hidden="true"
                                className="text-[#9B95B8] lg:hidden"
                              />
                            </div>
                          </div>

                          <div className="mt-3 pl-0 sm:pl-11">
                            <HighlightedComment
                              commentText={lead.commentText}
                              matchedKeywords={lead.matchedKeywords}
                            />

                            {(lead.dmReplyText || lead.publicReplyText) && (
                              <p className="mt-2 truncate text-xs text-[#524E6E]">
                                <span className="font-semibold text-[#16132B]">
                                  {lead.dmReplyText
                                    ? lead.dmDeliveryProvider?.endsWith("_manual")
                                      ? "DM logged:"
                                      : "DM sent:"
                                    : lead.publicDeliveryProvider?.endsWith("_manual")
                                      ? "Reply logged:"
                                      : "Public reply:"}
                                </span>{" "}
                                {lead.dmReplyText || lead.publicReplyText}
                                {replyCount > 1 ? ` · ${replyCount} replies` : ""}
                              </p>
                            )}

                            <div
                              className="mt-3.5 flex items-center gap-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openCommentDrawer(lead, "dm")}
                                className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-none"
                              >
                                <Send size={13} aria-hidden="true" />
                                <span>{lead.dmReplyText ? "Follow-up DM" : "Send Private DM"}</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openCommentDrawer(lead, "public")}
                                className="btn btn-ghost btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-none"
                              >
                                <MessageCircle size={13} aria-hidden="true" />
                                <span>Public Reply</span>
                              </button>

                              {/* Option Icon Button: hides secondary actions (Comment Trend, Add to Customers, Hide, Dismiss/Reopen) */}
                              <div className="relative ml-auto shrink-0" data-lead-menu-root>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  aria-label={`More options for ${lead.commenterHandle}`}
                                  aria-expanded={isMenuOpen}
                                  aria-haspopup="menu"
                                  onClick={() =>
                                    setOpenLeadMenuId((cur) => (cur === lead.id ? null : lead.id))
                                  }
                                  className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] transition-colors hover:border-[#C6C0DE] hover:text-[#16132B] sm:h-9 sm:w-9 sm:rounded-lg"
                                >
                                  <MoreHorizontal size={17} aria-hidden="true" />
                                </button>

                                {isMenuOpen && (
                                  <div
                                    role="menu"
                                    aria-label={`Actions for ${lead.commenterHandle}`}
                                    className="hidden sm:block absolute right-0 bottom-full mb-1.5 z-30 w-52 rounded-xl border border-[#E5E2F5] bg-white p-1.5 shadow-xl"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => openCommentDrawer(lead, "dm")}
                                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                                    >
                                      <TrendingUp size={14} className="text-[#6039F5]" />
                                      <span>Open Comment Trend</span>
                                    </button>

                                    {lead.customerId ? (
                                      <Link
                                        to="/customers"
                                        search={{ q: lead.commenterHandle.replace(/^@/, "") }}
                                        onClick={() => setOpenLeadMenuId(null)}
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#065F46] hover:bg-[#F7F6FC]"
                                      >
                                        <UserCheck size={14} />
                                        <span>View Customer</span>
                                      </Link>
                                    ) : (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setOpenLeadMenuId(null);
                                          void handleConvertToCustomer(lead);
                                        }}
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                                      >
                                        <UserPlus size={14} className="text-[#524E6E]" />
                                        <span>Add to Customers</span>
                                      </button>
                                    )}

                                    {(lead.platform === "facebook" ||
                                      lead.platform === "instagram") && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setOpenLeadMenuId(null);
                                          void handleModerateComment(lead);
                                        }}
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                                      >
                                        {hiddenLeadMap[lead.id] ? (
                                          <Eye size={14} className="text-[#524E6E]" />
                                        ) : (
                                          <EyeOff size={14} className="text-[#524E6E]" />
                                        )}
                                        <span>
                                          {hiddenLeadMap[lead.id]
                                            ? "Unhide Comment"
                                            : "Hide Comment"}
                                        </span>
                                      </button>
                                    )}

                                    <div className="my-1 border-t border-[#F1EFF9]" />

                                    {lead.status === "pending" ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setOpenLeadMenuId(null);
                                          void handleStatusUpdate(
                                            lead.id,
                                            "dismissed",
                                            "Lead dismissed.",
                                          );
                                        }}
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                                      >
                                        <Check size={14} />
                                        <span>Dismiss Lead</span>
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={isBusy}
                                        onClick={() => {
                                          setOpenLeadMenuId(null);
                                          void handleStatusUpdate(
                                            lead.id,
                                            "pending",
                                            "Moved back to Action Queue.",
                                          );
                                        }}
                                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                                      >
                                        <RotateCcw size={14} />
                                        <span>Reopen Lead</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* Mobile Bottom Sheet: Tag Post Product */}
          {mobileProductSheetOpen && effectiveSelectedPost && effectiveSelectedPost.leads[0] && (
            <div
              className="fixed inset-0 z-50 flex items-end bg-[#16132B]/45 backdrop-blur-[2px] lg:hidden"
              onClick={() => setMobileProductSheetOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="mobile-tag-product-title"
                className="flex max-h-[80dvh] w-full flex-col rounded-t-3xl bg-white shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mx-auto my-3 h-1.5 w-10 shrink-0 rounded-full bg-[#D9D3F5]" />
                <div className="flex items-center justify-between border-b border-[#F1EFF9] px-5 pb-3.5">
                  <div>
                    <h2
                      id="mobile-tag-product-title"
                      className="text-base font-bold text-[#16132B]"
                    >
                      Tag Post Product
                    </h2>
                    <p className="text-xs text-[#524E6E]">
                      Links product pricing to all sales comments on this post
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileProductSheetOpen(false)}
                    aria-label="Close product picker"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F7F6FC] text-[#524E6E]"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="flex-1 divide-y divide-[#F1EFF9] overflow-y-auto px-4 py-2">
                  <button
                    type="button"
                    disabled={busyLeadId === effectiveSelectedPost.leads[0].id}
                    onClick={() => {
                      const rep = effectiveSelectedPost.leads[0];
                      setMobileProductSheetOpen(false);
                      if (rep) void handleLinkProduct(rep, "");
                    }}
                    className="flex min-h-[52px] w-full items-center justify-between gap-3 px-2 text-left text-sm"
                  >
                    <span
                      className={
                        !effectiveSelectedPost.productId
                          ? "font-bold text-[#4C26DC]"
                          : "font-medium text-[#524E6E]"
                      }
                    >
                      No product linked
                    </span>
                    {!effectiveSelectedPost.productId && (
                      <Check size={16} className="shrink-0 text-[#4C26DC]" />
                    )}
                  </button>

                  {catalogProducts.map((prod) => {
                    const selected = effectiveSelectedPost.productId === prod.id;
                    return (
                      <button
                        key={prod.id}
                        type="button"
                        disabled={busyLeadId === effectiveSelectedPost.leads[0]?.id}
                        onClick={() => {
                          const rep = effectiveSelectedPost.leads[0];
                          setMobileProductSheetOpen(false);
                          if (rep) void handleLinkProduct(rep, prod.id);
                        }}
                        className="flex min-h-[56px] w-full items-center justify-between gap-3 px-2 py-2.5 text-left"
                      >
                        <div className="min-w-0 flex-1">
                          <p
                            className={`truncate text-sm ${
                              selected ? "font-bold text-[#4C26DC]" : "font-semibold text-[#16132B]"
                            }`}
                          >
                            {prod.name}
                          </p>
                          <p className="text-xs text-[#524E6E] tabular-nums">{naira(prod.price)}</p>
                        </div>
                        {selected && <Check size={17} className="shrink-0 text-[#4C26DC]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Mobile Bottom Action Sheet for Commenter Option Menu (< sm) */}
          {openMenuLead && (
            <div
              className="fixed inset-0 z-50 flex items-end bg-[#16132B]/45 backdrop-blur-[2px] sm:hidden"
              data-lead-menu-root
              onClick={() => setOpenLeadMenuId(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={`Options for ${openMenuLead.commenterHandle}`}
                className="w-full rounded-t-3xl bg-white pb-6 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mx-auto my-3 h-1.5 w-10 rounded-full bg-[#D9D3F5]" />
                <div className="border-b border-[#F1EFF9] px-5 pb-3">
                  <p className="truncate text-sm font-bold text-[#16132B]">
                    {openMenuLead.commenterHandle}
                  </p>
                  <p className="truncate text-xs text-[#524E6E]">{openMenuLead.commentText}</p>
                </div>

                <div className="divide-y divide-[#F1EFF9] px-3 pt-1">
                  <button
                    type="button"
                    onClick={() => openCommentDrawer(openMenuLead, "dm")}
                    className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#16132B]"
                  >
                    <TrendingUp size={17} className="shrink-0 text-[#6039F5]" />
                    <span>Open Comment Trend</span>
                  </button>

                  {openMenuLead.customerId ? (
                    <Link
                      to="/customers"
                      search={{ q: openMenuLead.commenterHandle.replace(/^@/, "") }}
                      onClick={() => setOpenLeadMenuId(null)}
                      className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#065F46]"
                    >
                      <UserCheck size={17} className="shrink-0" />
                      <span>View Customer</span>
                    </Link>
                  ) : (
                    <button
                      type="button"
                      disabled={busyLeadId === openMenuLead.id}
                      onClick={() => {
                        const target = openMenuLead;
                        setOpenLeadMenuId(null);
                        void handleConvertToCustomer(target);
                      }}
                      className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#16132B]"
                    >
                      <UserPlus size={17} className="shrink-0 text-[#524E6E]" />
                      <span>Add to Customers</span>
                    </button>
                  )}

                  {(openMenuLead.platform === "facebook" ||
                    openMenuLead.platform === "instagram") && (
                    <button
                      type="button"
                      disabled={busyLeadId === openMenuLead.id}
                      onClick={() => {
                        const target = openMenuLead;
                        setOpenLeadMenuId(null);
                        void handleModerateComment(target);
                      }}
                      className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#16132B]"
                    >
                      {hiddenLeadMap[openMenuLead.id] ? (
                        <Eye size={17} className="shrink-0 text-[#524E6E]" />
                      ) : (
                        <EyeOff size={17} className="shrink-0 text-[#524E6E]" />
                      )}
                      <span>
                        {hiddenLeadMap[openMenuLead.id] ? "Unhide Comment" : "Hide Comment"}
                      </span>
                    </button>
                  )}

                  {openMenuLead.status === "pending" ? (
                    <button
                      type="button"
                      disabled={busyLeadId === openMenuLead.id}
                      onClick={() => {
                        const target = openMenuLead;
                        setOpenLeadMenuId(null);
                        void handleStatusUpdate(target.id, "dismissed", "Lead dismissed.");
                      }}
                      className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#524E6E]"
                    >
                      <Check size={17} className="shrink-0" />
                      <span>Dismiss Lead</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyLeadId === openMenuLead.id}
                      onClick={() => {
                        const target = openMenuLead;
                        setOpenLeadMenuId(null);
                        void handleStatusUpdate(
                          target.id,
                          "pending",
                          "Moved back to Action Queue.",
                        );
                      }}
                      className="flex min-h-[52px] w-full items-center gap-3 px-2 text-left text-sm font-semibold text-[#524E6E]"
                    >
                      <RotateCcw size={17} className="shrink-0" />
                      <span>Reopen Lead</span>
                    </button>
                  )}
                </div>

                <div className="px-4 pt-3">
                  <button
                    type="button"
                    onClick={() => setOpenLeadMenuId(null)}
                    className="btn btn-ghost w-full"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Right-Side Slide-Over Drawer: Comment Trend, Live Thread & Tabbed Reply Composer */}
      {activeDrawerLead && (
        <CommentThreadDrawer
          lead={activeDrawerLead}
          initialTab={drawerInitialTab}
          businessName={workspace?.businessName ?? "Your shop"}
          storefrontSlug={workspace?.storefrontSlug ?? ""}
          catalogProducts={catalogProducts}
          busy={busyLeadId === activeDrawerLead.id}
          isHidden={Boolean(hiddenLeadMap[activeDrawerLead.id])}
          onSelectLead={(nextLead) => {
            setSelectedPostKey(`${nextLead.platform}:${nextLead.postId}`);
            setActiveDrawerLeadId(nextLead.id);
          }}
          onConvertCustomer={() => void handleConvertToCustomer(activeDrawerLead)}
          onModerate={() => void handleModerateComment(activeDrawerLead)}
          onUpdateStatus={(status, msg) =>
            void handleStatusUpdate(activeDrawerLead.id, status, msg)
          }
          onClose={() => setActiveDrawerLeadId(null)}
          onReplied={async (info) => {
            const leadId = activeDrawerLead.id;
            const current = qc.getQueryData<SocialLeadsWorkspaceResponse>([
              "socialLeadsWorkspace",
            ]);
            if (current) {
              const nextStatus = info.toLowerCase().includes("public")
                ? "replied_public"
                : "replied_dm";
              const patched = patchSocialLeadInWorkspace(current, { leadId, status: nextStatus });
              qc.setQueryData(["socialLeadsWorkspace"], patched);
              qc.setQueryData(["socialLeadsUnreadCount"], patched.metrics.activeLeadsCount);
            }
            postLiveSyncBroadcast({ type: "social:updated", leadId });
            postLiveSyncBroadcast({ type: "badges:refresh" });
            showToast(info);
            await Promise.all([
              invalidateLeads(),
              qc.invalidateQueries({ queryKey: ["socialLeadThread", leadId] }),
              qc.invalidateQueries({ queryKey: ["conversations"] }),
              qc.invalidateQueries({ queryKey: ["allInboxMessages"] }),
              qc.invalidateQueries({ queryKey: ["threadMessages"] }),
              qc.invalidateQueries({ queryKey: ["inboxWorkspace"] }),
              qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] }),
            ]);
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
            postLiveSyncBroadcast({ type: "social:updated" });
            await invalidateLeads();
            setLogModalOpen(false);
            showToast(msg);
          }}
        />
      )}

      {/* Modal 4: Configure Instant Form Mapping & Retention */}
      {mappingForm && (
        <LeadFormMappingModal
          form={mappingForm}
          onClose={() => setMappingForm(null)}
          onSaved={async (msg) => {
            await refetchPaidForms();
            setMappingForm(null);
            showToast(msg);
          }}
        />
      )}

      {/* Modal 5: Add Sandbox Paid Lead */}
      {sandboxLeadModalOpen && (
        <SandboxPaidLeadModal
          forms={paidFormsWorkspace?.forms ?? []}
          onClose={() => setSandboxLeadModalOpen(false)}
          onSaved={async (msg) => {
            await refetchPaidForms();
            setSandboxLeadModalOpen(false);
            showToast(msg);
          }}
        />
      )}
    </AppShell>
  );
}

type ReplyFeedbackState = {
  kind: "error" | "warning";
  message: string;
  remedialAction?: string | undefined;
  reconnectUrl?: string | undefined;
  missingPermissions?: string[] | undefined;
  canSaveManualFallback?: boolean | undefined;
};

function parseSettingsReconnectSearch(reconnectUrl?: string): {
  tab: "channels";
  permissions?: "facebook" | "instagram" | "whatsapp" | undefined;
  reconnect?: string | undefined;
  capabilities?: string | undefined;
} {
  if (!reconnectUrl) return { tab: "channels" };
  try {
    const u = new URL(reconnectUrl, "https://selliboo.local");
    const perm = u.searchParams.get("permissions");
    const permissions: "facebook" | "instagram" | "whatsapp" | undefined =
      perm === "facebook" || perm === "instagram" || perm === "whatsapp" ? perm : undefined;
    const reconnect = u.searchParams.get("reconnect") ?? undefined;
    const capabilities = u.searchParams.get("capabilities") ?? undefined;
    return {
      tab: "channels",
      ...(permissions ? { permissions } : {}),
      ...(reconnect ? { reconnect } : {}),
      ...(capabilities ? { capabilities } : {}),
    };
  } catch {
    return { tab: "channels" };
  }
}

function ReplyDeliveryFeedback({
  feedback,
  manualLabel,
  submitting,
  onManualConfirm,
}: {
  feedback: ReplyFeedbackState;
  manualLabel: string;
  submitting: boolean;
  onManualConfirm: () => void;
}) {
  const isError = feedback.kind === "error";
  return (
    <div
      role="alert"
      className={`rounded-xl border px-3.5 py-2.5 text-xs ${
        isError
          ? "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
          : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
      }`}
    >
      <p className="font-semibold">{feedback.message}</p>
      {feedback.remedialAction && (
        <p className="mt-1 text-[11px] leading-relaxed opacity-90">{feedback.remedialAction}</p>
      )}
      {feedback.missingPermissions && feedback.missingPermissions.length > 0 && (
        <p className="mt-1 font-mono text-[11px] opacity-85">
          Missing permissions: {feedback.missingPermissions.join(", ")}
        </p>
      )}
      {(feedback.reconnectUrl || feedback.canSaveManualFallback) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {feedback.reconnectUrl && (
            <Link
              to="/settings"
              search={parseSettingsReconnectSearch(feedback.reconnectUrl)}
              className="btn btn-ghost btn-sm !h-7 !min-h-0 !bg-white !px-2.5 !text-[11px]"
            >
              Reconnect in Settings
            </Link>
          )}
          {feedback.canSaveManualFallback && (
            <button
              type="button"
              disabled={submitting}
              onClick={onManualConfirm}
              className="btn btn-ghost btn-sm !h-7 !min-h-0 !bg-white !px-2.5 !text-[11px]"
            >
              {manualLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CommentThreadDrawer({
  lead,
  initialTab,
  businessName,
  storefrontSlug,
  catalogProducts,
  busy,
  isHidden,
  onSelectLead,
  onConvertCustomer,
  onModerate,
  onUpdateStatus,
  onClose,
  onReplied,
}: {
  lead: SocialLeadRecord;
  initialTab: "dm" | "public";
  businessName: string;
  storefrontSlug: string;
  catalogProducts: SocialLeadCatalogOption[];
  busy: boolean;
  isHidden: boolean;
  onSelectLead: (nextLead: SocialLeadRecord) => void;
  onConvertCustomer: () => void;
  onModerate: () => void;
  onUpdateStatus: (status: SocialLeadRecord["status"], msg: string) => void;
  onClose: () => void;
  onReplied: (message: string) => Promise<void>;
}) {
  const [composerTab, setComposerTab] = useState<"dm" | "public">(initialTab);
  const [selectedProductId, setSelectedProductId] = useState(lead.productId ?? "");
  const [dmMessage, setDmMessage] = useState(() => {
    const prod = catalogProducts.find((p) => p.id === (lead.productId ?? "")) ?? null;
    return lead.dmReplyText?.trim()
      ? lead.dmReplyText
      : buildSocialLeadDmDraft({
          lead,
          businessName,
          product: prod,
          storefrontSlug,
        });
  });
  const [publicMessage, setPublicMessage] = useState(
    () => lead.publicReplyText || buildSocialLeadPublicReplyDraft(lead),
  );
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<ReplyFeedbackState | null>(null);
  const [sentBanner, setSentBanner] = useState("");
  const [sentConversationId, setSentConversationId] = useState<string | null>(null);
  const leadRef = useRef(lead);
  leadRef.current = lead;

  useEffect(() => {
    setComposerTab(initialTab);
  }, [initialTab, lead.id]);

  useEffect(() => {
    const current = leadRef.current;
    const prodId = current.productId ?? "";
    const prod = catalogProducts.find((p) => p.id === prodId) ?? null;
    setSelectedProductId(prodId);
    setDmMessage(
      current.dmReplyText?.trim()
        ? current.dmReplyText
        : buildSocialLeadDmDraft({
            lead: current,
            businessName,
            product: prod,
            storefrontSlug,
          }),
    );
    setPublicMessage(current.publicReplyText || buildSocialLeadPublicReplyDraft(current));
    setFeedback(null);
    setSentBanner("");
    setSentConversationId(null);
  }, [lead.id, businessName, storefrontSlug, catalogProducts]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const {
    data: threadData,
    isLoading: loadingThread,
    isFetching: fetchingThread,
    refetch: refetchThread,
  } = useQuery({
    queryKey: ["socialLeadThread", lead.id],
    queryFn: () => fetchSocialLeadThread(lead.id),
  });

  const meta = INTENT_CATEGORY_META[lead.intentCategory];
  const replyHistory = threadData?.replyHistory ?? lead.replyHistory ?? [];
  const liveReplies = threadData?.liveReplies ?? [];
  const relatedPostLeads = threadData?.relatedPostLeads ?? [];
  const commenterHistory = threadData?.commenterHistory ?? [];
  const postTrend = threadData?.postTrend;
  const readiness = threadData?.deliveryReadiness;

  const presets = [
    "Sent you a DM with the full details! ❤️",
    "Yes it's available! Check your DM for price & order link.",
    "We deliver! Sent you a quick DM now.",
  ];

  function handleProductChange(nextId: string) {
    setSelectedProductId(nextId);
    const nextProd = catalogProducts.find((p) => p.id === nextId) ?? null;
    setDmMessage(
      buildSocialLeadDmDraft({
        lead,
        businessName,
        product: nextProd,
        storefrontSlug,
      }),
    );
  }

  function handleResetDmDraft() {
    const activeProd = catalogProducts.find((p) => p.id === selectedProductId) ?? null;
    setDmMessage(
      buildSocialLeadDmDraft({
        lead,
        businessName,
        product: activeProd,
        storefrontSlug,
      }),
    );
  }

  async function handleCopyDm() {
    try {
      await navigator.clipboard.writeText(dmMessage);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setFeedback({ kind: "error", message: "Could not copy to clipboard." });
    }
  }

  async function submitDm(manualConfirm: boolean) {
    if (!dmMessage.trim()) {
      setFeedback({ kind: "error", message: "Write a message before sending." });
      return;
    }
    if (manualConfirm) {
      try {
        await navigator.clipboard.writeText(dmMessage.trim());
        setCopied(true);
      } catch {
        // Clipboard permission optional
      }
    }
    setSubmitting(true);
    setFeedback(null);
    setSentBanner("");
    setSentConversationId(null);
    const res = await sendSocialLeadDm({
      leadId: lead.id,
      message: dmMessage.trim(),
      productId: selectedProductId || null,
      ...(manualConfirm ? { manualConfirm: true } : {}),
    });
    setSubmitting(false);

    if (res.error) {
      setFeedback({
        kind: "error",
        message: res.error,
        ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
        ...(res.reconnectUrl ? { reconnectUrl: res.reconnectUrl } : {}),
        ...(res.missingPermissions ? { missingPermissions: res.missingPermissions } : {}),
        ...(res.canSaveManualFallback ? { canSaveManualFallback: res.canSaveManualFallback } : {}),
      });
      return;
    }

    if (res.delivered) {
      const msg = `Private DM delivered to ${lead.commenterHandle}.`;
      setSentBanner(msg);
      setSentConversationId(res.conversationId ?? null);
      await onReplied(msg);
      return;
    }

    if (manualConfirm) {
      const msg = `DM copied and logged manually for ${lead.commenterHandle}.`;
      setSentBanner(msg);
      setSentConversationId(res.conversationId ?? null);
      await onReplied(msg);
      return;
    }

    setFeedback({
      kind: "warning",
      message:
        res.reason ||
        `${lead.platform} automatic DM delivery is not active. Copy this DM and paste it in ${lead.platform}, or mark it sent manually.`,
      canSaveManualFallback: res.canSaveManualFallback ?? true,
    });
  }

  async function submitPublicReply(manualConfirm: boolean) {
    if (!publicMessage.trim()) {
      setFeedback({ kind: "error", message: "Write a reply before posting." });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    setSentBanner("");
    const res = await sendSocialLeadPublicReply({
      leadId: lead.id,
      message: publicMessage.trim(),
      ...(manualConfirm ? { manualConfirm: true } : {}),
    });
    setSubmitting(false);

    if (res.error) {
      setFeedback({
        kind: "error",
        message: res.error,
        ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
        ...(res.reconnectUrl ? { reconnectUrl: res.reconnectUrl } : {}),
        ...(res.missingPermissions ? { missingPermissions: res.missingPermissions } : {}),
        ...(res.canSaveManualFallback ? { canSaveManualFallback: res.canSaveManualFallback } : {}),
      });
      return;
    }

    if (res.delivered) {
      const msg = `Public reply posted under ${lead.commenterHandle}'s comment.`;
      setSentBanner(msg);
      await onReplied(msg);
      return;
    }

    if (manualConfirm) {
      const msg = `Public reply logged manually for ${lead.commenterHandle}.`;
      setSentBanner(msg);
      await onReplied(msg);
      return;
    }

    setFeedback({
      kind: "warning",
      message:
        res.reason ||
        `${lead.platform} automatic comment reply is not active. Post this reply on ${lead.platform} or mark it posted manually.`,
      canSaveManualFallback: res.canSaveManualFallback ?? true,
    });
  }

  function handleComposerSubmit(e: FormEvent) {
    e.preventDefault();
    if (composerTab === "dm") {
      void submitDm(false);
    } else {
      void submitPublicReply(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="comment-thread-drawer-title"
        className="flex h-dvh w-full max-w-xl flex-col bg-white shadow-2xl lg:h-full lg:border-l lg:border-[#E5E2F5]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="border-b border-[#E5E2F5] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to post comments"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#16132B] hover:bg-[#F7F6FC] lg:hidden"
              >
                <ArrowLeft size={20} aria-hidden="true" />
              </button>
              <LeadAvatar avatarUrl={lead.commenterAvatar} handle={lead.commenterHandle} />
              <div className="min-w-0">
                <h2
                  id="comment-thread-drawer-title"
                  className="truncate text-base font-bold text-[#16132B]"
                >
                  {lead.commenterHandle}
                </h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                  <PlatformBadge platform={lead.platform} />
                  <span aria-hidden="true" className="text-[#C6C0DE]">
                    ·
                  </span>
                  <span className="text-[#524E6E] tabular-nums">
                    {formatRelativeLeadAge(lead.createdAt)}
                  </span>
                  <span aria-hidden="true" className="text-[#C6C0DE]">
                    ·
                  </span>
                  <span className={`font-semibold ${meta.accentText}`}>{meta.label}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void refetchThread()}
                aria-label="Refresh comment thread"
                disabled={fetchingThread}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B] lg:h-8 lg:w-8 lg:rounded-lg"
              >
                <RefreshCw size={14} className={fetchingThread ? "animate-spin" : ""} />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close comment thread drawer"
                className="hidden h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B] lg:inline-flex"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {lead.customerId ? (
              <Link
                to="/customers"
                search={{ q: lead.commenterHandle.replace(/^@/, "") }}
                className="btn btn-ghost btn-sm !min-h-[32px] gap-1.5 text-xs !text-[#065F46] whitespace-nowrap shrink-0"
              >
                <UserCheck size={13} aria-hidden="true" />
                <span>Customer</span>
              </Link>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={onConvertCustomer}
                className="btn btn-ghost btn-sm !min-h-[32px] gap-1.5 text-xs whitespace-nowrap shrink-0"
              >
                <UserPlus size={13} aria-hidden="true" />
                <span>Add to Customers</span>
              </button>
            )}

            {(lead.platform === "facebook" || lead.platform === "instagram") && (
              <button
                type="button"
                disabled={busy}
                onClick={onModerate}
                className="btn btn-ghost btn-sm !min-h-[32px] gap-1.5 text-xs whitespace-nowrap shrink-0"
              >
                {isHidden ? <Eye size={13} /> : <EyeOff size={13} />}
                <span>{isHidden ? "Unhide" : "Hide"}</span>
              </button>
            )}

            {lead.status === "pending" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUpdateStatus("dismissed", "Lead dismissed.")}
                className="ml-auto btn btn-ghost btn-sm !min-h-[32px] gap-1 text-xs whitespace-nowrap shrink-0"
              >
                <Check size={13} aria-hidden="true" />
                <span>Dismiss</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUpdateStatus("pending", "Moved back to Action Queue.")}
                className="ml-auto btn btn-ghost btn-sm !min-h-[32px] text-xs whitespace-nowrap shrink-0"
              >
                <span>Reopen</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Body: Comment Trend + Live Comment Thread */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* 1. Comment Trend & Readiness */}
          <section
            aria-label="Comment trend summary"
            className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                <TrendingUp size={13} aria-hidden="true" className="text-[#6039F5]" />
                Comment Trend
              </h3>
              <span className="inline-flex items-center gap-1 text-[11px] text-[#524E6E] tabular-nums">
                <Clock size={12} aria-hidden="true" />
                Avg response:{" "}
                <strong className="font-semibold text-[#16132B]">
                  {postTrend ? formatAverageResponseTime(postTrend.avgResponseMinutes) : "—"}
                </strong>
              </span>
            </div>

            {loadingThread && !threadData ? (
              <p className="text-xs text-[#524E6E]">Loading comment trend &amp; live thread…</p>
            ) : (
              <>
                {postTrend && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#524E6E] tabular-nums">
                      <span>
                        <strong className="font-bold text-[#16132B]">{postTrend.totalLeads}</strong>{" "}
                        post comments
                      </span>
                      <span aria-hidden="true" className="text-[#C6C0DE]">
                        ·
                      </span>
                      <span>
                        <strong className="font-bold text-[#16132B]">
                          {postTrend.pendingCount}
                        </strong>{" "}
                        pending
                      </span>
                      <span aria-hidden="true" className="text-[#C6C0DE]">
                        ·
                      </span>
                      <span>
                        <strong className="font-bold text-[#16132B]">
                          {postTrend.repliedCount}
                        </strong>{" "}
                        replied
                      </span>
                      {commenterHistory.length > 1 && (
                        <>
                          <span aria-hidden="true" className="text-[#C6C0DE]">
                            ·
                          </span>
                          <span className="font-semibold text-[#4C26DC]">
                            Repeat buyer ({commenterHistory.length} comments)
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#524E6E] tabular-nums">
                      {(
                        Object.entries(postTrend.categoryBreakdown) as Array<
                          [SocialLeadIntentCategory, number]
                        >
                      )
                        .filter(([, count]) => count > 0)
                        .sort((a, b) => b[1] - a[1])
                        .map(([cat, count]) => (
                          <span key={cat}>
                            {INTENT_CATEGORY_META[cat].label}:{" "}
                            <strong className="font-semibold text-[#16132B]">{count}</strong>
                          </span>
                        ))}
                    </div>
                  </div>
                )}

                {readiness && (
                  <p
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed ${
                      readiness.channelConnected &&
                      (readiness.canAutoPrivateDm || readiness.canAutoPublicReply)
                        ? "border-[#E5E2F5] bg-white text-[#524E6E]"
                        : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
                    }`}
                  >
                    {readiness.summary}
                  </p>
                )}
              </>
            )}
          </section>

          {/* 2. Comment Thread & Reply History */}
          <section aria-label="Comment thread timeline" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                Comment Thread &amp; Replies
              </h3>
              <span className="text-[11px] text-[#524E6E] tabular-nums">
                {liveReplies.length + replyHistory.length} logged / live
              </span>
            </div>

            {/* Post reference */}
            <div className="flex items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2.5">
              <PostMediaThumb mediaUrl={lead.postMediaUrl} caption={lead.postCaption} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold text-[#16132B]">
                  {lead.postCaption || "Social post"}
                </p>
                {lead.productName && (
                  <p className="truncate text-[11px] text-[#4C26DC]">
                    Linked product: {lead.productName}
                    {typeof lead.productPrice === "number" ? ` (${naira(lead.productPrice)})` : ""}
                  </p>
                )}
              </div>
            </div>

            {/* Buyer's original comment */}
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-[#16132B]">{lead.commenterHandle}</span>
                <span className="text-[11px] text-[#524E6E] tabular-nums">
                  {formatRelativeLeadAge(lead.createdAt)}
                </span>
              </div>
              <div className="mt-1.5">
                <HighlightedComment
                  commentText={lead.commentText}
                  matchedKeywords={lead.matchedKeywords}
                />
              </div>
            </div>

            {/* Live Replies from Social Platform */}
            {liveReplies.length > 0 && (
              <div className="space-y-2 border-l border-[#E5E2F5] pl-3.5">
                {liveReplies.map((reply) => (
                  <div
                    key={reply.id}
                    className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                      reply.isOwnAccount
                        ? "border-[#D9D3F5] bg-[#FAF9FE]"
                        : "border-[#E5E2F5] bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#16132B]">
                        {reply.isOwnAccount ? `${reply.authorHandle} (You)` : reply.authorHandle} ·
                        Live on {lead.platform}
                      </span>
                      {reply.createdAt && (
                        <span className="text-[11px] text-[#524E6E] tabular-nums">
                          {formatRelativeLeadAge(reply.createdAt)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 leading-relaxed text-[#28234A]">{reply.text}</p>
                  </div>
                ))}
              </div>
            )}

            {/* Selliboo Reply History (Private DMs + Public Replies) */}
            {replyHistory.length > 0 && (
              <div className="space-y-2 border-l border-[#E5E2F5] pl-3.5">
                {replyHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#16132B]">
                        {entry.kind === "dm" ? "Private DM" : "Public Reply"} ·{" "}
                        <span className={entry.delivered ? "text-[#16A34A]" : "text-[#B45309]"}>
                          {entry.delivered ? "Delivered live" : "Logged manually"}
                        </span>
                      </span>
                      <span className="text-[11px] text-[#524E6E] tabular-nums">
                        {formatRelativeLeadAge(entry.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap leading-relaxed text-[#28234A]">
                      {entry.text}
                    </p>
                    {entry.remoteMessageId && (
                      <p className="mt-1 font-mono text-[10px] text-[#7B7699]">
                        ID: {entry.remoteMessageId}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {threadData?.remoteThreadNote && (
              <p className="text-[11px] text-[#524E6E]">{threadData.remoteThreadNote}</p>
            )}

            {/* Other buyer comments on this same post */}
            {relatedPostLeads.length > 0 && (
              <div className="pt-2">
                <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#524E6E]">
                  Other sales comments on this post ({relatedPostLeads.length})
                </p>
                <div className="divide-y divide-[#F1EFF9] rounded-xl border border-[#E5E2F5] bg-white">
                  {relatedPostLeads.slice(0, 6).map((sibling) => (
                    <button
                      key={sibling.id}
                      type="button"
                      onClick={() => onSelectLead(sibling)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-[#FAF9FE]"
                    >
                      <span className="min-w-0 truncate text-[#524E6E]">
                        <strong className="font-semibold text-[#16132B]">
                          {sibling.commenterHandle}
                        </strong>{" "}
                        · &ldquo;{sibling.commentText}&rdquo;
                      </span>
                      <span className="shrink-0 text-[11px] font-semibold text-[#6039F5]">
                        {INTENT_CATEGORY_META[sibling.intentCategory].shortLabel}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Docked Tabbed Reply Composer */}
        <form
          onSubmit={handleComposerSubmit}
          className="border-t border-[#E5E2F5] bg-white px-5 py-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div
              className="inline-flex rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-0.5"
              role="tablist"
              aria-label="Reply type"
            >
              <button
                type="button"
                role="tab"
                aria-selected={composerTab === "dm"}
                onClick={() => {
                  setComposerTab("dm");
                  setFeedback(null);
                  setSentBanner("");
                }}
                className={`min-h-[32px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  composerTab === "dm"
                    ? "bg-[#16132B] text-white"
                    : "text-[#524E6E] hover:text-[#16132B]"
                }`}
              >
                Send Private DM
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={composerTab === "public"}
                onClick={() => {
                  setComposerTab("public");
                  setFeedback(null);
                  setSentBanner("");
                }}
                className={`min-h-[32px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  composerTab === "public"
                    ? "bg-[#16132B] text-white"
                    : "text-[#524E6E] hover:text-[#16132B]"
                }`}
              >
                Public Reply
              </button>
            </div>

            {composerTab === "dm" && (
              <button
                type="button"
                onClick={handleResetDmDraft}
                className="text-[11px] font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
              >
                Reset draft
              </button>
            )}
          </div>

          {composerTab === "dm" ? (
            <>
              <div className="flex items-center gap-2">
                <label htmlFor="drawer-dm-product" className="sr-only">
                  Featured Product &amp; Price Link
                </label>
                <Tag size={13} aria-hidden="true" className="shrink-0 text-[#7B7699]" />
                <select
                  id="drawer-dm-product"
                  value={selectedProductId}
                  onChange={(e) => handleProductChange(e.target.value)}
                  className="field !min-h-[36px] !text-xs"
                >
                  <option value="">General shop link (no specific product)</option>
                  {catalogProducts.map((prod) => (
                    <option key={prod.id} value={prod.id}>
                      {prod.name} — {naira(prod.price)}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                aria-label="Private DM message"
                rows={3}
                value={dmMessage}
                onChange={(e) => setDmMessage(e.target.value)}
                className="field text-sm"
              />
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPublicMessage(preset)}
                    className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-1 text-left text-[11px] font-medium text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <textarea
                aria-label="Public comment reply"
                rows={2}
                value={publicMessage}
                onChange={(e) => setPublicMessage(e.target.value)}
                className="field text-sm"
              />
            </>
          )}

          {sentBanner && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2 text-xs font-semibold text-[#065F46]"
            >
              <CheckCircle2 size={14} aria-hidden="true" className="shrink-0" />
              <span>{sentBanner}</span>
              {sentConversationId && (
                <Link
                  to="/inbox"
                  search={{ chat: sentConversationId }}
                  className="ml-auto shrink-0 underline underline-offset-2 hover:text-[#047857]"
                >
                  Open in Inbox
                </Link>
              )}
            </div>
          )}

          {feedback && (
            <ReplyDeliveryFeedback
              feedback={feedback}
              manualLabel={
                composerTab === "dm" ? "Copy & Mark Sent Manually" : "Mark Posted Manually"
              }
              submitting={submitting}
              onManualConfirm={() => {
                if (composerTab === "dm") void submitDm(true);
                else void submitPublicReply(true);
              }}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {composerTab === "dm" ? (
              <button
                type="button"
                onClick={() => void handleCopyDm()}
                className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? "Copied" : "Copy DM"}</span>
              </button>
            ) : (
              <span className="text-[11px] text-[#524E6E]">
                Posts directly under {lead.commenterHandle}&apos;s comment
              </span>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
            >
              {composerTab === "dm" ? (
                <>
                  <Send size={14} aria-hidden="true" />
                  <span>
                    {submitting
                      ? "Sending..."
                      : lead.dmReplyText
                        ? "Send Follow-up DM"
                        : "Send Private DM"}
                  </span>
                </>
              ) : (
                <>
                  <MessageCircle size={14} aria-hidden="true" />
                  <span>{submitting ? "Posting..." : "Post Public Reply"}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </aside>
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

function LeadFormMappingModal({
  form,
  onClose,
  onSaved,
}: {
  form: MetaLeadFormRecord;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const findKey = (
    target: MetaLeadFormRecord["fieldMappings"][number]["crmField"],
    fallback: string,
  ) => form.fieldMappings.find((m) => m.crmField === target)?.formKey || fallback;
  const [fullNameKey, setFullNameKey] = useState(findKey("name", "full_name"));
  const [phoneKey, setPhoneKey] = useState(findKey("phone", "phone_number"));
  const [emailKey, setEmailKey] = useState(findKey("email", "email"));
  const [cityKey, setCityKey] = useState(findKey("city", "city"));
  const [retentionConfirmed, setRetentionConfirmed] = useState(form.retentionNoticeConfirmed);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    try {
      const res = await saveLeadFormMappingClient({
        formId: form.formId,
        fieldMappings: [
          { formKey: fullNameKey.trim() || "full_name", crmField: "name" },
          { formKey: phoneKey.trim() || "phone_number", crmField: "phone" },
          { formKey: emailKey.trim() || "email", crmField: "email" },
          { formKey: cityKey.trim() || "city", crmField: "city" },
        ],
        retentionNoticeConfirmed: retentionConfirmed,
      });
      if (!res.ok) {
        setErr(res.error || "Could not save form mapping.");
        return;
      }
      await onSaved(`Updated field mappings for ${form.formName}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[#16132B]">
              Instant Form Mapping &amp; Privacy
            </h2>
            <p className="text-xs text-[#524E6E]">{form.formName}</p>
          </div>
          <button type="button" onClick={onClose} className="text-[#524E6E] hover:text-[#16132B]">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="mt-4 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[#16132B]">Full Name Field</label>
              <input
                type="text"
                value={fullNameKey}
                onChange={(e) => setFullNameKey(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">Phone Field</label>
              <input
                type="text"
                value={phoneKey}
                onChange={(e) => setPhoneKey(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">Email Field</label>
              <input
                type="text"
                value={emailKey}
                onChange={(e) => setEmailKey(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">City Field</label>
              <input
                type="text"
                value={cityKey}
                onChange={(e) => setCityKey(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
          </div>

          <label className="flex items-start gap-2 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3">
            <input
              type="checkbox"
              checked={retentionConfirmed}
              onChange={(e) => setRetentionConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-[11px] leading-relaxed text-[#28234A]">
              I confirm this business has a valid privacy notice on the Instant Form and authorizes
              AES-256-GCM storage for fulfillment follow-up.
            </span>
          </label>

          {err && <p className="font-semibold text-[#DC2626]">{err}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn btn-primary btn-sm">
              {saving ? "Saving…" : "Save Mapping"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SandboxPaidLeadModal({
  forms,
  onClose,
  onSaved,
}: {
  forms: MetaLeadFormRecord[];
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const [formId, setFormId] = useState(forms[0]?.formId || "sandbox_form_01");
  const [formName, setFormName] = useState(forms[0]?.formName || "Weekend Lagos Buyer Form");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [city, setCity] = useState("Lagos");
  const [campaignName, setCampaignName] = useState("Lagos Silk Collection Ad");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fullName.trim()) {
      setErr("Full name is required.");
      return;
    }
    setSaving(true);
    setErr("");
    try {
      const res = await ingestManualPaidLeadClient({
        formId: formId.trim() || "sandbox_form_01",
        formName: formName.trim() || "Sandbox Instant Form",
        fullName: fullName.trim(),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(city.trim() ? { city: city.trim() } : {}),
        ...(campaignName.trim() ? { campaignName: campaignName.trim() } : {}),
      });
      if (!res.ok) {
        setErr(res.error || "Could not ingest paid lead.");
        return;
      }
      await onSaved(`Captured encrypted paid lead for ${fullName.trim()}.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[#16132B]">Add Sandbox Paid Lead</h2>
            <p className="text-xs text-[#524E6E]">
              Simulate a Meta Lead Ads submission with AES-256-GCM encryption at rest.
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-[#524E6E] hover:text-[#16132B]">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[#16132B]">Form ID</label>
              <input
                type="text"
                value={formId}
                onChange={(e) => setFormId(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">Form Name</label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block font-semibold text-[#16132B]">Lead Full Name</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Amaka Nwosu"
              className="field mt-1 min-h-[36px] text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[#16132B]">Phone</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+2348012345678"
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="customer@domain.com"
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[#16132B]">City</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
            <div>
              <label className="block font-semibold text-[#16132B]">Campaign Name</label>
              <input
                type="text"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                className="field mt-1 min-h-[36px] text-xs"
              />
            </div>
          </div>

          {err && <p className="font-semibold text-[#DC2626]">{err}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn btn-primary btn-sm">
              {saving ? "Encrypting & Saving…" : "Save Encrypted Lead"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
