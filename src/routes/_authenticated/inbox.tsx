import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Square,
  UserCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { InboxCrmPanel, type CrmOrderRow } from "@/components/inbox-crm-panel";
import { AuthenticatedImage, VoiceNotePlayer } from "@/components/inbox-media";
import { CustomerAvatar, OptionMenu, ResponsiveSheet } from "@/components/inbox-ui";
import { useLiveSync } from "@/components/live-sync-provider";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import { supabase } from "@/integrations/supabase/client";
import { buildCatalogQuoteText, computePriceRange } from "@/lib/catalog";
import { formatIdentityDisambiguationTag } from "@/lib/customer-identity";
import {
  bumpConversationUpdatedAt,
  getVisiblePollInterval,
  isNearScrollBottom,
  patchInboxThreadMeta,
  postLiveSyncBroadcast,
  removeMessageById,
  upsertMessageRow,
  type LiveConversationRow,
  type LiveMessageRow,
} from "@/lib/live-sync";
import {
  buildGroupedInboxTimeline,
  computeResponseStats,
  createOrderWithRetry,
  fetchAllRowsPaged,
  fetchNextOrderNumberAtomic,
  fileToBase64,
  formatBubbleTime,
  formatDurationMinutes,
  formatRelativeTime,
  formatSecondsClock,
  matchOrdersForThread,
  ORDER_STATUS_LABEL,
  resolveThreadCustomerClient,
  THREAD_STATUS_LABEL,
} from "@/lib/inbox-helpers";
import {
  fetchConversationPolicy,
  fetchUtilityTemplatesWorkspace,
  sendHumanAgentReplyClient,
  sendUtilityTemplateClient,
} from "@/lib/meta-sync";
import {
  evaluateMessengerUtilityTemplateEligibility,
  extractMessengerTemplatePlaceholders,
} from "@/lib/messenger-utility";
import {
  addInboxWhisperNote,
  checkWhatsAppWindowStatus,
  deleteInboxWhisperNote,
  fetchCatalogWorkspace,
  fetchInboxWorkspaceStrict,
  fetchWhatsAppDispatches,
  linkInboxCustomer,
  reconcilePendingStorefrontItems,
  requestSuggestedReply,
  resolveSuggestedReply,
  retryInboxMessage,
  saveThreadMeta,
  sendInboxMessage,
  syncSocialInboxReplies,
  uploadInboxMedia,
} from "@/lib/storefront-sync";
import {
  normalizeNigerianWhatsApp,
  parseInboxMessageBody,
  type InboxDeliveryStatus,
  type InboxMessageDelivery,
  type InboxQuickReply,
  type InboxStaffMember,
  type ThreadStatusLabel,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/inbox")({
  validateSearch: (search: Record<string, unknown>): { chat?: string } => {
    const raw = search["chat"];
    return typeof raw === "string" && raw.trim() ? { chat: raw.trim() } : {};
  },
  head: () => ({
    meta: [
      { title: "Inbox · selliboo" },
      {
        name: "description",
        content:
          "Real-time omnichannel inbox for WhatsApp, Instagram, Facebook, and TikTok alongside orders and Paystack links.",
      },
      { property: "og:title", content: "Inbox · selliboo" },
      {
        property: "og:description",
        content:
          "Real-time omnichannel inbox for WhatsApp, Instagram, Facebook, and TikTok alongside orders and Paystack links.",
      },
    ],
  }),
  component: InboxPage,
});

type FilterTab = "all" | "needs" | "WhatsApp" | "Instagram" | "Facebook" | "TikTok";
type ComposerMode = "you" | "whisper" | "customer";

function DeliveryStatusIcon({
  delivery,
}: {
  delivery?: Pick<InboxMessageDelivery, "status"> | undefined;
}) {
  if (!delivery) {
    return <Check size={12} className="text-white/75" aria-hidden="true" />;
  }
  const st: InboxDeliveryStatus = delivery.status;
  if (st === "queued") {
    return <Clock size={12} className="text-white/75" aria-label="Queued" />;
  }
  if (st === "failed") {
    return <AlertTriangle size={12} className="text-[#FCA5A5]" aria-label="Delivery failed" />;
  }
  if (st === "sent") {
    return <Check size={12} className="text-white/85" aria-label="Sent" />;
  }
  if (st === "delivered") {
    return <CheckCheck size={12} className="text-white/95" aria-label="Delivered" />;
  }
  return (
    <span className="inline-flex items-center gap-0.5" aria-label="Read by customer">
      <CheckCheck size={12} className="text-[#93C5FD]" aria-hidden="true" />
      <span className="text-[9px] font-semibold text-[#DBEAFE]">Read</span>
    </span>
  );
}

function InboxPage() {
  const { chat: routeChatId } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [desktopSelectedId, setDesktopSelectedId] = useState<string>("");
  const [crmPanelOpen, setCrmPanelOpen] = useState(true);
  const [mobileCrmOpen, setMobileCrmOpen] = useState(false);

  // Pagination & shared live sync status
  const [convoLimit, setConvoLimit] = useState(50);
  const [threadMsgLimit, setThreadMsgLimit] = useState(60);
  const { realtimeHealthy, setActiveChatId } = useLiveSync();
  const [pendingNewMsgCount, setPendingNewMsgCount] = useState(0);

  // Composer & actions
  const [draft, setDraft] = useState("");
  const [composerMode, setComposerMode] = useState<ComposerMode>("you");
  const [toast, setToast] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [socialSyncError, setSocialSyncError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [retryingMsgId, setRetryingMsgId] = useState<string | null>(null);
  const [suggestingAi, setSuggestingAi] = useState(false);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);
  const [sendingPayLinkOrderId, setSendingPayLinkOrderId] = useState<string | null>(null);
  const [replyPermissionError, setReplyPermissionError] = useState<{
    channel: "whatsapp" | "instagram" | "facebook" | "tiktok";
    error: string;
    reconnectUrl?: string | undefined;
  } | null>(null);

  // Composer "+" attachment tray + focused sheets
  const [toolsTrayOpen, setToolsTrayOpen] = useState(false);
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState("");
  const [quoteSheetOpen, setQuoteSheetOpen] = useState(false);
  const [staffFilterSheetOpen, setStaffFilterSheetOpen] = useState(false);

  // Catalog Quote builder state
  const [quoteProdId, setQuoteProdId] = useState("");
  const [quoteVariantId, setQuoteVariantId] = useState("");
  const [quoteQty, setQuoteQty] = useState("1");
  const [quoteDeliveryMethod, setQuoteDeliveryMethod] = useState<"delivery" | "pickup">("delivery");
  const [quoteZoneId, setQuoteZoneId] = useState("");

  // Media recording & upload state
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [recordingAudio, setRecordingAudio] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const draftTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef(true);
  const forceScrollBottomRef = useRef(false);
  const prevConvoIdRef = useRef<string | null>(null);
  const prevTimelineCountRef = useRef(0);

  // Meta M02 & M05 sheets
  const [humanAgentSheetOpen, setHumanAgentSheetOpen] = useState(false);
  const [humanAgentReason, setHumanAgentReason] = useState("Order dispatch & delivery support");
  const [humanAgentMessage, setHumanAgentMessage] = useState("");
  const [humanAgentSending, setHumanAgentSending] = useState(false);

  const [utilitySheetOpen, setUtilitySheetOpen] = useState(false);
  const [utilityTemplateId, setUtilityTemplateId] = useState("");
  const [utilityOrderNum, setUtilityOrderNum] = useState("");
  const [utilityVarNote, setUtilityVarNote] = useState("");
  const [utilitySending, setUtilitySending] = useState(false);
  const [waTemplateModalOpen, setWaTemplateModalOpen] = useState(false);

  const say = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3200);
  }, []);

  // Paginated Conversations Query
  const {
    data: convs = [],
    isLoading: convsLoading,
    error: convsError,
  } = useQuery({
    queryKey: ["conversations", convoLimit],
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 25000, 6000),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select("*")
        .order("updated_at", { ascending: false })
        .limit(convoLimit);
      if (error) throw error;
      return data;
    },
  });

  const visibleConvoIds = useMemo(() => convs.map((c) => c.id), [convs]);
  const visibleConvoIdsKey = useMemo(() => visibleConvoIds.join(","), [visibleConvoIds]);

  // Preview messages scoped to visible conversations (paged to avoid global 300-row starvation)
  const { data: previewMessages = [], error: previewMsgsError } = useQuery({
    queryKey: ["allInboxMessages", convoLimit, visibleConvoIdsKey],
    enabled: visibleConvoIds.length > 0,
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 25000, 6000),
    queryFn: async () => {
      const data = await fetchAllRowsPaged(
        () =>
          supabase
            .from("messages")
            .select("id,conversation_id,sender,body,created_at")
            .in("conversation_id", visibleConvoIds)
            .order("created_at", { ascending: false }),
        { pageSize: 1000, maxRows: 3000 },
      );
      return [...data].reverse();
    },
  });

  const { data: allOrders = [] } = useQuery({
    queryKey: ["orders"],
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 30000, 15000),
    queryFn: async () =>
      fetchAllRowsPaged(
        () => supabase.from("orders").select("*").order("created_at", { ascending: false }),
        { pageSize: 1000, maxRows: 5000 },
      ),
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () =>
      fetchAllRowsPaged(() =>
        supabase.from("customers").select("id,name,phone,notes").order("name", { ascending: true }),
      ),
  });

  const { data: legacyProducts = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () =>
      fetchAllRowsPaged(() =>
        supabase.from("products").select("id,name,price").order("created_at"),
      ),
  });

  const { data: workspaceData, error: workspaceError } = useQuery({
    queryKey: ["inboxWorkspace"],
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 25000, 8000),
    queryFn: fetchInboxWorkspaceStrict,
    retry: 1,
  });

  const inboxLoadError = convsError
    ? convsError instanceof Error
      ? convsError.message
      : "Could not load conversations."
    : previewMsgsError
      ? previewMsgsError instanceof Error
        ? previewMsgsError.message
        : "Could not load message previews."
      : workspaceError
        ? workspaceError instanceof Error
          ? workspaceError.message
          : "Could not load channel status & delivery metadata."
        : null;

  const { data: catalogData } = useQuery({
    queryKey: ["catalogWorkspace"],
    queryFn: fetchCatalogWorkspace,
  });

  const workspace = workspaceData?.workspace;
  const catalogProducts = useMemo(
    () => (catalogData?.products ?? []).filter((p) => p.available),
    [catalogData?.products],
  );
  const catalogDeliveryAreas = useMemo(
    () => catalogData?.deliveryAreas ?? [],
    [catalogData?.deliveryAreas],
  );

  const previewMsgsByConvo = useMemo(() => {
    const map = new Map<string, typeof previewMessages>();
    for (const m of previewMessages) {
      const list = map.get(m.conversation_id) ?? [];
      list.push(m);
      map.set(m.conversation_id, list);
    }
    return map;
  }, [previewMessages]);

  const orderIndex = useMemo(() => {
    const byCustomerId = new Map<string, CrmOrderRow[]>();
    const unlinkedByLowerName = new Map<string, CrmOrderRow[]>();
    for (const o of allOrders as CrmOrderRow[]) {
      const custId = o.customer_id?.trim();
      if (custId) {
        const list = byCustomerId.get(custId) ?? [];
        list.push(o);
        byCustomerId.set(custId, list);
      } else {
        const key = o.customer_name.trim().toLowerCase();
        const list = unlinkedByLowerName.get(key) ?? [];
        list.push(o);
        unlinkedByLowerName.set(key, list);
      }
    }
    return { byCustomerId, unlinkedByLowerName };
  }, [allOrders]);

  const staffList: InboxStaffMember[] = useMemo(() => workspace?.staff ?? [], [workspace?.staff]);
  const quickReplies: InboxQuickReply[] = useMemo(
    () => workspace?.quickReplies ?? [],
    [workspace?.quickReplies],
  );

  const staffWorkload = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of convs) {
      const staffId = workspace?.threadMeta[c.id]?.assignedToId;
      if (staffId) counts.set(staffId, (counts.get(staffId) ?? 0) + 1);
    }
    return counts;
  }, [convs, workspace?.threadMeta]);

  const enrichedThreads = useMemo(() => {
    const priority: Record<ThreadStatusLabel, number> = {
      needs_action: 0,
      waiting_customer: 1,
      handled: 2,
    };

    const nameCounts = new Map<string, number>();
    for (const c of convs) {
      const k = `${c.channel.toLowerCase()}:${c.customer_name.trim().toLowerCase()}`;
      nameCounts.set(k, (nameCounts.get(k) ?? 0) + 1);
    }

    return convs
      .map((c) => {
        const meta = workspace?.threadMeta[c.id];
        const status: ThreadStatusLabel =
          meta?.statusLabel ?? (c.mode === "you" ? "needs_action" : "handled");
        const previewMsgs = previewMsgsByConvo.get(c.id) ?? [];
        const lastMsg = previewMsgs[previewMsgs.length - 1];
        const lastDelivery = lastMsg ? meta?.messageDeliveries?.[lastMsg.id] : undefined;
        const custResolution = resolveThreadCustomerClient({
          customerName: c.customer_name,
          boundCustomerId: meta?.customerId,
          customers,
        });
        const cust = custResolution.customer;
        const candidateOrders: CrmOrderRow[] = [
          ...(cust?.id ? (orderIndex.byCustomerId.get(cust.id) ?? []) : []),
          ...(orderIndex.unlinkedByLowerName.get(c.customer_name.trim().toLowerCase()) ?? []),
        ];
        const custOrders = matchOrdersForThread({
          customerId: cust?.id ?? null,
          customerName: c.customer_name,
          isAmbiguousName: custResolution.matchedBy === "ambiguous",
          orders: candidateOrders,
        });
        const stats = computeResponseStats(previewMsgs);
        const dupKey = `${c.channel.toLowerCase()}:${c.customer_name.trim().toLowerCase()}`;
        const hasDuplicateName = (nameCounts.get(dupKey) ?? 0) > 1;
        const disambiguationTag = hasDuplicateName
          ? formatIdentityDisambiguationTag(meta?.externalCustomerId, meta?.customerHandle)
          : "";
        return {
          convo: c,
          meta,
          status,
          previewMsgs,
          lastMsg,
          lastDelivery,
          customer: cust,
          customerResolution: custResolution,
          orders: custOrders,
          disambiguationTag,
          stats,
        };
      })
      .sort((a, b) => {
        const diff = priority[a.status] - priority[b.status];
        if (diff !== 0) return diff;
        return new Date(b.convo.updated_at).getTime() - new Date(a.convo.updated_at).getTime();
      });
  }, [convs, workspace, previewMsgsByConvo, customers, orderIndex]);

  const needsActionCount = useMemo(
    () => enrichedThreads.filter((t) => t.status === "needs_action").length,
    [enrichedThreads],
  );

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedThreads.filter((t) => {
      if (filterTab === "needs" && t.status !== "needs_action") return false;
      if (
        (filterTab === "WhatsApp" ||
          filterTab === "Instagram" ||
          filterTab === "Facebook" ||
          filterTab === "TikTok") &&
        t.convo.channel !== filterTab
      ) {
        return false;
      }

      if (assigneeFilter === "unassigned" && t.meta?.assignedToId) return false;
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "unassigned" &&
        t.meta?.assignedToId !== assigneeFilter
      ) {
        return false;
      }

      if (!q) return true;
      const inName = t.convo.customer_name.toLowerCase().includes(q);
      const inPhone = (t.customer?.phone || "").toLowerCase().includes(q);
      const inChannel = t.convo.channel.toLowerCase().includes(q);
      const inMsgs = t.previewMsgs.some((m) => m.body.toLowerCase().includes(q));
      const inOrders = t.orders.some(
        (o) => String(o.order_number).includes(q) || o.items.toLowerCase().includes(q),
      );
      return inName || inPhone || inChannel || inMsgs || inOrders;
    });
  }, [enrichedThreads, filterTab, assigneeFilter, searchQuery]);

  const effectiveSelectedId = routeChatId || desktopSelectedId;
  const activeThread = useMemo(() => {
    return (
      filteredThreads.find((t) => t.convo.id === effectiveSelectedId) ??
      enrichedThreads.find((t) => t.convo.id === effectiveSelectedId) ??
      filteredThreads[0] ??
      enrichedThreads[0] ??
      null
    );
  }, [filteredThreads, enrichedThreads, effectiveSelectedId]);

  const activeConvo = activeThread?.convo ?? null;
  const activeConvoId = activeConvo?.id ?? null;

  // Paginated windowed query for the active conversation timeline
  const { data: activeThreadMsgs = [] } = useQuery({
    queryKey: ["threadMessages", activeConvoId, threadMsgLimit],
    enabled: Boolean(activeConvoId),
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 25000, 5000),
    queryFn: async () => {
      if (!activeConvoId) return [];
      const { data, error } = await supabase
        .from("messages")
        .select("id,conversation_id,sender,body,created_at")
        .eq("conversation_id", activeConvoId)
        .order("created_at", { ascending: false })
        .limit(threadMsgLimit);
      if (error) throw error;
      return [...data].reverse();
    },
  });

  const activeMsgs = useMemo(
    () => (activeThreadMsgs.length > 0 ? activeThreadMsgs : (activeThread?.previewMsgs ?? [])),
    [activeThreadMsgs, activeThread?.previewMsgs],
  );
  const activeStats = useMemo(() => computeResponseStats(activeMsgs), [activeMsgs]);
  const activeWhisperNotes = useMemo(
    () => activeThread?.meta?.whisperNotes ?? [],
    [activeThread?.meta?.whisperNotes],
  );
  const groupedTimeline = useMemo(
    () => buildGroupedInboxTimeline(activeMsgs, activeWhisperNotes),
    [activeMsgs, activeWhisperNotes],
  );

  const activePhone = activeThread?.customer?.phone || "";
  const activeWaDigits = normalizeNigerianWhatsApp(activePhone);
  const activeOrders = activeThread?.orders ?? [];
  const activePendingSuggestion = activeConvo
    ? workspace?.pendingSuggestions[activeConvo.id]
    : undefined;

  const lastCustomerMsgAt = useMemo(() => {
    const custMsgs = activeMsgs.filter((m) => m.sender === "customer");
    return (
      (custMsgs.length > 0 ? custMsgs[custMsgs.length - 1]?.created_at : undefined) ||
      activeThread?.meta?.lastCustomerMessageAt
    );
  }, [activeMsgs, activeThread?.meta?.lastCustomerMessageAt]);

  const isMetaInboxChannel =
    activeConvo?.channel === "Facebook" ||
    activeConvo?.channel === "Instagram" ||
    activeConvo?.channel === "WhatsApp";

  const { data: metaPolicyData, refetch: refetchPolicy } = useQuery({
    queryKey: [
      "metaInboxPolicy",
      activeConvoId,
      activeConvo?.channel,
      activeConvo?.customer_name,
      lastCustomerMsgAt,
    ],
    enabled: Boolean(activeConvo && isMetaInboxChannel),
    queryFn: async () => {
      if (!activeConvo || !isMetaInboxChannel) return null;
      const res = await fetchConversationPolicy({
        channel: activeConvo.channel as "Facebook" | "Instagram" | "WhatsApp",
        customerName: activeConvo.customer_name,
        ...(lastCustomerMsgAt ? { lastCustomerMessageAt: lastCustomerMsgAt } : {}),
      });
      return res.ok ? (res.data ?? null) : null;
    },
  });

  const { data: utilityWorkspace } = useQuery({
    queryKey: ["metaUtilityWorkspace"],
    enabled: activeConvo?.channel === "Facebook",
    queryFn: async () => {
      const res = await fetchUtilityTemplatesWorkspace();
      return res.ok ? (res.data ?? null) : null;
    },
  });

  const { data: waWindowData, refetch: refetchWaWindow } = useQuery({
    queryKey: [
      "waInboxWindow",
      activeConvoId,
      activePhone,
      activeConvo?.customer_name,
      activeThread?.customer?.id,
    ],
    enabled: Boolean(activeConvo && activeConvo.channel === "WhatsApp"),
    queryFn: () =>
      checkWhatsAppWindowStatus({
        ...(activePhone ? { phone: activePhone } : {}),
        ...(activeConvo?.id ? { conversationId: activeConvo.id } : {}),
        ...(activeConvo?.customer_name ? { customerName: activeConvo.customer_name } : {}),
        ...(activeThread?.customer?.id ? { customerId: activeThread.customer.id } : {}),
      }),
  });

  const { data: waDispatchesData, refetch: refetchWaDispatches } = useQuery({
    queryKey: ["waInboxDispatches", activeConvoId],
    enabled: Boolean(activeConvo && activeConvo.channel === "WhatsApp"),
    queryFn: () =>
      fetchWhatsAppDispatches({
        ...(activeConvo?.id ? { conversationId: activeConvo.id } : {}),
      }),
  });

  const latestConvoWaDispatch = waDispatchesData?.dispatches?.[0] ?? null;
  const isWhatsAppCloudRestricted = Boolean(
    activeConvo?.channel === "WhatsApp" &&
    waWindowData?.cloudApiConfigured &&
    (!waWindowData.window.windowOpen || waWindowData.consent.withdrawn),
  );

  const refreshAll = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["conversations"] });
    void qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
    void qc.invalidateQueries({ queryKey: ["threadMessages"] });
    void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
    void qc.invalidateQueries({ queryKey: ["waInboxWindow"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void qc.invalidateQueries({ queryKey: ["customerPhones"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
  }, [qc]);

  // Report currently open chat to LiveSyncProvider so arrival banners skip it
  useEffect(() => {
    setActiveChatId(activeConvoId);
    return () => setActiveChatId(null);
  }, [activeConvoId, setActiveChatId]);

  // Reset per-thread transient UI state when switching chats
  useEffect(() => {
    setLastWaUrl(null);
    setReplyPermissionError(null);
    setToolsTrayOpen(false);
    setThreadMsgLimit(60);
    setPendingNewMsgCount(0);
    isNearBottomRef.current = true;
    forceScrollBottomRef.current = false;
    setComposerMode((prev) => (prev === "customer" ? "you" : prev));
  }, [activeConvoId]);

  const handleTimelineScroll = useCallback(() => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const near = isNearScrollBottom({
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
      clientHeight: el.clientHeight,
    });
    isNearBottomRef.current = near;
    if (near) {
      setPendingNewMsgCount(0);
    }
  }, []);

  const scrollToLatest = useCallback((behavior: ScrollBehavior = "smooth") => {
    isNearBottomRef.current = true;
    setPendingNewMsgCount(0);
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, []);

  // Preserve reading position when scrolled up; only auto-scroll on chat switch, own send, or when near bottom
  const timelineCount = activeMsgs.length + activeWhisperNotes.length;
  useEffect(() => {
    if (prevConvoIdRef.current !== activeConvoId) {
      prevConvoIdRef.current = activeConvoId;
      prevTimelineCountRef.current = timelineCount;
      isNearBottomRef.current = true;
      setPendingNewMsgCount(0);
      if (activeConvoId) {
        messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
      }
      return;
    }

    const delta = timelineCount - prevTimelineCountRef.current;
    prevTimelineCountRef.current = timelineCount;
    if (delta <= 0) return;

    if (forceScrollBottomRef.current || isNearBottomRef.current) {
      forceScrollBottomRef.current = false;
      setPendingNewMsgCount(0);
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    } else {
      setPendingNewMsgCount((cur) => cur + delta);
    }
  }, [activeConvoId, timelineCount]);

  useEffect(() => {
    const el = draftTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxHeight = Math.max(220, Math.floor(window.innerHeight * 0.45));
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(44, nextHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [draft, activeConvoId, recordingAudio]);

  // Recording timer
  useEffect(() => {
    if (!recordingAudio) {
      setRecordSeconds(0);
      return;
    }
    const id = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recordingAudio]);

  function openConversation(convoId: string) {
    setDesktopSelectedId(convoId);
    void navigate({ to: "/inbox", search: { chat: convoId } });
  }

  function closeMobileConversation() {
    void navigate({ to: "/inbox", search: {} });
  }

  const lastAutoSocialSyncRef = useRef(0);
  useEffect(() => {
    let active = true;
    const runAutoSocialSync = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastAutoSocialSyncRef.current < 45_000) return;
      lastAutoSocialSyncRef.current = now;
      void syncSocialInboxReplies().then((res) => {
        if (!active) return;
        const errText = [res.instagramError, res.facebookError].filter(Boolean).join(" · ");
        setSocialSyncError(errText || null);
        if (res.importedCount > 0) refreshAll();
      });
    };

    runAutoSocialSync();
    const intervalId = window.setInterval(runAutoSocialSync, 45_000);
    document.addEventListener("visibilitychange", runAutoSocialSync);
    window.addEventListener("focus", runAutoSocialSync);
    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", runAutoSocialSync);
      window.removeEventListener("focus", runAutoSocialSync);
    };
  }, [refreshAll]);

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const [pendingCount, socialRes] = await Promise.all([
        reconcilePendingStorefrontItems(),
        syncSocialInboxReplies(),
      ]);
      const total = pendingCount + socialRes.importedCount;
      const errText = [socialRes.instagramError, socialRes.facebookError]
        .filter(Boolean)
        .join(" · ");
      setSocialSyncError(errText || null);
      refreshAll();
      if (total > 0) {
        say(`Synced ${total} new update${total > 1 ? "s" : ""}`);
      } else if (errText) {
        say(errText);
      } else {
        say("Inbox up to date");
      }
    } catch {
      say("Could not sync right now");
    } finally {
      setSyncing(false);
    }
  }

  async function handleSetThreadStatus(nextStatus: ThreadStatusLabel) {
    if (!activeConvo) return;
    const dbMode = nextStatus === "needs_action" ? "you" : "oja";
    const { error: modeErr } = await supabase
      .from("conversations")
      .update({ mode: dbMode })
      .eq("id", activeConvo.id);
    if (modeErr) {
      say(modeErr.message || "Could not update conversation status");
      return;
    }
    const metaRes = await saveThreadMeta({
      conversationId: activeConvo.id,
      statusLabel: nextStatus,
    });
    if (metaRes.error) {
      say(metaRes.error);
      refreshAll();
      return;
    }
    refreshAll();
    say(`Marked as ${THREAD_STATUS_LABEL[nextStatus]}`);
  }

  async function handleAssignStaff(assignedToId: string) {
    if (!activeConvo) return;
    const res = await saveThreadMeta({ conversationId: activeConvo.id, assignedToId });
    if (res.error) {
      say(res.error);
      return;
    }
    refreshAll();
    const staffNameFound = staffList.find((s) => s.id === assignedToId)?.name;
    say(staffNameFound ? `Assigned to ${staffNameFound}` : "Conversation unassigned");
  }

  async function handleSavePhone(nextPhone: string) {
    if (!activeConvo) return;
    const targetCust = activeThread?.customer;
    if (targetCust) {
      const { error } = await supabase
        .from("customers")
        .update({ phone: nextPhone })
        .eq("id", targetCust.id);
      if (error) {
        say(error.message || "Could not save phone number");
        return;
      }
    } else {
      const { data: created, error: insertErr } = await supabase
        .from("customers")
        .insert({ name: activeConvo.customer_name, phone: nextPhone, channel: activeConvo.channel })
        .select("id")
        .single();
      if (insertErr || !created?.id) {
        say(insertErr?.message || "Could not save phone number");
        return;
      }
      const linkRes = await linkInboxCustomer({
        conversationId: activeConvo.id,
        customerId: created.id,
      });
      if (!linkRes.ok) {
        say(linkRes.error || "Phone saved, but could not link customer profile");
        refreshAll();
        return;
      }
    }
    refreshAll();
    say("Phone number saved");
  }

  async function handleLinkCustomer(customerId: string) {
    if (!activeConvo) return;
    const res = await linkInboxCustomer({ conversationId: activeConvo.id, customerId });
    if (!res.ok) {
      say(res.error || "Could not link customer");
      return;
    }
    refreshAll();
    say("Customer profile linked");
  }

  async function handleSaveInternalNote(note: string) {
    if (!activeConvo) return;
    const res = await saveThreadMeta({
      conversationId: activeConvo.id,
      internalNote: note,
    });
    if (res.error) {
      say(res.error);
      return;
    }
    refreshAll();
    say("Pinned note saved");
  }

  async function handleOrderStatusChange(orderId: string, status: string) {
    const { error } = await supabase.from("orders").update({ status }).eq("id", orderId);
    if (error) {
      say(error.message);
      return;
    }
    refreshAll();
    say(`Order marked ${ORDER_STATUS_LABEL[status] || status}`);
  }

  async function handleCreateOrder(payload: {
    itemLabel: string;
    qty: number;
    unitPrice: number;
  }): Promise<boolean> {
    if (!activeConvo) return false;
    const total = payload.unitPrice * payload.qty;
    const customerId = activeThread?.customer?.id ?? null;
    const outcome = await createOrderWithRetry({
      allocateOrderNumber: () =>
        fetchNextOrderNumberAtomic(
          supabase as unknown as {
            rpc?: (
              fn: string,
              args?: Record<string, unknown>,
            ) => PromiseLike<{
              data: unknown;
              error: { code?: string; message: string } | null;
            }>;
          },
        ),
      getLatestOrderNumber: async () => {
        const { data: latest, error } = await supabase
          .from("orders")
          .select("order_number")
          .order("order_number", { ascending: false })
          .limit(1);
        if (error) throw error;
        return latest?.[0]?.order_number ?? 1000;
      },
      insertOrder: async (orderNumber) => {
        const insertPayload = {
          order_number: orderNumber,
          customer_name: activeConvo.customer_name,
          ...(customerId ? { customer_id: customerId } : {}),
          items: `${payload.qty} × ${payload.itemLabel}`,
          total,
          status: "awaiting",
          channel: activeConvo.channel,
        };
        const { error } = await supabase
          .from("orders")
          .insert(insertPayload as never);
        return { error };
      },
    });
    if (!outcome.ok) {
      say(outcome.error);
      return false;
    }
    refreshAll();
    say(`Order #${outcome.orderNumber} created`);
    return true;
  }

  async function handleSendPaystackLink(ord: CrmOrderRow) {
    if (!activeConvo) return;
    setSendingPayLinkOrderId(ord.id);
    try {
      const baseMsg = `Hello ${activeConvo.customer_name}, here is your payment link for Order #${ord.order_number} (${ord.items}, ${naira(ord.total)}).`;
      const res = await sendInboxMessage({
        conversationId: activeConvo.id,
        body: baseMsg,
        plainText: baseMsg,
        sender: "you",
        customerPhone: activePhone || undefined,
        customerId: activeThread?.customer?.id,
        customerIdentityId: activeThread?.meta?.customerIdentityId,
        attachPaystackLink: true,
        orderNumber: ord.order_number,
        itemsSummary: ord.items,
        amount: ord.total,
      });

      if (!res.ok) {
        if (res.code === "WHATSAPP_24H_WINDOW_CLOSED") {
          say(res.error || "24h WhatsApp window closed — use an approved template.");
          setWaTemplateModalOpen(true);
          return;
        }
        say(res.error || "Could not prepare Paystack link");
        return;
      }

      if (res.whatsappUrl) setLastWaUrl(res.whatsappUrl);
      refreshAll();
      void refetchWaWindow();
      if (res.replyError) {
        say(res.replyError);
      } else if (res.paymentUrl) {
        say(`Paystack link sent on ${activeConvo.channel}`);
      } else {
        say("Message logged (verify Paystack configuration if link was omitted)");
      }
    } finally {
      setSendingPayLinkOrderId(null);
    }
  }

  async function sendMessageBody(
    messageBody: string,
    modeOverride?: ComposerMode,
    plainTextForExternal?: string,
  ) {
    if (!activeConvo) return;
    const trimmed = messageBody.trim();
    if (!trimmed) {
      say("Type a message or attach media first");
      return;
    }

    const activeMode = modeOverride ?? composerMode;

    // Whisper note mode: private internal timeline note with optimistic append + rollback
    if (activeMode === "whisper") {
      const targetConvoId = activeConvo.id;
      const tempNoteId = `temp_whisper_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const previousWorkspace = qc.getQueryData<{
        workspace: NonNullable<typeof workspace>;
        channels: NonNullable<typeof workspaceData>["channels"];
      }>(["inboxWorkspace"]);
      const tempNote = {
        id: tempNoteId,
        authorLabel: profile?.full_name || "You",
        body: trimmed,
        createdAt: new Date().toISOString(),
      };

      setDraft("");
      forceScrollBottomRef.current = true;
      qc.setQueryData<{
        workspace: NonNullable<typeof workspace>;
        channels: NonNullable<typeof workspaceData>["channels"];
      }>(["inboxWorkspace"], (old) => {
        if (!old) return old;
        const currentMeta = old.workspace.threadMeta[targetConvoId] ?? {
          conversationId: targetConvoId,
          internalNote: "",
          whisperNotes: [],
        };
        return {
          ...old,
          workspace: patchInboxThreadMeta(old.workspace, targetConvoId, {
            ...currentMeta,
            whisperNotes: [...(currentMeta.whisperNotes ?? []), tempNote],
          }),
        };
      });

      setSending(true);
      try {
        const res = await addInboxWhisperNote({
          conversationId: targetConvoId,
          body: trimmed,
        });
        if (!res.ok) {
          if (previousWorkspace) {
            qc.setQueryData(["inboxWorkspace"], previousWorkspace);
          }
          setDraft(trimmed);
          say(res.error || "Could not save whisper note");
          return;
        }
        if (res.threadMeta) {
          qc.setQueryData<{
            workspace: NonNullable<typeof workspace>;
            channels: NonNullable<typeof workspaceData>["channels"];
          }>(["inboxWorkspace"], (old) =>
            old
              ? {
                  ...old,
                  workspace: patchInboxThreadMeta(old.workspace, targetConvoId, res.threadMeta!),
                }
              : old,
          );
          postLiveSyncBroadcast({
            type: "inbox:whisper",
            conversationId: targetConvoId,
            threadMeta: res.threadMeta,
          });
        } else {
          void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
        }
        say("Whisper note added");
      } finally {
        setSending(false);
      }
      return;
    }

    if (
      activeMode === "you" &&
      activeConvo.channel === "WhatsApp" &&
      waWindowData?.cloudApiConfigured
    ) {
      if (waWindowData.consent.withdrawn) {
        say("Customer opted out of WhatsApp messages (consent withdrawn).");
        return;
      }
      if (!waWindowData.window.windowOpen) {
        say("Outside 24h customer-service window — choose an approved WhatsApp template.");
        setWaTemplateModalOpen(true);
        return;
      }
    }

    const targetConvoId = activeConvo.id;
    const tempId = `temp_msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const nowIso = new Date().toISOString();
    const optimisticMsg: LiveMessageRow = {
      id: tempId,
      conversation_id: targetConvoId,
      sender: activeMode,
      body: trimmed,
      created_at: nowIso,
    };

    // Optimistic insert into active thread + preview list
    setDraft("");
    setReplyPermissionError(null);
    forceScrollBottomRef.current = true;
    qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["threadMessages", targetConvoId] }, (old) =>
      old ? upsertMessageRow(old, optimisticMsg) : [optimisticMsg],
    );
    qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["allInboxMessages"] }, (old) =>
      old ? upsertMessageRow(old, optimisticMsg) : old,
    );
    qc.setQueriesData<LiveConversationRow[]>({ queryKey: ["conversations"] }, (old) =>
      old ? bumpConversationUpdatedAt(old, targetConvoId, nowIso).rows : old,
    );

    const rollbackOptimistic = () => {
      qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["threadMessages", targetConvoId] }, (old) =>
        old ? removeMessageById(old, tempId) : old,
      );
      qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["allInboxMessages"] }, (old) =>
        old ? removeMessageById(old, tempId) : old,
      );
      setDraft((cur) => (cur ? cur : trimmed));
    };

    setSending(true);
    try {
      const res = await sendInboxMessage({
        conversationId: targetConvoId,
        body: trimmed,
        plainText: (plainTextForExternal ?? trimmed).trim(),
        sender: activeMode,
        customerPhone: activePhone || undefined,
        customerId: activeThread?.customer?.id,
        customerIdentityId: activeThread?.meta?.customerIdentityId,
      });

      if (!res.ok) {
        rollbackOptimistic();
        if (res.code === "WHATSAPP_24H_WINDOW_CLOSED") {
          void refetchWaWindow();
          setLastWaUrl(null);
          say(res.error || "24h window closed — send an approved WhatsApp template.");
          setWaTemplateModalOpen(true);
          return;
        }
        if (res.code === "WHATSAPP_CONSENT_WITHDRAWN") {
          void refetchWaWindow();
          setLastWaUrl(null);
          say(res.error || "Customer opted out of WhatsApp messages.");
          return;
        }
        if (res.reconnectUrl || res.code) {
          const ch =
            activeConvo.channel === "Instagram" ||
            activeConvo.channel === "Facebook" ||
            activeConvo.channel === "TikTok"
              ? (activeConvo.channel.toLowerCase() as "instagram" | "facebook" | "tiktok")
              : "whatsapp";
          setReplyPermissionError({
            channel: ch,
            error: res.error || "Channel permissions need attention.",
            reconnectUrl: res.reconnectUrl,
          });
        }
        say(res.error || "Could not send message.");
        return;
      }

      if (res.message) {
        const persistedMsg: LiveMessageRow = res.message;
        qc.setQueriesData<LiveMessageRow[]>(
          { queryKey: ["threadMessages", targetConvoId] },
          (old) =>
            old ? upsertMessageRow(old, persistedMsg, { replaceTempId: tempId }) : [persistedMsg],
        );
        qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["allInboxMessages"] }, (old) =>
          old ? upsertMessageRow(old, persistedMsg, { replaceTempId: tempId }) : old,
        );
        if (res.threadMeta) {
          qc.setQueryData<{
            workspace: NonNullable<typeof workspace>;
            channels: NonNullable<typeof workspaceData>["channels"];
          }>(["inboxWorkspace"], (old) =>
            old
              ? {
                  ...old,
                  workspace: patchInboxThreadMeta(old.workspace, targetConvoId, res.threadMeta!),
                }
              : old,
          );
        }
        postLiveSyncBroadcast({
          type: "inbox:message",
          message: persistedMsg,
          threadMeta: res.threadMeta,
        });
      } else {
        refreshAll();
      }

      setLastWaUrl(res.whatsappUrl ?? null);
      void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
      if (activeConvo.channel === "WhatsApp") {
        void refetchWaWindow();
      }

      if (activeMode === "customer") {
        say("Logged customer message");
        return;
      }

      if (res.delivery?.status === "failed") {
        if (res.delivery.reconnectChannel && (res.replyError || res.reconnectUrl)) {
          setReplyPermissionError({
            channel: res.delivery.reconnectChannel,
            error: res.replyError || "Channel delivery failed.",
            reconnectUrl: res.reconnectUrl,
          });
        }
        say(res.replyError || "Saved in Inbox, but external delivery failed — tap Retry.");
      } else if (res.whatsappUrl) {
        say("Saved — tap Open WhatsApp to send.");
      } else {
        say(activeConvo.channel === "Website" ? "Message saved" : `Sent on ${activeConvo.channel}`);
      }
    } catch {
      rollbackOptimistic();
      say("Could not send message.");
    } finally {
      setSending(false);
    }
  }

  async function handleRetryMessage(messageId: string) {
    if (!activeConvo) return;
    setRetryingMsgId(messageId);
    try {
      const res = await retryInboxMessage({
        conversationId: activeConvo.id,
        messageId,
      });
      if (!res.ok) {
        if (res.code === "WHATSAPP_24H_WINDOW_CLOSED") {
          setWaTemplateModalOpen(true);
        }
        say(res.error || "Retry failed.");
        return;
      }
      if (res.whatsappUrl) setLastWaUrl(res.whatsappUrl);
      if (res.threadMeta) {
        qc.setQueryData<{
          workspace: NonNullable<typeof workspace>;
          channels: NonNullable<typeof workspaceData>["channels"];
        }>(["inboxWorkspace"], (old) =>
          old
            ? {
                ...old,
                workspace: patchInboxThreadMeta(old.workspace, activeConvo.id, res.threadMeta!),
              }
            : old,
        );
      } else {
        refreshAll();
      }
      void refetchWaWindow();
      if (res.delivery?.status === "failed") {
        say(res.replyError || "Delivery still failed — check channel settings.");
      } else {
        say(`Delivered to ${activeConvo.channel}`);
      }
    } finally {
      setRetryingMsgId(null);
    }
  }

  async function handleDeleteWhisper(noteId: string) {
    if (!activeConvo) return;
    const targetConvoId = activeConvo.id;
    const previousWorkspace = qc.getQueryData<{
      workspace: NonNullable<typeof workspace>;
      channels: NonNullable<typeof workspaceData>["channels"];
    }>(["inboxWorkspace"]);

    qc.setQueryData<{
      workspace: NonNullable<typeof workspace>;
      channels: NonNullable<typeof workspaceData>["channels"];
    }>(["inboxWorkspace"], (old) => {
      if (!old) return old;
      const currentMeta = old.workspace.threadMeta[targetConvoId];
      if (!currentMeta) return old;
      return {
        ...old,
        workspace: patchInboxThreadMeta(old.workspace, targetConvoId, {
          ...currentMeta,
          whisperNotes: (currentMeta.whisperNotes ?? []).filter((n) => n.id !== noteId),
        }),
      };
    });

    const res = await deleteInboxWhisperNote({ conversationId: targetConvoId, noteId });
    if (!res.ok) {
      if (previousWorkspace) {
        qc.setQueryData(["inboxWorkspace"], previousWorkspace);
      }
      say(res.error || "Could not delete note");
      return;
    }
    if (res.threadMeta) {
      postLiveSyncBroadcast({
        type: "inbox:whisper",
        conversationId: targetConvoId,
        threadMeta: res.threadMeta,
      });
    }
    say("Whisper note removed");
  }

  async function handleGenerateAiDraft() {
    if (!activeConvo) return;
    setSuggestingAi(true);
    setToolsTrayOpen(false);
    try {
      const orderSummary = activeOrders
        .slice(0, 3)
        .map(
          (o) =>
            `Order #${o.order_number}: ${o.items} (${naira(o.total)}, ${ORDER_STATUS_LABEL[o.status] || o.status})`,
        )
        .join("; ");

      const recentMessages = activeMsgs.slice(-8).map((m) => ({
        sender: m.sender,
        body: parseInboxMessageBody(m.body).text || "[Media attachment]",
      }));

      const res = await requestSuggestedReply({
        conversationId: activeConvo.id,
        customerName: activeConvo.customer_name,
        channel: activeConvo.channel,
        orderSummary,
        recentMessages,
      });
      if (res.error) {
        say(res.error);
        return;
      }
      refreshAll();
      say("Reply draft ready");
    } finally {
      setSuggestingAi(false);
    }
  }

  async function handleApproveSuggestion() {
    if (!activeConvo || !activePendingSuggestion) return;
    const text = activePendingSuggestion.draft;
    await resolveSuggestedReply(activeConvo.id, "approve");
    await sendMessageBody(text, "you", text);
  }

  async function handleDismissSuggestion() {
    if (!activeConvo) return;
    await resolveSuggestedReply(activeConvo.id, "dismiss");
    refreshAll();
    say("Draft dismissed");
  }

  async function handleImageSelected(file: File | null) {
    if (!file || !activeConvo) return;
    if (file.size > 5.5 * 1024 * 1024) {
      say("Choose an image under 5 MB");
      return;
    }
    setToolsTrayOpen(false);
    setUploadingMedia(true);
    try {
      const base64Data = await fileToBase64(file);
      const uploaded = await uploadInboxMedia({
        kind: "image",
        mimeType: file.type || "image/jpeg",
        base64Data,
        label: file.name || "Photo",
      });
      if (uploaded.error || !uploaded.token) {
        say(uploaded.error || "Could not upload image");
        return;
      }
      const caption = composerMode === "whisper" ? "" : draft.trim();
      const fullBody = caption ? `${uploaded.token}\n${caption}` : uploaded.token;
      const sendAs = composerMode === "whisper" ? "you" : composerMode;
      await sendMessageBody(fullBody, sendAs, caption);
    } finally {
      setUploadingMedia(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function toggleVoiceRecording() {
    if (!activeConvo) return;
    if (recordingAudio && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setRecordingAudio(false);
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      say("Voice recording is not supported in this browser");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Prefer WhatsApp-compatible codecs (OGG/Opus or MP4/AAC) before falling back to WebM
      const candidates = [
        "audio/ogg;codecs=opus",
        "audio/ogg",
        "audio/mp4",
        "audio/webm;codecs=opus",
        "audio/webm",
      ];
      const mimeType =
        candidates.find((c) => MediaRecorder.isTypeSupported(c)) || "audio/ogg";
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        if (blob.size < 200) return;
        setUploadingMedia(true);
        try {
          const base64Data = await fileToBase64(blob);
          const uploaded = await uploadInboxMedia({
            kind: "audio",
            mimeType,
            base64Data,
            label: "Voice note",
          });
          if (uploaded.token) {
            const sendAs = composerMode === "whisper" ? "you" : composerMode;
            await sendMessageBody(uploaded.token, sendAs, "");
          } else {
            say(uploaded.error || "Could not save voice note");
          }
        } finally {
          setUploadingMedia(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingAudio(true);
    } catch {
      say("Allow microphone access to record a voice note");
    }
  }

  async function handleSendHumanAgentReply() {
    if (!activeConvo) return;
    if (activeConvo.channel !== "Facebook" && activeConvo.channel !== "Instagram") return;
    if (!humanAgentMessage.trim() || !humanAgentReason.trim()) {
      say("Enter both support reason and your manual reply message.");
      return;
    }
    setHumanAgentSending(true);
    try {
      const res = await sendHumanAgentReplyClient({
        channel: activeConvo.channel,
        customerName: activeConvo.customer_name,
        conversationId: activeConvo.id,
        ...(activeThread?.meta?.customerIdentityId
          ? { customerIdentityId: activeThread.meta.customerIdentityId }
          : {}),
        message: humanAgentMessage.trim(),
        supportReason: humanAgentReason.trim(),
        ...(lastCustomerMsgAt ? { lastCustomerMessageAt: lastCustomerMsgAt } : {}),
      });
      if (!res.ok) {
        say(res.error || "Human Agent reply blocked by Meta policy.");
        return;
      }
      const { error: msgErr } = await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: `[Human Agent] ${humanAgentMessage.trim()}`,
      });
      if (msgErr) {
        say(
          res.data?.delivered
            ? "Reply sent, but could not save to chat history."
            : msgErr.message || "Could not log Human Agent reply.",
        );
      } else {
        const { error: convoErr } = await supabase
          .from("conversations")
          .update({ mode: "oja", updated_at: new Date().toISOString() })
          .eq("id", activeConvo.id);
        if (convoErr) {
          say(convoErr.message || "Reply logged, but could not update conversation timestamp.");
        } else {
          say(
            res.data?.delivered
              ? `Human Agent reply sent on ${activeConvo.channel}`
              : res.data?.reason || "Human Agent reply logged.",
          );
        }
      }
      setHumanAgentSheetOpen(false);
      setHumanAgentMessage("");
      void refetchPolicy();
      refreshAll();
    } finally {
      setHumanAgentSending(false);
    }
  }

  async function handleSendUtilityTemplateMessage() {
    if (!activeConvo) return;
    const pickedId = utilityTemplateId || utilityWorkspace?.templates[0]?.id || "";
    const pickedTpl = utilityWorkspace?.templates.find((t) => t.id === pickedId);
    if (!pickedId || !pickedTpl) {
      say("Save and sync an APPROVED Messenger Utility Template in Settings → Templates first.");
      return;
    }
    const elig = evaluateMessengerUtilityTemplateEligibility({ template: pickedTpl });
    if (!elig.eligible) {
      say(elig.reason);
      return;
    }
    setUtilitySending(true);
    try {
      const orderNum = utilityOrderNum ? Number(utilityOrderNum) : activeOrders[0]?.order_number;
      const placeholderCount = extractMessengerTemplatePlaceholders(pickedTpl.bodyText).length;
      const candidateVars = [
        activeConvo.customer_name,
        String(orderNum ?? "1001"),
        utilityVarNote.trim() || "Confirmed & processing",
        activeOrders[0] ? naira(activeOrders[0].total) : "Verified",
      ].slice(0, placeholderCount);
      const res = await sendUtilityTemplateClient({
        templateId: pickedId,
        customerName: activeConvo.customer_name,
        conversationId: activeConvo.id,
        ...(activeThread?.meta?.customerIdentityId
          ? { customerIdentityId: activeThread.meta.customerIdentityId }
          : {}),
        variables: candidateVars,
        ...(orderNum !== undefined && Number.isFinite(orderNum) ? { orderNumber: orderNum } : {}),
      });
      if (!res.ok || !res.data?.accepted) {
        say(res.error || res.data?.reason || "Could not send Messenger utility update.");
        return;
      }
      const { error: utilityInsertErr } = await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: `[Messenger Utility] Accepted by Meta (${res.data.providerMessageId || "pending receipt"}) for #${orderNum ?? "1001"}`,
      });
      if (utilityInsertErr) {
        say("Sent via Meta, but could not save message history locally.");
      }
      setUtilitySheetOpen(false);
      setUtilityVarNote("");
      refreshAll();
      say(
        res.data.delivered
          ? "Messenger utility notification delivered."
          : `Accepted by Meta (${res.data.providerMessageId || "queued"}) — awaiting webhook delivery confirmation.`,
      );
    } finally {
      setUtilitySending(false);
    }
  }

  const filteredQuickReplies = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    if (!q) return quickReplies;
    return quickReplies.filter(
      (item) => item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q),
    );
  }, [quickReplies, quickSearch]);

  const liveDraftWaUrl =
    activeConvo?.channel === "WhatsApp" &&
    !waWindowData?.cloudApiConfigured &&
    activeWaDigits &&
    draft.trim() &&
    composerMode === "you"
      ? `https://wa.me/${activeWaDigits}?text=${encodeURIComponent(draft.trim())}`
      : null;

  const assignedStaffName = activeThread?.meta?.assignedToId
    ? staffList.find((s) => s.id === activeThread.meta?.assignedToId)?.name
    : undefined;

  const activeAssigneeFilterName =
    assigneeFilter === "all"
      ? null
      : assigneeFilter === "unassigned"
        ? "Unassigned"
        : staffList.find((s) => s.id === assigneeFilter)?.name || "Staff";

  const showMobileThread = Boolean(routeChatId && activeConvo);

  const policyRestricted = Boolean(
    isMetaInboxChannel &&
    metaPolicyData?.policy &&
    (metaPolicyData.policy.recommendedMode !== "standard_reply" ||
      metaPolicyData.policy.optedOut ||
      metaPolicyData.policy.blockedReason),
  );

  const crmPanelProps = activeConvo && activeThread
    ? {
        convo: activeConvo,
        meta: activeThread.meta,
        threadStatus: activeThread.status,
        customer: activeThread.customer,
        customerResolution: activeThread.customerResolution,
        allCustomers: customers,
        orders: activeOrders,
        catalogProducts,
        legacyProducts,
        staffList,
        staffWorkload,
        stats: activeStats,
        isMetaChannel: Boolean(isMetaInboxChannel),
        metaPolicy: metaPolicyData?.policy ?? null,
        sendingPayLinkOrderId,
        onSavePhone: handleSavePhone,
        onLinkCustomer: handleLinkCustomer,
        onStatusChange: handleSetThreadStatus,
        onAssignStaff: handleAssignStaff,
        onSaveInternalNote: handleSaveInternalNote,
        onCreateOrder: handleCreateOrder,
        onOrderStatusChange: handleOrderStatusChange,
        onSendPaystackLink: handleSendPaystackLink,
      }
    : null;

  return (
    <AppShell title="Inbox" fullBleed>
      <div className="flex h-[calc(100dvh-56px)] flex-col bg-[#F7F6FC] lg:h-dvh">
        {toast && (
          <div
            role="status"
            className="z-30 bg-[#16132B] px-4 py-2 text-center text-xs font-medium text-white"
          >
            {toast}
          </div>
        )}

        {/* Responsive Split Workspace: Mobile 1-view | Tablet 2-pane | Desktop 3-pane (collapsible CRM) */}
        <div
          className={`grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[310px_1fr] ${
            crmPanelOpen && activeConvo
              ? "xl:grid-cols-[320px_1fr_340px]"
              : "xl:grid-cols-[320px_1fr]"
          }`}
        >
          {/* PANE 1: Conversations Queue */}
          <section
            aria-label="Chats"
            className={`${
              showMobileThread ? "hidden md:flex" : "flex"
            } min-h-0 flex-col border-r border-[#E5E2F5] bg-white`}
          >
            <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#F1EFF9] px-4">
              <div className="min-w-0">
                <div className="flex items-baseline gap-2">
                  <h1 className="text-lg font-bold tracking-tight text-[#16132B]">Chats</h1>
                  {needsActionCount > 0 && (
                    <span className="font-mono text-xs font-semibold text-[#6039F5] tabular-nums">
                      {needsActionCount} unread
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-0.5">
                <Link
                  to="/inbox/new"
                  aria-label="Start new chat"
                  title="New chat"
                  className="inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl text-[#16132B] transition-colors hover:bg-[#F7F6FC]"
                >
                  <MessageSquarePlus size={19} aria-hidden="true" />
                </Link>

                <OptionMenu
                  label="Chats menu"
                  items={[
                    {
                      id: "sync",
                      label: syncing ? "Syncing inbox…" : "Sync messages",
                      icon: (
                        <RefreshCw
                          size={15}
                          className={syncing ? "animate-spin text-[#6039F5]" : ""}
                        />
                      ),
                      disabled: syncing,
                      onSelect: () => {
                        void handleSyncNow();
                      },
                    },
                    {
                      id: "quick-replies",
                      label: `Quick replies (${quickReplies.length})`,
                      icon: <Zap size={15} />,
                      onSelect: () => {
                        void navigate({ to: "/inbox/quick-replies" });
                      },
                    },
                    {
                      id: "team",
                      label: `Team & assignments (${staffList.length})`,
                      icon: <Users size={15} />,
                      onSelect: () => {
                        void navigate({ to: "/inbox/team" });
                      },
                    },
                    ...(staffList.length > 0
                      ? [
                          {
                            id: "filter-staff",
                            label:
                              assigneeFilter === "all"
                                ? "Filter by staff"
                                : `Staff: ${activeAssigneeFilterName}`,
                            icon: <UserCheck size={15} />,
                            active: assigneeFilter !== "all",
                            onSelect: () => setStaffFilterSheetOpen(true),
                          },
                        ]
                      : []),
                    {
                      id: "settings",
                      label: "Channel settings",
                      icon: <Settings size={15} />,
                      onSelect: () => {
                        void navigate({ to: "/settings", search: { tab: "channels" } });
                      },
                    },
                  ]}
                />
              </div>
            </header>

            <div className="shrink-0 space-y-2.5 border-b border-[#F1EFF9] px-3.5 py-2.5">
              <div className="relative">
                <Search
                  size={15}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#524E6E]"
                />
                <input
                  type="search"
                  aria-label="Search chats, customers, or orders"
                  placeholder="Search chats, numbers, #order…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#F4F3FA] pl-9 pr-8 text-sm text-[#16132B] placeholder:text-[#524E6E] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#524E6E] hover:bg-[#E5E2F5]"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div
                className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
                role="group"
                aria-label="Filter conversations"
              >
                {(
                  [
                    ["all", "All"],
                    ["needs", `Unread (${needsActionCount})`],
                    ["WhatsApp", "WhatsApp"],
                    ["Instagram", "Instagram"],
                    ["Facebook", "Facebook"],
                    ["TikTok", "TikTok · Soon"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={filterTab === key}
                    onClick={() => setFilterTab(key)}
                    className={`min-h-[34px] rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      filterTab === key
                        ? "bg-[#16132B] text-white"
                        : "bg-[#F4F3FA] text-[#524E6E] hover:bg-[#E5E2F5] hover:text-[#16132B]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {activeAssigneeFilterName && (
                <div className="flex items-center justify-between text-xs text-[#4C26DC]">
                  <span className="font-medium">Showing chats for {activeAssigneeFilterName}</span>
                  <button
                    type="button"
                    onClick={() => setAssigneeFilter("all")}
                    className="font-semibold hover:underline"
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>

            {(inboxLoadError || socialSyncError) && (
              <div
                role="alert"
                className="mx-3 mt-2.5 flex items-start justify-between gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {inboxLoadError ? "Inbox sync issue" : "Social DM sync issue"}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#991B1B] break-words">
                    {inboxLoadError || socialSyncError}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSyncNow()}
                  className="shrink-0 whitespace-nowrap rounded-md border border-[#FECDCA] bg-white px-2 py-1 text-[11px] font-semibold text-[#B42318] hover:bg-[#FEE4E2]"
                >
                  Retry
                </button>
              </div>
            )}

            <div className="flex-1 overflow-y-auto divide-y divide-[#F5F3FB]">
              {filterTab === "TikTok" &&
              filteredThreads.length === 0 &&
              !convsLoading ? (
                (() => {
                  const ttSlot =
                    workspaceData?.channels?.tiktokBusiness ?? workspaceData?.channels?.tiktok;
                  const dmEnabled = Boolean(ttSlot?.messagingEnabled);
                  const ttConnected = Boolean(ttSlot?.connected);
                  return (
                    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2EEFE] text-[#6039F5]">
                        <Clock size={22} aria-hidden="true" />
                      </div>
                      <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[#6039F5]">
                        {dmEnabled ? "Ready for DMs" : "Business DMs inactive"}
                      </p>
                      <h2 className="mt-1 text-base font-bold text-[#16132B]">
                        TikTok Direct Messages
                      </h2>
                      <p className="mt-2 max-w-xs text-xs leading-relaxed text-[#524E6E]">
                        {dmEnabled
                          ? ttConnected
                            ? "No TikTok DMs received yet. New customer messages will appear here automatically."
                            : "Connect your TikTok Business account in Settings to receive and reply to DMs."
                          : "TikTok Business publishing and comment replies are active now. Direct message sync turns on once TikTok Messaging API access is enabled."}
                      </p>
                      <div className="mt-5 flex w-full max-w-xs flex-col gap-2">
                        <Link to="/manage-accounts" className="btn btn-primary w-full justify-center">
                          Open Social Studio
                        </Link>
                        <Link to="/social-leads" className="btn btn-secondary w-full justify-center">
                          View TikTok comments
                        </Link>
                        <Link
                          to="/settings"
                          className="mt-1 text-xs font-semibold text-[#524E6E] hover:text-[#16132B] hover:underline"
                        >
                          Manage TikTok channel
                        </Link>
                      </div>
                    </div>
                  );
                })()
              ) : convsLoading ? (
                <div className="p-4 space-y-3">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="flex items-center gap-3">
                      <div className="h-11 w-11 shrink-0 animate-pulse rounded-full bg-[#F2EEFE]" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-32 animate-pulse rounded bg-[#F2EEFE]" />
                        <div className="h-3 w-48 animate-pulse rounded bg-[#F7F6FC]" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : convsError && convs.length === 0 ? (
                <Empty>
                  Could not load conversations right now. Check the error banner above and tap Retry.
                </Empty>
              ) : filteredThreads.length === 0 ? (
                <Empty>
                  {searchQuery
                    ? "No chats match that search."
                    : "No chats here yet. Tap the new chat icon above or connect a channel in Settings."}
                </Empty>
              ) : (
                <>
                  {filteredThreads.map((t) => {
                    const isSelected =
                      activeConvo?.id === t.convo.id &&
                      (showMobileThread || Boolean(desktopSelectedId || !routeChatId));
                    const parsedPreview = t.lastMsg ? parseInboxMessageBody(t.lastMsg.body) : null;
                    const basePreview = parsedPreview
                      ? parsedPreview.text ||
                        (parsedPreview.media[0]?.kind === "audio"
                          ? "Voice note"
                          : parsedPreview.media[0]?.kind === "image"
                            ? "Photo"
                            : "Message")
                      : "No messages yet";
                    const previewPrefix =
                      t.lastMsg && t.lastMsg.sender !== "customer" ? "You: " : "";
                    const assignedMember = t.meta?.assignedToId
                      ? staffList.find((s) => s.id === t.meta?.assignedToId)
                      : undefined;
                    const hasFailedLast = t.lastDelivery?.status === "failed";

                    return (
                      <button
                        key={t.convo.id}
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => openConversation(t.convo.id)}
                        className={`flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#F9F8FD] ${
                          isSelected ? "md:bg-[#F2EEFE]" : "bg-white"
                        }`}
                      >
                        <CustomerAvatar name={t.convo.customer_name} channel={t.convo.channel} />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-[14px] font-semibold text-[#16132B]">
                              {t.convo.customer_name}
                              {t.disambiguationTag ? (
                                <span className="ml-1.5 font-mono text-[11px] font-normal text-[#524E6E]">
                                  {t.disambiguationTag}
                                </span>
                              ) : null}
                            </span>
                            <span
                              className={`font-mono text-[11px] tabular-nums shrink-0 ${
                                t.status === "needs_action"
                                  ? "font-semibold text-[#6039F5]"
                                  : "text-[#524E6E]"
                              }`}
                            >
                              {formatRelativeTime(t.convo.updated_at)}
                            </span>
                          </div>

                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <p
                              className={`truncate text-[13px] ${
                                hasFailedLast
                                  ? "font-medium text-[#B42318]"
                                  : t.status === "needs_action"
                                    ? "font-medium text-[#16132B]"
                                    : "text-[#524E6E]"
                              }`}
                            >
                              {previewPrefix}
                              {basePreview}
                            </p>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {hasFailedLast ? (
                                <AlertTriangle
                                  size={13}
                                  className="text-[#B42318]"
                                  aria-label="Failed delivery"
                                />
                              ) : t.status === "needs_action" ? (
                                <span
                                  aria-label="Needs reply"
                                  className="h-2.5 w-2.5 rounded-full bg-[#6039F5]"
                                />
                              ) : (
                                <CheckCheck
                                  size={14}
                                  aria-hidden="true"
                                  className={
                                    t.status === "handled" ? "text-[#16A34A]" : "text-[#9B95B8]"
                                  }
                                />
                              )}
                            </div>
                          </div>

                          {(assignedMember || t.orders.length > 0) && (
                            <p className="mt-1 truncate text-[11px] text-[#7A7499]">
                              {[
                                assignedMember ? assignedMember.name : null,
                                t.orders.length > 0
                                  ? `${t.orders.length} ${t.orders.length === 1 ? "order" : "orders"}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}

                  {convs.length >= convoLimit && (
                    <div className="p-3 text-center">
                      <button
                        type="button"
                        onClick={() => setConvoLimit((n) => n + 50)}
                        className="text-xs font-semibold text-[#6039F5] hover:underline"
                      >
                        Load older chats
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>

          {/* PANE 2: Active Thread & Composer */}
          <section
            aria-label="Active conversation"
            className={`${
              !showMobileThread ? "hidden md:flex" : "flex"
            } min-h-0 min-w-0 flex-col bg-[#F2F0F8]`}
          >
            {!activeConvo || !activeThread ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-[#6039F5] border border-[#E5E2F5]">
                  <MessageSquare size={24} aria-hidden="true" />
                </div>
                <p className="mt-3 text-base font-bold text-[#16132B]">Select a conversation</p>
                <p className="mt-1 max-w-sm text-sm text-[#524E6E]">
                  Pick a customer on the left or start a new chat to reply across your connected
                  channels.
                </p>
                <Link to="/inbox/new" className="btn btn-primary btn-sm mt-4 gap-1.5">
                  <MessageSquarePlus size={15} aria-hidden="true" />
                  <span>New chat</span>
                </Link>
              </div>
            ) : (
              <>
                <header className="flex h-14 sm:h-16 shrink-0 items-center justify-between gap-2 border-b border-[#E5E2F5] bg-white px-2.5 sm:px-4">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5">
                    <button
                      type="button"
                      aria-label="Back to chats"
                      onClick={closeMobileConversation}
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#16132B] hover:bg-[#F7F6FC] md:hidden"
                    >
                      <ArrowLeft size={20} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setMobileCrmOpen(true)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-[#F7F6FC] xl:cursor-default xl:hover:bg-transparent"
                    >
                      <CustomerAvatar
                        name={activeConvo.customer_name}
                        channel={activeConvo.channel}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <h2 className="truncate text-[15px] sm:text-base font-bold text-[#16132B]">
                          {activeConvo.customer_name}
                          {activeThread.disambiguationTag ? (
                            <span className="ml-1.5 font-mono text-xs font-normal text-[#524E6E]">
                              {activeThread.disambiguationTag}
                            </span>
                          ) : null}
                        </h2>
                        <p className="truncate text-[11px] text-[#524E6E]">
                          <span>{activeConvo.channel}</span>
                          <span aria-hidden="true" className="mx-1 text-[#9B95B8]">
                            ·
                          </span>
                          <span className="tabular-nums">
                            {assignedStaffName
                              ? assignedStaffName
                              : activeStats.avgReplyMin !== null
                                ? `Avg ${formatDurationMinutes(activeStats.avgReplyMin)}`
                                : THREAD_STATUS_LABEL[activeThread.status]}
                          </span>
                        </p>
                      </div>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {/* Mobile & tablet CRM Sheet Trigger */}
                    <button
                      type="button"
                      aria-label={`Customer profile and orders (${activeOrders.length})`}
                      title="Customer info & orders"
                      onClick={() => setMobileCrmOpen(true)}
                      className="relative inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl text-[#16132B] transition-colors hover:bg-[#F7F6FC] xl:hidden"
                    >
                      <ShoppingBag size={18} aria-hidden="true" />
                      {activeOrders.length > 0 && (
                        <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#6039F5] px-1 font-mono text-[9px] font-bold text-white tabular-nums">
                          {activeOrders.length}
                        </span>
                      )}
                    </button>

                    {/* Desktop CRM Panel Collapse/Expand Toggle */}
                    <button
                      type="button"
                      aria-label={crmPanelOpen ? "Hide CRM panel" : "Show CRM panel"}
                      aria-pressed={crmPanelOpen}
                      title={crmPanelOpen ? "Hide CRM & orders" : "Show CRM & orders"}
                      onClick={() => setCrmPanelOpen((v) => !v)}
                      className={`hidden xl:inline-flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                        crmPanelOpen
                          ? "bg-[#F2EEFE] text-[#4C26DC]"
                          : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                      }`}
                    >
                      <PanelRight size={18} aria-hidden="true" />
                    </button>

                    <OptionMenu
                      label="Conversation options"
                      items={[
                        {
                          id: "customer-page",
                          label: `Full customer page (${activeOrders.length})`,
                          icon: <ShoppingBag size={15} />,
                          onSelect: () => {
                            void navigate({
                              to: "/inbox/customer",
                              search: { chat: activeConvo.id },
                            });
                          },
                        },
                        {
                          id: "status-needs",
                          label: "Mark: Needs action",
                          icon: <Clock size={15} />,
                          active: activeThread.status === "needs_action",
                          onSelect: () => {
                            void handleSetThreadStatus("needs_action");
                          },
                        },
                        {
                          id: "status-waiting",
                          label: "Mark: Waiting customer",
                          icon: <Check size={15} />,
                          active: activeThread.status === "waiting_customer",
                          onSelect: () => {
                            void handleSetThreadStatus("waiting_customer");
                          },
                        },
                        {
                          id: "status-handled",
                          label: "Mark: Handled",
                          icon: <CheckCheck size={15} />,
                          active: activeThread.status === "handled",
                          onSelect: () => {
                            void handleSetThreadStatus("handled");
                          },
                        },
                        {
                          id: "ai-draft",
                          label: suggestingAi ? "Drafting reply…" : "Draft AI reply",
                          icon: <Sparkles size={15} />,
                          disabled: suggestingAi,
                          onSelect: () => {
                            void handleGenerateAiDraft();
                          },
                        },
                        {
                          id: "toggle-customer-log",
                          label:
                            composerMode === "customer"
                              ? "Switch to My reply"
                              : "Log customer message manually",
                          icon: <MessageSquare size={15} />,
                          onSelect: () =>
                            setComposerMode((m) => (m === "customer" ? "you" : "customer")),
                        },
                        ...(activeConvo.channel === "Facebook" ||
                        activeConvo.channel === "Instagram"
                          ? [
                              {
                                id: "human-agent",
                                label: "Human Agent reply (7-day)",
                                icon: <ShieldCheck size={15} />,
                                onSelect: () => {
                                  setHumanAgentMessage(draft);
                                  setHumanAgentSheetOpen(true);
                                },
                              },
                            ]
                          : []),
                        ...(activeConvo.channel === "WhatsApp"
                          ? [
                              {
                                id: "wa-template",
                                label: "Send WhatsApp template",
                                icon: <FileText size={15} />,
                                onSelect: () => setWaTemplateModalOpen(true),
                              },
                            ]
                          : []),
                        ...(activeConvo.channel === "Facebook"
                          ? [
                              {
                                id: "utility-update",
                                label: "Send Messenger Utility Update",
                                icon: <FileText size={15} />,
                                onSelect: () => {
                                  setUtilityOrderNum(
                                    activeOrders[0]?.order_number
                                      ? String(activeOrders[0].order_number)
                                      : "",
                                  );
                                  setUtilitySheetOpen(true);
                                },
                              },
                            ]
                          : []),
                      ]}
                    />
                  </div>
                </header>

                {policyRestricted && metaPolicyData?.policy && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E2F5] bg-[#FAF9FE] px-4 py-2 text-xs">
                    <div className="min-w-0 text-[#28234A]">
                      <span className="font-bold text-[#4C26DC]">
                        {metaPolicyData.policy.recommendedMode === "human_agent"
                          ? "7-day Human Agent window"
                          : metaPolicyData.policy.optedOut
                            ? "Customer opted out"
                            : metaPolicyData.policy.recommendedMode === "utility_template"
                              ? "Utility template required"
                              : "Outside 24h window"}
                      </span>
                      <span aria-hidden="true" className="mx-1.5 text-[#9B95B8]">
                        ·
                      </span>
                      <span className="text-[#524E6E]">
                        {metaPolicyData.policy.blockedReason?.message ||
                          "Use approved support options"}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {(activeConvo.channel === "Facebook" ||
                        activeConvo.channel === "Instagram") && (
                        <button
                          type="button"
                          onClick={() => {
                            setHumanAgentMessage(draft);
                            setHumanAgentSheetOpen(true);
                          }}
                          className="min-h-[32px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-[11px] font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                        >
                          Human Agent
                        </button>
                      )}
                      {activeConvo.channel === "Facebook" && (
                        <button
                          type="button"
                          onClick={() => {
                            setUtilityOrderNum(
                              activeOrders[0]?.order_number
                                ? String(activeOrders[0].order_number)
                                : "",
                            );
                            setUtilitySheetOpen(true);
                          }}
                          className="min-h-[32px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-[11px] font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                        >
                          Utility update
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Chronological Message + Whisper Timeline */}
                <div
                  ref={timelineScrollRef}
                  onScroll={handleTimelineScroll}
                  className="flex-1 overflow-y-auto px-3 py-4 sm:px-6 space-y-5"
                >
                  {activeThreadMsgs.length >= threadMsgLimit && (
                    <div className="text-center">
                      <button
                        type="button"
                        onClick={() => setThreadMsgLimit((n) => n + 60)}
                        className="rounded-lg border border-[#E5E2F5] bg-white px-3 py-1.5 text-xs font-semibold text-[#6039F5] hover:bg-[#FAF9FE]"
                      >
                        Load earlier messages
                      </button>
                    </div>
                  )}

                  {activeMsgs.length === 0 && activeWhisperNotes.length === 0 ? (
                    <div className="mx-auto my-10 max-w-xs rounded-2xl border border-[#E5E2F5] bg-white/90 px-4 py-4 text-center text-xs text-[#524E6E]">
                      No messages yet with {activeConvo.customer_name}. Send your first message
                      below.
                    </div>
                  ) : (
                    groupedTimeline.map((group) => (
                      <div key={group.dayKey} className="space-y-2.5">
                        <div className="flex justify-center">
                          <span className="rounded-lg border border-[#E5E2F5]/70 bg-white/85 px-2.5 py-1 text-[11px] font-medium text-[#524E6E]">
                            {group.dayLabel}
                          </span>
                        </div>

                        {group.items.map((entry) => {
                          if (entry.kind === "whisper") {
                            const note = entry.note;
                            return (
                              <div key={note.id} className="flex justify-center">
                                <div className="w-full max-w-[90%] sm:max-w-[75%] rounded-2xl border border-[#E9DFC0] bg-[#FFFDF4] px-3.5 py-2.5 text-xs text-[#4A3B12]">
                                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#7A5E14]">
                                    <span className="inline-flex items-center gap-1.5">
                                      <Lock size={11} aria-hidden="true" />
                                      <span>Whisper note</span>
                                      <span aria-hidden="true" className="opacity-60">
                                        ·
                                      </span>
                                      <span>{note.authorLabel}</span>
                                    </span>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-[10px] tabular-nums opacity-80">
                                        {formatBubbleTime(note.createdAt)}
                                      </span>
                                      <button
                                        type="button"
                                        aria-label="Delete whisper note"
                                        onClick={() => void handleDeleteWhisper(note.id)}
                                        className="rounded p-0.5 text-[#7A5E14] hover:bg-[#F5EBCB]"
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  </div>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#2D240B]">
                                    {note.body}
                                  </p>
                                </div>
                              </div>
                            );
                          }

                          const m = entry.message;
                          const isCust = m.sender === "customer";
                          const parsed = parseInboxMessageBody(m.body);
                          const delivery = !isCust
                            ? activeThread.meta?.messageDeliveries?.[m.id]
                            : undefined;
                          const isFailed = delivery?.status === "failed";

                          return (
                            <div
                              key={m.id}
                              className={`flex flex-col ${isCust ? "items-start" : "items-end"}`}
                            >
                              <div
                                className={`max-w-[84%] sm:max-w-[70%] px-3.5 py-2 text-[14px] leading-relaxed shadow-2xs space-y-2 ${
                                  isCust
                                    ? "rounded-2xl rounded-tl-sm border border-[#E5E2F5] bg-white text-[#16132B]"
                                    : isFailed
                                      ? "rounded-2xl rounded-tr-sm border border-[#FCA5A5] bg-[#5230D8] text-white"
                                      : "rounded-2xl rounded-tr-sm bg-[#6039F5] text-white"
                                }`}
                              >
                                {parsed.media.map((item, idx) =>
                                  item.kind === "image" ? (
                                    <AuthenticatedImage
                                      key={`${m.id}-img-${idx}`}
                                      url={item.url}
                                      alt={item.label}
                                      isSeller={!isCust}
                                      onZoom={(resolved) => setZoomedImageUrl(resolved)}
                                    />
                                  ) : (
                                    <VoiceNotePlayer
                                      key={`${m.id}-aud-${idx}`}
                                      url={item.url}
                                      label={item.label}
                                      isSeller={!isCust}
                                    />
                                  ),
                                )}

                                {parsed.text && (
                                  <p className="whitespace-pre-wrap break-words">{parsed.text}</p>
                                )}

                                <div
                                  className={`flex items-center justify-end gap-1.5 font-mono text-[10px] tabular-nums ${
                                    isCust ? "text-[#7A7499]" : "text-white/85"
                                  }`}
                                >
                                  <span>{formatBubbleTime(m.created_at)}</span>
                                  {!isCust && (
                                    <DeliveryStatusIcon
                                      delivery={
                                        delivery ??
                                        (m.id.startsWith("temp_msg_")
                                          ? { status: "queued" }
                                          : undefined)
                                      }
                                    />
                                  )}
                                </div>
                              </div>

                              {isFailed && delivery && (() => {
                                const code = (delivery.errorCode || "").toLowerCase();
                                const failureLabel =
                                  code === "token_decrypt_failed"
                                    ? "Encryption key issue"
                                    : code.includes("window") || code === "whatsapp_24h_window_closed"
                                      ? "24h window closed"
                                      : code.includes("recipient_unlinked") || code.includes("no_sender")
                                        ? "Recipient not linked"
                                        : code === "public_https_required"
                                          ? "Media URL needed"
                                          : code.includes("advertiser_dm_unsupported")
                                            ? "Advertiser mode"
                                            : delivery.reconnectChannel
                                              ? "Reconnect needed"
                                              : "Send failed";
                                return (
                                  <div className="mt-1 flex max-w-[84%] sm:max-w-[70%] flex-wrap items-center gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-1.5 text-[11px] text-[#991B1B]">
                                    <span className="font-semibold text-[#B42318] whitespace-nowrap">
                                      {failureLabel}
                                    </span>
                                    <span aria-hidden="true" className="text-[#F04438]">
                                      ·
                                    </span>
                                    <span className="min-w-0 flex-1 break-words">
                                      {delivery.errorMessage || "Delivery failed"}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={retryingMsgId === m.id}
                                      onClick={() => void handleRetryMessage(m.id)}
                                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#B42318] px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-[#991B1B] disabled:opacity-60 whitespace-nowrap"
                                    >
                                      <RotateCw
                                        size={11}
                                        className={retryingMsgId === m.id ? "animate-spin" : ""}
                                        aria-hidden="true"
                                      />
                                      <span>{retryingMsgId === m.id ? "Retrying…" : "Retry"}</span>
                                    </button>
                                    {delivery.reconnectChannel && (
                                      <Link
                                        to="/settings"
                                        search={{
                                          tab: "channels",
                                          reconnect: delivery.reconnectChannel,
                                        }}
                                        className="shrink-0 whitespace-nowrap font-semibold text-[#B42318] underline"
                                      >
                                        Fix in Channels
                                      </Link>
                                    )}
                                    {(code.includes("window") || code === "whatsapp_24h_window_closed") &&
                                      activeConvo.channel === "WhatsApp" && (
                                        <button
                                          type="button"
                                          onClick={() => setWaTemplateModalOpen(true)}
                                          className="shrink-0 whitespace-nowrap font-semibold text-[#4C26DC] underline"
                                        >
                                          Send template
                                        </button>
                                      )}
                                  </div>
                                );
                              })()}
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {pendingNewMsgCount > 0 && (
                  <div className="pointer-events-none z-10 -mt-11 mb-2 flex justify-center px-3">
                    <button
                      type="button"
                      onClick={() => scrollToLatest("smooth")}
                      className="pointer-events-auto inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-[#E5E2F5] bg-[#16132B] px-3.5 text-xs font-semibold text-white shadow-md transition-transform duration-150 hover:bg-[#6039F5] motion-reduce:transition-none"
                    >
                      <span className="tabular-nums">
                        {pendingNewMsgCount} new
                      </span>
                      <span aria-hidden="true" className="opacity-60">
                        ·
                      </span>
                      <span>Jump to latest</span>
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                  </div>
                )}

                {/* Suggested AI Reply Approval Card */}
                {activePendingSuggestion && activePendingSuggestion.status === "pending" && (
                  <div className="mx-3 mb-2 rounded-2xl border border-[#F4B63F] bg-[#FFFBEB] p-3.5 sm:mx-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#7A4A00]">
                        <Sparkles size={14} aria-hidden="true" />
                        <span>Suggested reply</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(activePendingSuggestion.draft);
                            setComposerMode("you");
                            void handleDismissSuggestion();
                          }}
                          className="min-h-[32px] rounded-lg border border-[#D9B978] bg-white px-2.5 text-xs font-semibold text-[#5C3D0A]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDismissSuggestion()}
                          className="min-h-[32px] px-2 text-xs font-medium text-[#7A4A00] hover:underline"
                        >
                          Dismiss
                        </button>
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => void handleApproveSuggestion()}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                        >
                          <Check size={13} />
                          <span>Send</span>
                        </button>
                      </div>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm text-[#16132B]">
                      {activePendingSuggestion.draft}
                    </p>
                  </div>
                )}

                {/* Bottom Composer */}
                <div className="shrink-0 border-t border-[#E5E2F5] bg-white px-3 py-2.5 sm:px-5 sm:py-3">
                  {activeConvo.channel === "WhatsApp" &&
                    (waWindowData || latestConvoWaDispatch) && (
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {waWindowData?.cloudApiConfigured ? (
                            waWindowData.consent.withdrawn ? (
                              <span className="font-semibold text-[#B42318]">
                                Customer opted out of WhatsApp messages
                              </span>
                            ) : waWindowData.window.windowOpen ? (
                              <span className="font-medium text-[#15803D] tabular-nums">
                                24h window open · {waWindowData.window.hoursRemaining}h left
                              </span>
                            ) : (
                              <span className="font-semibold text-[#8A5300]">
                                Outside 24h window — approved WhatsApp template required
                              </span>
                            )
                          ) : (
                            <span className="text-[#524E6E]">
                              Easy Link mode · Replies open WhatsApp app (
                              <Link
                                to="/settings"
                                search={{ tab: "channels" }}
                                className="font-semibold text-[#4C26DC] hover:underline"
                              >
                                connect Cloud API
                              </Link>{" "}
                              for automatic two-way Inbox sync)
                            </span>
                          )}
                          {latestConvoWaDispatch && (
                            <span className="inline-flex items-center gap-1.5 text-[#524E6E]">
                              <span aria-hidden="true">·</span>
                              <span>Template {latestConvoWaDispatch.templateName}:</span>
                              <WhatsAppDeliveryStatusLabel
                                status={latestConvoWaDispatch.status}
                                errorMessage={latestConvoWaDispatch.errorMessage}
                              />
                            </span>
                          )}
                        </div>
                        {!waWindowData?.consent.withdrawn && (
                          <button
                            type="button"
                            onClick={() => setWaTemplateModalOpen(true)}
                            className="min-h-[30px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-[11px] font-semibold text-[#4C26DC] hover:bg-[#F2EEFE] whitespace-nowrap shrink-0"
                          >
                            {isWhatsAppCloudRestricted
                              ? "Send WhatsApp template"
                              : "WhatsApp template"}
                          </button>
                        )}
                      </div>
                    )}

                  {replyPermissionError && (
                    <div
                      role="alert"
                      className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <AlertTriangle
                          size={15}
                          className="mt-0.5 shrink-0 text-[#B42318]"
                          aria-hidden="true"
                        />
                        <p className="font-semibold min-w-0">{replyPermissionError.error}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to="/settings"
                          search={{
                            tab: "channels",
                            reconnect: replyPermissionError.channel,
                          }}
                          className="rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 font-semibold text-[#B42318] whitespace-nowrap"
                        >
                          Fix in Settings
                        </Link>
                        <button
                          type="button"
                          aria-label="Dismiss warning"
                          onClick={() => setReplyPermissionError(null)}
                          className="p-1 text-[#991B1B]"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Mode Switcher: Reply vs Whisper Note */}
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label="Composer mode"
                      className="inline-flex rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={composerMode === "you"}
                        onClick={() => setComposerMode("you")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          composerMode === "you"
                            ? "bg-white text-[#16132B] shadow-2xs"
                            : "text-[#524E6E] hover:text-[#16132B]"
                        }`}
                      >
                        Reply to customer
                      </button>
                      <button
                        type="button"
                        aria-pressed={composerMode === "whisper"}
                        onClick={() => setComposerMode("whisper")}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          composerMode === "whisper"
                            ? "bg-[#FFFDF4] text-[#7A5E14] shadow-2xs"
                            : "text-[#524E6E] hover:text-[#16132B]"
                        }`}
                      >
                        <Lock size={10} aria-hidden="true" />
                        <span>Whisper note</span>
                      </button>
                    </div>

                    {composerMode === "customer" && (
                      <button
                        type="button"
                        onClick={() => setComposerMode("you")}
                        className="text-[11px] font-semibold text-[#92400E] hover:underline"
                      >
                        Logging inbound · Switch back
                      </button>
                    )}
                  </div>

                  {composerMode === "you" && (liveDraftWaUrl || lastWaUrl) && (
                    <div className="mb-2 flex items-center justify-between rounded-xl bg-[#ECFDF5] px-3 py-1.5 text-xs text-[#065F46]">
                      <span className="font-medium">Ready to send via WhatsApp app</span>
                      <a
                        href={liveDraftWaUrl || lastWaUrl || "#"}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-disabled={sending}
                        onClick={(e) => {
                          if (sending) {
                            e.preventDefault();
                            return;
                          }
                          if (liveDraftWaUrl && draft.trim()) {
                            void sendMessageBody(draft);
                          }
                        }}
                        className={`inline-flex items-center gap-1 font-bold text-[#047857] hover:underline ${
                          sending ? "pointer-events-none opacity-60" : ""
                        }`}
                      >
                        <span>
                          {sending ? "Sending…" : liveDraftWaUrl ? "Send on WhatsApp" : "Open WhatsApp"}
                        </span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    </div>
                  )}

                  {toolsTrayOpen && (
                    <div className="mb-2.5 grid grid-cols-2 gap-2 rounded-2xl border border-[#E5E2F5] bg-[#FAF9FE] p-2.5 sm:grid-cols-4">
                      <button
                        type="button"
                        disabled={uploadingMedia || recordingAudio}
                        onClick={() => fileInputRef.current?.click()}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:border-[#6039F5]"
                      >
                        <ImageIcon
                          size={16}
                          className="shrink-0 text-[#6039F5]"
                          aria-hidden="true"
                        />
                        <span>{uploadingMedia ? "Uploading…" : "Photo"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setToolsTrayOpen(false);
                          setQuoteSheetOpen(true);
                        }}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:border-[#6039F5]"
                      >
                        <FileText
                          size={16}
                          className="shrink-0 text-[#059669]"
                          aria-hidden="true"
                        />
                        <span>Catalog quote</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setToolsTrayOpen(false);
                          setQuickSheetOpen(true);
                        }}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:border-[#6039F5]"
                      >
                        <Zap size={16} className="shrink-0 text-[#D97706]" aria-hidden="true" />
                        <span>Quick replies</span>
                      </button>

                      <button
                        type="button"
                        disabled={suggestingAi}
                        onClick={() => void handleGenerateAiDraft()}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:border-[#6039F5] disabled:opacity-50"
                      >
                        <Sparkles
                          size={16}
                          className="shrink-0 text-[#6039F5]"
                          aria-hidden="true"
                        />
                        <span>{suggestingAi ? "Drafting…" : "AI draft"}</span>
                      </button>

                      {activeConvo.channel === "WhatsApp" && (
                        <button
                          type="button"
                          onClick={() => {
                            setToolsTrayOpen(false);
                            setWaTemplateModalOpen(true);
                          }}
                          className="flex min-h-[54px] items-center gap-2.5 rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:border-[#6039F5]"
                        >
                          <FileText
                            size={16}
                            className="shrink-0 text-[#15803D]"
                            aria-hidden="true"
                          />
                          <span>WhatsApp template</span>
                        </button>
                      )}
                    </div>
                  )}

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => {
                      void handleImageSelected(e.target.files?.[0] ?? null);
                    }}
                  />

                  <div className="flex items-end gap-2">
                    <button
                      type="button"
                      aria-label={
                        toolsTrayOpen ? "Close attachment tools" : "Open attachment tools"
                      }
                      aria-expanded={toolsTrayOpen}
                      onClick={() => setToolsTrayOpen((v) => !v)}
                      className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border transition-transform ${
                        toolsTrayOpen
                          ? "rotate-45 border-[#16132B] bg-[#16132B] text-white"
                          : "border-[#E5E2F5] bg-[#F7F6FC] text-[#16132B] hover:bg-[#F2EEFE]"
                      }`}
                    >
                      <Plus size={20} aria-hidden="true" />
                    </button>

                    {recordingAudio ? (
                      <div className="flex min-h-[44px] flex-1 items-center justify-between rounded-2xl border border-[#FECACA] bg-[#FEF2F2] px-4">
                        <span className="font-mono text-xs font-semibold text-[#B42318] tabular-nums">
                          Recording voice note · {formatSecondsClock(recordSeconds)}
                        </span>
                        <span className="text-[11px] font-medium text-[#991B1B]">
                          Tap stop to send
                        </span>
                      </div>
                    ) : (
                      <textarea
                        ref={draftTextareaRef}
                        aria-label={composerMode === "whisper" ? "Whisper note" : "Message"}
                        rows={1}
                        disabled={isWhatsAppCloudRestricted && composerMode === "you"}
                        placeholder={
                          composerMode === "whisper"
                            ? "Write an internal whisper note (never sent to customer)…"
                            : isWhatsAppCloudRestricted && composerMode === "you"
                              ? waWindowData?.consent.withdrawn
                                ? "Customer opted out of WhatsApp messages"
                                : "Outside 24h window — use Send WhatsApp template above"
                              : composerMode === "customer"
                                ? `Log what ${activeConvo.customer_name} sent…`
                                : `Message ${activeConvo.customer_name}…`
                        }
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            e.preventDefault();
                            void sendMessageBody(draft);
                          }
                        }}
                        className={`min-h-[44px] flex-1 resize-none rounded-2xl border px-4 py-2.5 text-sm leading-relaxed focus:outline-none disabled:opacity-60 ${
                          composerMode === "whisper"
                            ? "border-[#E9DFC0] bg-[#FFFDF4] text-[#2D240B] placeholder:text-[#7A5E14] focus:border-[#B79438]"
                            : "border-[#DCD7F0] bg-[#F7F6FC] text-[#16132B] placeholder:text-[#524E6E] focus:border-[#6039F5] focus:bg-white"
                        }`}
                      />
                    )}

                    {recordingAudio ? (
                      <button
                        type="button"
                        aria-label="Stop and send voice note"
                        onClick={() => void toggleVoiceRecording()}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#B42318] text-white shadow-xs hover:bg-[#991B1B]"
                      >
                        <Square size={16} aria-hidden="true" />
                      </button>
                    ) : draft.trim().length > 0 ||
                      sending ||
                      uploadingMedia ||
                      composerMode === "whisper" ? (
                      <button
                        type="button"
                        aria-label={
                          composerMode === "whisper" ? "Save whisper note" : "Send message"
                        }
                        disabled={
                          sending ||
                          uploadingMedia ||
                          !draft.trim() ||
                          (isWhatsAppCloudRestricted && composerMode === "you")
                        }
                        onClick={() => void sendMessageBody(draft)}
                        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white shadow-xs transition-colors disabled:opacity-50 ${
                          composerMode === "whisper"
                            ? "bg-[#926912] hover:bg-[#73520C]"
                            : "bg-[#6039F5] hover:bg-[#4C26DC]"
                        }`}
                      >
                        <Send size={18} aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label="Record voice note"
                        disabled={isWhatsAppCloudRestricted && composerMode === "you"}
                        onClick={() => void toggleVoiceRecording()}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#6039F5] text-white shadow-xs transition-colors hover:bg-[#4C26DC] disabled:opacity-50"
                      >
                        <Mic size={19} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>

          {/* PANE 3: Desktop Collapsible CRM & Orders Sidebar */}
          {crmPanelOpen && crmPanelProps && (
            <aside
              aria-label="Customer CRM and orders"
              className="hidden xl:block min-h-0 overflow-y-auto border-l border-[#E5E2F5] bg-[#F7F6FC] p-4"
            >
              <InboxCrmPanel {...crmPanelProps} />
            </aside>
          )}
        </div>
      </div>

      {/* Mobile / Tablet CRM Sheet */}
      {crmPanelProps && (
        <ResponsiveSheet
          open={mobileCrmOpen}
          title={activeConvo?.customer_name || "Customer info"}
          subtitle="Profile, orders, Paystack links & assignments"
          onClose={() => setMobileCrmOpen(false)}
        >
          <InboxCrmPanel {...crmPanelProps} />
        </ResponsiveSheet>
      )}

      {/* Quick Replies Sheet */}
      <ResponsiveSheet
        open={quickSheetOpen}
        title="Quick replies"
        subtitle="Tap a reply to insert it into your message"
        onClose={() => setQuickSheetOpen(false)}
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search
                size={14}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
              />
              <input
                type="search"
                aria-label="Search quick replies"
                placeholder="Search saved replies…"
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                className="w-full min-h-[40px] rounded-xl bg-[#F4F3FA] pl-8 pr-3 text-xs text-[#16132B] focus:outline-none"
              />
            </div>
            <Link
              to="/inbox/quick-replies"
              className="shrink-0 text-xs font-semibold text-[#6039F5] hover:underline"
            >
              Manage
            </Link>
          </div>

          {filteredQuickReplies.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#524E6E]">
              No quick replies found. Tap &ldquo;Manage&rdquo; to add one.
            </p>
          ) : (
            <div className="space-y-2">
              {filteredQuickReplies.map((qr) => (
                <button
                  key={qr.id}
                  type="button"
                  onClick={() => {
                    setDraft((d) => (d ? `${d}\n${qr.body}` : qr.body));
                    setComposerMode("you");
                    setQuickSheetOpen(false);
                  }}
                  className="block w-full rounded-xl border border-[#E5E2F5] bg-white p-3 text-left transition-colors hover:border-[#6039F5] hover:bg-[#FAF9FE]"
                >
                  <p className="text-xs font-bold text-[#6039F5]">{qr.title}</p>
                  <p className="mt-1 text-xs text-[#524E6E] line-clamp-2">{qr.body}</p>
                </button>
              ))}
            </div>
          )}
        </div>
      </ResponsiveSheet>

      {/* Catalog Quote Sheet */}
      <ResponsiveSheet
        open={quoteSheetOpen}
        title="Insert catalog quote"
        subtitle="Build a clean price & delivery quote from your catalog"
        onClose={() => setQuoteSheetOpen(false)}
      >
        {catalogProducts.length === 0 ? (
          <div className="py-6 text-center space-y-3">
            <p className="text-xs text-[#524E6E]">
              Add available items in your Catalog first to insert accurate quotes.
            </p>
            <Link to="/catalog" className="btn btn-primary btn-sm">
              Open Catalog
            </Link>
          </div>
        ) : (
          <div className="space-y-3.5">
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#16132B]">Product</span>
              <select
                aria-label="Catalog product"
                value={quoteProdId || catalogProducts[0]?.id || ""}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setQuoteProdId(nextId);
                  const nextP = catalogProducts.find((p) => p.id === nextId);
                  setQuoteVariantId(nextP?.variants.find((v) => v.available)?.id || "");
                }}
                className="field !min-h-[42px] !text-sm"
              >
                {catalogProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({computePriceRange(p).display})
                  </option>
                ))}
              </select>
            </label>

            {(() => {
              const picked =
                catalogProducts.find((p) => p.id === quoteProdId) || catalogProducts[0];
              const activeVars = picked?.variants.filter((v) => v.available) ?? [];
              if (activeVars.length === 0) return null;
              return (
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-[#16132B]">Variant / Option</span>
                  <select
                    aria-label="Product variant"
                    value={quoteVariantId || activeVars[0]?.id || ""}
                    onChange={(e) => setQuoteVariantId(e.target.value)}
                    className="field !min-h-[42px] !text-sm"
                  >
                    {activeVars.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title} — {naira(v.price)}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })()}

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#16132B]">Quantity</span>
                <input
                  type="number"
                  min={1}
                  aria-label="Quote quantity"
                  value={quoteQty}
                  onChange={(e) => setQuoteQty(e.target.value)}
                  className="field !min-h-[42px] font-mono !text-sm tabular-nums"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#16132B]">Fulfillment</span>
                <select
                  aria-label="Delivery method"
                  value={quoteDeliveryMethod}
                  onChange={(e) => setQuoteDeliveryMethod(e.target.value as "delivery" | "pickup")}
                  className="field !min-h-[42px] !text-sm"
                >
                  <option value="delivery">Delivery</option>
                  <option value="pickup">Store pickup (₦0)</option>
                </select>
              </label>
            </div>

            {quoteDeliveryMethod === "delivery" && catalogDeliveryAreas.length > 0 && (
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#16132B]">Delivery area</span>
                <select
                  aria-label="Delivery area"
                  value={quoteZoneId || catalogDeliveryAreas[0]?.id || ""}
                  onChange={(e) => setQuoteZoneId(e.target.value)}
                  className="field !min-h-[42px] !text-sm"
                >
                  {catalogDeliveryAreas.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.zone} ({naira(d.fee)})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <button
              type="button"
              onClick={() => {
                if (!activeConvo) return;
                const picked =
                  catalogProducts.find((p) => p.id === quoteProdId) || catalogProducts[0];
                if (!picked) return;
                const activeVars = picked.variants.filter((v) => v.available);
                const pickedVar = activeVars.find((v) => v.id === quoteVariantId) || activeVars[0];
                const pickedZone =
                  catalogDeliveryAreas.find((d) => d.id === quoteZoneId) ||
                  catalogDeliveryAreas[0] ||
                  null;
                const text = buildCatalogQuoteText({
                  businessName: profile?.business_name || "Our shop",
                  customerName: activeConvo.customer_name,
                  lines: [
                    {
                      name: picked.name,
                      ...(pickedVar ? { variantTitle: pickedVar.title } : {}),
                      qty: Math.max(1, parseInt(quoteQty, 10) || 1),
                      unitPrice: pickedVar ? pickedVar.price : picked.price,
                    },
                  ],
                  deliveryMethod: quoteDeliveryMethod,
                  deliveryArea: pickedZone,
                  note: picked.quoteNotes,
                });
                setDraft((d) => (d ? `${d}\n\n${text}` : text));
                setComposerMode("you");
                setQuoteSheetOpen(false);
              }}
              className="btn btn-primary w-full"
            >
              Insert quote into message
            </button>
          </div>
        )}
      </ResponsiveSheet>

      {/* Filter Chats by Staff Sheet */}
      <ResponsiveSheet
        open={staffFilterSheetOpen}
        title="Filter chats by staff"
        onClose={() => setStaffFilterSheetOpen(false)}
      >
        <div className="space-y-2">
          {[
            { id: "all", name: "All team", role: "Show every conversation" },
            { id: "unassigned", name: "Unassigned", role: "Not yet assigned" },
            ...staffList,
          ].map((opt) => {
            const active = assigneeFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setAssigneeFilter(opt.id);
                  setStaffFilterSheetOpen(false);
                }}
                className={`flex min-h-[46px] w-full items-center justify-between rounded-xl border px-3.5 text-left ${
                  active
                    ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                    : "border-[#E5E2F5] bg-white text-[#16132B]"
                }`}
              >
                <span>
                  <span className="block text-sm font-semibold">{opt.name}</span>
                  <span className="block text-xs text-[#524E6E]">{opt.role}</span>
                </span>
                {active && <Check size={16} />}
              </button>
            );
          })}
        </div>
      </ResponsiveSheet>

      {/* Human Agent 7-Day Sheet */}
      <ResponsiveSheet
        open={Boolean(humanAgentSheetOpen && activeConvo)}
        title="Human Agent manual reply"
        subtitle={
          activeConvo
            ? `Manual support reply within 7 days for ${activeConvo.customer_name}`
            : undefined
        }
        onClose={() => setHumanAgentSheetOpen(false)}
      >
        <div className="space-y-3.5">
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#16132B]">
              Support reason (logged for Meta audit)
            </span>
            <input
              type="text"
              value={humanAgentReason}
              onChange={(e) => setHumanAgentReason(e.target.value)}
              placeholder="e.g. Order dispatch tracking inquiry"
              className="field"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[#16132B]">Manual support reply</span>
            <textarea
              rows={4}
              value={humanAgentMessage}
              onChange={(e) => setHumanAgentMessage(e.target.value)}
              placeholder="Write a helpful human reply resolving their order or support issue…"
              className="field"
            />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setHumanAgentSheetOpen(false)}
              className="btn btn-ghost btn-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={humanAgentSending}
              onClick={() => void handleSendHumanAgentReply()}
              className="btn btn-primary btn-sm"
            >
              {humanAgentSending ? "Sending…" : "Send Human Agent reply"}
            </button>
          </div>
        </div>
      </ResponsiveSheet>

      {/* Messenger Utility Update Sheet */}
      <ResponsiveSheet
        open={Boolean(utilitySheetOpen && activeConvo)}
        title="Send Messenger Utility Update"
        subtitle={
          activeConvo
            ? `Dispatches a non-promotional UTILITY template to ${activeConvo.customer_name}`
            : undefined
        }
        onClose={() => setUtilitySheetOpen(false)}
      >
        {!utilityWorkspace || utilityWorkspace.templates.length === 0 ? (
          <div className="space-y-3 py-2 text-xs text-[#524E6E]">
            <p>
              No Messenger utility templates saved yet. Create or adopt one in Settings → Message
              templates.
            </p>
            <Link to="/settings" search={{ tab: "templates" }} className="btn btn-primary btn-sm">
              Open template settings
            </Link>
          </div>
        ) : (
          <div className="space-y-3.5">
            {(() => {
              const selectedId = utilityTemplateId || utilityWorkspace.templates[0]?.id || "";
              const selectedTpl = utilityWorkspace.templates.find((t) => t.id === selectedId);
              const elig = selectedTpl
                ? evaluateMessengerUtilityTemplateEligibility({ template: selectedTpl })
                : null;
              return (
                <>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#16132B]">Utility template</span>
                    <select
                      value={selectedId}
                      onChange={(e) => setUtilityTemplateId(e.target.value)}
                      className="field"
                    >
                      {utilityWorkspace.templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} ({tpl.status}
                          {tpl.metaTemplateId ? "" : " · Unverified"})
                        </option>
                      ))}
                    </select>
                  </label>
                  {elig && !elig.eligible && (
                    <p className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B42318]">
                      {elig.reason}
                    </p>
                  )}

                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#16132B]">Order Number</span>
                    <input
                      type="number"
                      value={utilityOrderNum}
                      onChange={(e) => setUtilityOrderNum(e.target.value)}
                      placeholder="1001"
                      className="field font-mono tabular-nums"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#16132B]">
                      Update detail / tracking note
                    </span>
                    <input
                      type="text"
                      value={utilityVarNote}
                      onChange={(e) => setUtilityVarNote(e.target.value)}
                      placeholder="e.g. Rider dispatched from Lekki hub"
                      className="field"
                    />
                  </label>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setUtilitySheetOpen(false)}
                      className="btn btn-ghost btn-sm"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={utilitySending || Boolean(elig && !elig.eligible)}
                      onClick={() => void handleSendUtilityTemplateMessage()}
                      className="btn btn-primary btn-sm"
                    >
                      {utilitySending ? "Sending…" : "Send Utility Update"}
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        )}
      </ResponsiveSheet>

      {/* Full-Size Image Lightbox */}
      {zoomedImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={() => setZoomedImageUrl(null)}
        >
          <button
            type="button"
            aria-label="Close image preview"
            onClick={() => setZoomedImageUrl(null)}
            className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X size={20} />
          </button>
          <img
            src={zoomedImageUrl}
            alt="Full size attachment"
            className="max-h-[88vh] max-w-[92vw] rounded-xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {activeConvo && (
        <WhatsAppTemplateSendModal
          open={waTemplateModalOpen}
          onClose={() => setWaTemplateModalOpen(false)}
          contextSource="inbox"
          contextPurpose={
            activeOrders[0]
              ? /pending|await|unpaid/i.test(activeOrders[0].status)
                ? "payment_nudge"
                : /paid|confirm/i.test(activeOrders[0].status)
                  ? "payment_receipt"
                  : "order_update"
              : "general"
          }
          customerName={activeConvo.customer_name}
          recipientPhone={activePhone}
          customerId={activeThread?.customer?.id}
          customerIdentityId={activeThread?.meta?.customerIdentityId}
          conversationId={activeConvo.id}
          orderNumber={activeOrders[0]?.order_number}
          suggestedDefaults={{
            orderNumber: activeOrders[0]?.order_number,
            amountText: activeOrders[0] ? naira(activeOrders[0].total) : undefined,
            itemsSummary: activeOrders[0]?.items,
            shopName: profile?.business_name || undefined,
          }}
          onSent={async (res) => {
            const { error: msgErr } = await supabase.from("messages").insert({
              conversation_id: activeConvo.id,
              sender: "you",
              body: res.renderedFullText,
            });
            const { error: convoErr } = await supabase
              .from("conversations")
              .update({ mode: "oja", updated_at: new Date().toISOString() })
              .eq("id", activeConvo.id);
            const metaRes = await saveThreadMeta({
              conversationId: activeConvo.id,
              statusLabel: "waiting_customer",
            });
            void refetchWaDispatches();
            void refetchWaWindow();
            refreshAll();
            if (msgErr || convoErr || metaRes.error) {
              say(
                msgErr?.message ||
                  convoErr?.message ||
                  metaRes.error ||
                  "Template sent, but chat history could not be fully updated.",
              );
              return;
            }
            say("Approved WhatsApp template sent.");
          }}
        />
      )}
    </AppShell>
  );
}
