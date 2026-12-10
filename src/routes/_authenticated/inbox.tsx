import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  Plus,
  RefreshCw,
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
import { AuthenticatedImage, VoiceNotePlayer } from "@/components/inbox-media";
import { CustomerAvatar, OptionMenu, ResponsiveSheet } from "@/components/inbox-ui";
import { supabase } from "@/integrations/supabase/client";
import { buildCatalogQuoteText, computePriceRange } from "@/lib/catalog";
import {
  computeResponseStats,
  fileToBase64,
  formatBubbleTime,
  formatDurationMinutes,
  formatRelativeTime,
  formatSecondsClock,
  groupMessagesByDay,
  ORDER_STATUS_LABEL,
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
import { formatIdentityDisambiguationTag } from "@/lib/customer-identity";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import {
  checkWhatsAppWindowStatus,
  fetchCatalogWorkspace,
  fetchInboxWorkspace,
  fetchWhatsAppDispatches,
  reconcilePendingStorefrontItems,
  requestSuggestedReply,
  resolveSuggestedReply,
  saveThreadMeta,
  sendChannelReply,
  sendWhatsAppOrBuildLink,
  uploadInboxMedia,
} from "@/lib/storefront-sync";
import {
  normalizeNigerianWhatsApp,
  parseInboxMessageBody,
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
          "Reply to customers on WhatsApp, Instagram, and Facebook in a fast, WhatsApp-style inbox alongside their orders.",
      },
      { property: "og:title", content: "Inbox · selliboo" },
      {
        property: "og:description",
        content:
          "Reply to customers on WhatsApp, Instagram, and Facebook in a fast, WhatsApp-style inbox alongside their orders.",
      },
    ],
  }),
  component: InboxPage,
});

type FilterTab = "all" | "needs" | "WhatsApp" | "Instagram" | "Facebook" | "TikTok";

function InboxPage() {
  const { chat: routeChatId } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [desktopSelectedId, setDesktopSelectedId] = useState<string>("");

  const [draft, setDraft] = useState("");
  const [composerMode, setComposerMode] = useState<"you" | "customer">("you");
  const [toast, setToast] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [suggestingAi, setSuggestingAi] = useState(false);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);
  const [replyPermissionError, setReplyPermissionError] = useState<{
    channel: "whatsapp" | "instagram" | "facebook";
    error: string;
    missingPermissions?: string[] | undefined;
  } | null>(null);

  // Composer "+" attachment tray + focused sheets
  const [toolsTrayOpen, setToolsTrayOpen] = useState(false);
  const [quickSheetOpen, setQuickSheetOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState("");
  const [quoteSheetOpen, setQuoteSheetOpen] = useState(false);
  const [assignSheetOpen, setAssignSheetOpen] = useState(false);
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
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const draftTextareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  const say = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3200);
  };

  // Queries
  const { data: convs = [], isLoading: convsLoading } = useQuery({
    queryKey: ["conversations"],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select("*")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const { data: allMessages = [] } = useQuery({
    queryKey: ["allInboxMessages"],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("messages")
        .select("id,conversation_id,sender,body,created_at")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const { data: allOrders = [] } = useQuery({
    queryKey: ["orders"],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error } = await supabase.from("customers").select("id,name,phone,notes");
      if (error) throw error;
      return data;
    },
  });

  const { data: workspaceData } = useQuery({
    queryKey: ["inboxWorkspace"],
    refetchInterval: 15000,
    queryFn: fetchInboxWorkspace,
  });

  const { data: catalogData } = useQuery({
    queryKey: ["catalogWorkspace"],
    refetchInterval: 30000,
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

  const msgsByConvo = useMemo(() => {
    const map = new Map<string, typeof allMessages>();
    for (const m of allMessages) {
      const list = map.get(m.conversation_id) ?? [];
      list.push(m);
      map.set(m.conversation_id, list);
    }
    return map;
  }, [allMessages]);

  const customerByLowerName = useMemo(() => {
    const map = new Map<string, (typeof customers)[number]>();
    for (const c of customers) {
      map.set(c.name.trim().toLowerCase(), c);
    }
    return map;
  }, [customers]);

  const ordersByLowerName = useMemo(() => {
    const map = new Map<string, typeof allOrders>();
    for (const o of allOrders) {
      const key = o.customer_name.trim().toLowerCase();
      const list = map.get(key) ?? [];
      list.push(o);
      map.set(key, list);
    }
    return map;
  }, [allOrders]);

  const staffList: InboxStaffMember[] = useMemo(() => workspace?.staff ?? [], [workspace?.staff]);
  const quickReplies: InboxQuickReply[] = useMemo(
    () => workspace?.quickReplies ?? [],
    [workspace?.quickReplies],
  );

  // Enrich + sort conversations strictly by Needs Action first, then Waiting customer, then Handled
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
        const threadMsgs = msgsByConvo.get(c.id) ?? [];
        const lastMsg = threadMsgs[threadMsgs.length - 1];
        const cust = customerByLowerName.get(c.customer_name.trim().toLowerCase());
        const custOrders = ordersByLowerName.get(c.customer_name.trim().toLowerCase()) ?? [];
        const stats = computeResponseStats(threadMsgs);
        const dupKey = `${c.channel.toLowerCase()}:${c.customer_name.trim().toLowerCase()}`;
        const hasDuplicateName = (nameCounts.get(dupKey) ?? 0) > 1;
        const disambiguationTag = hasDuplicateName
          ? formatIdentityDisambiguationTag(meta?.externalCustomerId, meta?.customerHandle)
          : "";
        return {
          convo: c,
          meta,
          status,
          threadMsgs,
          lastMsg,
          customer: cust,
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
  }, [convs, workspace, msgsByConvo, customerByLowerName, ordersByLowerName]);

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
      const inMsgs = t.threadMsgs.some((m) => m.body.toLowerCase().includes(q));
      const inOrders = t.orders.some(
        (o) => String(o.order_number).includes(q) || o.items.toLowerCase().includes(q),
      );
      return inName || inPhone || inChannel || inMsgs || inOrders;
    });
  }, [enrichedThreads, filterTab, assigneeFilter, searchQuery]);

  // On mobile (< md), chat pane opens ONLY when routeChatId is present in URL (?chat=<id>).
  // On desktop/tablet (md+), fall back cleanly to desktopSelectedId or top thread so the workspace feels ready.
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
  const activeMsgs = useMemo(() => activeThread?.threadMsgs ?? [], [activeThread?.threadMsgs]);
  const groupedDays = useMemo(() => groupMessagesByDay(activeMsgs), [activeMsgs]);
  const activePhone = activeThread?.customer?.phone || "";
  const activeWaDigits = normalizeNigerianWhatsApp(activePhone);
  const activeOrders = activeThread?.orders ?? [];
  const activePendingSuggestion = activeConvo
    ? workspace?.pendingSuggestions[activeConvo.id]
    : undefined;

  const activeConvoId = activeConvo?.id ?? null;

  const lastCustomerMsgAt = useMemo(() => {
    const custMsgs = activeMsgs.filter((m) => m.sender === "customer");
    return custMsgs.length > 0 ? custMsgs[custMsgs.length - 1]?.created_at : undefined;
  }, [activeMsgs]);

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
    refetchInterval: 20000,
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
    refetchInterval: 20000,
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

  // Reset transient per-thread state & scroll feed to bottom when switching chats or messages arrive
  useEffect(() => {
    setLastWaUrl(null);
    setReplyPermissionError(null);
    setToolsTrayOpen(false);
  }, [activeConvoId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeConvoId, activeMsgs.length]);

  useEffect(() => {
    const el = draftTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxHeight = Math.max(260, Math.floor(window.innerHeight * 0.6));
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

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ["conversations"] });
    void qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
    void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void qc.invalidateQueries({ queryKey: ["customerPhones"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
  };

  function openConversation(convoId: string) {
    setDesktopSelectedId(convoId);
    void navigate({ to: "/inbox", search: { chat: convoId } });
  }

  function closeMobileConversation() {
    void navigate({ to: "/inbox", search: {} });
  }

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const count = await reconcilePendingStorefrontItems();
      refreshAll();
      say(count > 0 ? `Synced ${count} new update${count > 1 ? "s" : ""}` : "Inbox up to date");
    } catch {
      say("Could not sync right now");
    } finally {
      setSyncing(false);
    }
  }

  async function handleSetThreadStatus(nextStatus: ThreadStatusLabel) {
    if (!activeConvo) return;
    const dbMode = nextStatus === "needs_action" ? "you" : "oja";
    await supabase.from("conversations").update({ mode: dbMode }).eq("id", activeConvo.id);
    await saveThreadMeta({ conversationId: activeConvo.id, statusLabel: nextStatus });
    refreshAll();
    say(`Marked as ${THREAD_STATUS_LABEL[nextStatus]}`);
  }

  async function handleAssignStaff(assignedToId: string) {
    if (!activeConvo) return;
    await saveThreadMeta({ conversationId: activeConvo.id, assignedToId });
    refreshAll();
    const staffNameFound = staffList.find((s) => s.id === assignedToId)?.name;
    say(staffNameFound ? `Assigned to ${staffNameFound}` : "Conversation unassigned");
    setAssignSheetOpen(false);
  }

  async function sendMessageBody(
    messageBody: string,
    modeOverride?: "you" | "customer",
    plainTextForExternal?: string,
  ) {
    if (!activeConvo) return;
    const trimmed = messageBody.trim();
    if (!trimmed) {
      say("Type a message or attach media first");
      return;
    }

    const activeSender = modeOverride ?? composerMode;
    if (
      activeSender === "you" &&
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

    setSending(true);
    try {
      const textToSend = (plainTextForExternal ?? trimmed).trim();
      setReplyPermissionError(null);

      if (
        activeSender === "you" &&
        activeConvo.channel === "WhatsApp" &&
        activePhone &&
        textToSend
      ) {
        const waRes = await sendWhatsAppOrBuildLink({
          customerName: activeConvo.customer_name,
          customerPhone: activePhone,
          message: textToSend,
          conversationId: activeConvo.id,
          ...(activeThread?.customer?.id ? { customerId: activeThread.customer.id } : {}),
          ...(activeThread?.meta?.customerIdentityId
            ? { customerIdentityId: activeThread.meta.customerIdentityId }
            : {}),
        });
        if (waRes.code === "WHATSAPP_24H_WINDOW_CLOSED") {
          void refetchWaWindow();
          setLastWaUrl(null);
          say(waRes.error || "24h window closed — send an approved WhatsApp template.");
          setWaTemplateModalOpen(true);
          return;
        }
        if (waRes.code === "WHATSAPP_CONSENT_WITHDRAWN") {
          void refetchWaWindow();
          setLastWaUrl(null);
          say(waRes.error || "Customer opted out of WhatsApp messages.");
          return;
        }
        if (waRes.error && waRes.reconnectUrl) {
          setReplyPermissionError({
            channel: "whatsapp",
            error: waRes.error,
            missingPermissions: waRes.missingPermissions,
          });
          setLastWaUrl(null);
          say(waRes.error);
          return;
        }

        const { error: msgInsertErr } = await supabase.from("messages").insert({
          conversation_id: activeConvo.id,
          sender: activeSender,
          body: trimmed,
        });
        if (msgInsertErr) {
          say("Could not save: " + msgInsertErr.message);
          return;
        }
        await supabase
          .from("conversations")
          .update({ mode: "oja", updated_at: new Date().toISOString() })
          .eq("id", activeConvo.id);
        await saveThreadMeta({ conversationId: activeConvo.id, statusLabel: "waiting_customer" });
        setDraft("");
        refreshAll();
        void refetchWaWindow();
        if (waRes.data?.sentViaCloudApi) {
          setLastWaUrl(null);
          say("Sent on WhatsApp");
        } else {
          setLastWaUrl(waRes.data?.whatsappUrl ?? null);
          say(
            waRes.data?.cloudApiError
              ? "Saved. Tap Open WhatsApp to send."
              : "Saved — tap Open WhatsApp to send.",
          );
        }
        return;
      }

      const { error } = await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: activeSender,
        body: trimmed,
      });
      if (error) {
        say("Could not save: " + error.message);
        return;
      }

      const nextStatus: ThreadStatusLabel =
        activeSender === "customer" ? "needs_action" : "waiting_customer";
      await supabase
        .from("conversations")
        .update({
          mode: activeSender === "customer" ? "you" : "oja",
          updated_at: new Date().toISOString(),
        })
        .eq("id", activeConvo.id);
      await saveThreadMeta({ conversationId: activeConvo.id, statusLabel: nextStatus });

      if (
        activeSender === "you" &&
        (activeConvo.channel === "Instagram" ||
          activeConvo.channel === "Facebook" ||
          activeConvo.channel === "TikTok")
      ) {
        const res = await sendChannelReply({
          channel: activeConvo.channel,
          customerName: activeConvo.customer_name,
          conversationId: activeConvo.id,
          ...(activeThread?.meta?.customerIdentityId
            ? { customerIdentityId: activeThread.meta.customerIdentityId }
            : {}),
          message: textToSend,
        });
        setDraft("");
        setLastWaUrl(null);
        refreshAll();
        if (!res.delivered && (res.error || res.reconnectUrl)) {
          if (activeConvo.channel === "Instagram" || activeConvo.channel === "Facebook") {
            const permCh = activeConvo.channel === "Instagram" ? "instagram" : "facebook";
            setReplyPermissionError({
              channel: permCh,
              error: res.error || `${activeConvo.channel} messaging permission needs attention.`,
              missingPermissions: res.missingPermissions,
            });
          }
          say(res.error || "Could not deliver reply automatically.");
        } else {
          say(res.delivered ? `Sent on ${activeConvo.channel}` : res.reason || "Reply saved");
        }
        return;
      }

      setDraft("");
      setLastWaUrl(null);
      refreshAll();
      void refetchWaWindow();
      say("Message saved");
    } finally {
      setSending(false);
    }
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
      const caption = draft.trim();
      const fullBody = caption ? `${uploaded.token}\n${caption}` : uploaded.token;
      await sendMessageBody(fullBody, composerMode, caption || "[Image attached in selliboo]");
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
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/mp4")
          ? "audio/mp4"
          : "audio/ogg";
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
            await sendMessageBody(uploaded.token, composerMode, "[Voice note]");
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
      await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: `[Human Agent] ${humanAgentMessage.trim()}`,
      });
      setHumanAgentSheetOpen(false);
      setHumanAgentMessage("");
      void refetchPolicy();
      refreshAll();
      say(
        res.data?.delivered
          ? `Human Agent reply sent on ${activeConvo.channel}`
          : res.data?.reason || "Human Agent reply logged.",
      );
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
      await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: `[Messenger Utility] Accepted by Meta (${res.data.providerMessageId || "pending receipt"}) for #${orderNum ?? "1001"}`,
      });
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
    activeWaDigits && draft.trim()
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

        {/* Responsive WhatsApp-style Split Workspace: Fullscreen mobile Chats OR Chat Thread, 2-Pane Desktop */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[330px_1fr] lg:grid-cols-[360px_1fr]">
          {/* VIEW 1: Dedicated Chats List */}
          <section
            aria-label="Chats"
            className={`${
              showMobileThread ? "hidden md:flex" : "flex"
            } min-h-0 flex-col border-r border-[#E5E2F5] bg-white`}
          >
            {/* Clean WhatsApp-style Chats Header */}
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

            {/* Search & Compact Channel Filter */}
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
                    ["TikTok", "TikTok"],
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

            {/* Thread List */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#F5F3FB]">
              {convsLoading ? (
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
              ) : filteredThreads.length === 0 ? (
                <Empty>
                  {searchQuery
                    ? "No chats match that search."
                    : "No chats here yet. Tap the new chat icon above or connect a channel in Settings."}
                </Empty>
              ) : (
                filteredThreads.map((t) => {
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
                  const previewPrefix = t.lastMsg && t.lastMsg.sender !== "customer" ? "You: " : "";
                  const assignedMember = t.meta?.assignedToId
                    ? staffList.find((s) => s.id === t.meta?.assignedToId)
                    : undefined;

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
                          <span className="truncate text-[15px] font-semibold text-[#16132B]">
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
                              t.status === "needs_action"
                                ? "font-medium text-[#16132B]"
                                : "text-[#524E6E]"
                            }`}
                          >
                            {previewPrefix}
                            {basePreview}
                          </p>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {t.status === "needs_action" ? (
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
                })
              )}
            </div>
          </section>

          {/* VIEW 2: Dedicated WhatsApp-Style Chat Thread */}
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
                  Pick a customer on the left or start a new chat to reply on WhatsApp, Instagram,
                  or Facebook.
                </p>
                <Link to="/inbox/new" className="btn btn-primary btn-sm mt-4 gap-1.5">
                  <MessageSquarePlus size={15} aria-hidden="true" />
                  <span>New chat</span>
                </Link>
              </div>
            ) : (
              <>
                {/* WhatsApp-Style Chat Header: Back + Clickable Contact Info + Orders Icon + Option Menu */}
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

                    <Link
                      to="/inbox/customer"
                      search={{ chat: activeConvo.id }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-[#F7F6FC] no-underline"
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
                          <span>
                            {assignedStaffName
                              ? assignedStaffName
                              : activeThread.stats.avgReplyMin !== null
                                ? `Avg ${formatDurationMinutes(activeThread.stats.avgReplyMin)}`
                                : "Tap for contact & orders"}
                          </span>
                        </p>
                      </div>
                    </Link>
                  </div>

                  {/* Minimal Header Icons + Option Menu */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Link
                      to="/inbox/customer"
                      search={{ chat: activeConvo.id }}
                      aria-label={`Customer profile and orders (${activeOrders.length})`}
                      title="Customer info & orders"
                      className="relative inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl text-[#16132B] transition-colors hover:bg-[#F7F6FC]"
                    >
                      <ShoppingBag size={18} aria-hidden="true" />
                      {activeOrders.length > 0 && (
                        <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#6039F5] px-1 font-mono text-[9px] font-bold text-white tabular-nums">
                          {activeOrders.length}
                        </span>
                      )}
                    </Link>

                    <OptionMenu
                      label="Conversation options"
                      items={[
                        {
                          id: "customer-info",
                          label: `Customer info & orders (${activeOrders.length})`,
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
                          id: "assign-staff",
                          label: assignedStaffName
                            ? `Assigned: ${assignedStaffName}`
                            : "Assign to staff",
                          icon: <Users size={15} />,
                          onSelect: () => setAssignSheetOpen(true),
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
                          id: "toggle-mode",
                          label:
                            composerMode === "you" ? "Log customer message" : "Switch to My reply",
                          icon: <MessageSquare size={15} />,
                          onSelect: () =>
                            setComposerMode((m) => (m === "you" ? "customer" : "you")),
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

                {/* Contextual Meta Policy Strip (only appears when restricted or outside 24h window) */}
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

                {/* WhatsApp-Style Message Feed */}
                <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6 space-y-5">
                  {activeMsgs.length === 0 ? (
                    <div className="mx-auto my-10 max-w-xs rounded-2xl bg-white/90 px-4 py-4 text-center text-xs text-[#524E6E] border border-[#E5E2F5]">
                      No messages yet with {activeConvo.customer_name}. Send your first message
                      below.
                    </div>
                  ) : (
                    groupedDays.map((group) => (
                      <div key={group.dayKey} className="space-y-2.5">
                        <div className="flex justify-center">
                          <span className="rounded-lg bg-white/85 px-2.5 py-1 text-[11px] font-medium text-[#524E6E] border border-[#E5E2F5]/70">
                            {group.dayLabel}
                          </span>
                        </div>

                        {group.items.map((m) => {
                          const isCust = m.sender === "customer";
                          const parsed = parseInboxMessageBody(m.body);
                          return (
                            <div
                              key={m.id}
                              className={`flex ${isCust ? "justify-start" : "justify-end"}`}
                            >
                              <div
                                className={`max-w-[84%] sm:max-w-[70%] px-3.5 py-2 text-[14px] leading-relaxed shadow-2xs space-y-2 ${
                                  isCust
                                    ? "rounded-2xl rounded-tl-sm border border-[#E5E2F5] bg-white text-[#16132B]"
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
                                  className={`flex items-center justify-end gap-1 font-mono text-[10px] tabular-nums ${
                                    isCust ? "text-[#7A7499]" : "text-white/80"
                                  }`}
                                >
                                  <span>{formatBubbleTime(m.created_at)}</span>
                                  {!isCust && <CheckCheck size={12} aria-hidden="true" />}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </div>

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

                {/* WhatsApp-Simple Bottom Composer */}
                <div className="shrink-0 border-t border-[#E5E2F5] bg-white px-3 py-2.5 sm:px-5 sm:py-3">
                  {activeConvo.channel === "WhatsApp" &&
                    (waWindowData || latestConvoWaDispatch) && (
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] px-3 py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {waWindowData?.cloudApiConfigured ? (
                            waWindowData.consent.withdrawn ? (
                              <span className="font-semibold text-[#B42318]">
                                Customer opted out of WhatsApp messages (consent withdrawn)
                              </span>
                            ) : waWindowData.window.windowOpen ? (
                              <span className="font-medium text-[#15803D] tabular-nums">
                                24h customer-service window open ·{" "}
                                {waWindowData.window.hoursRemaining}h remaining
                              </span>
                            ) : (
                              <span className="font-semibold text-[#8A5300]">
                                Outside 24h window — approved WhatsApp template required
                              </span>
                            )
                          ) : null}
                          {latestConvoWaDispatch && (
                            <span className="inline-flex items-center gap-1.5 text-[#524E6E]">
                              {waWindowData?.cloudApiConfigured ? (
                                <span aria-hidden="true">·</span>
                              ) : null}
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
                        <div className="min-w-0">
                          <p className="font-semibold">{replyPermissionError.error}</p>
                          {replyPermissionError.missingPermissions &&
                            replyPermissionError.missingPermissions.length > 0 && (
                              <p className="mt-0.5 font-mono text-[11px]">
                                Missing: {replyPermissionError.missingPermissions.join(", ")}
                              </p>
                            )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Link
                          to="/settings"
                          search={{
                            tab: "channels",
                            permissions: replyPermissionError.channel,
                            reconnect: replyPermissionError.channel,
                          }}
                          className="rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 font-semibold text-[#B42318] whitespace-nowrap"
                        >
                          Fix in Settings
                        </Link>
                        <button
                          type="button"
                          aria-label="Dismiss permission warning"
                          onClick={() => setReplyPermissionError(null)}
                          className="p-1 text-[#991B1B]"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}

                  {composerMode === "customer" && (
                    <div className="mb-2 flex items-center justify-between rounded-xl bg-[#FFFBEB] px-3 py-1.5 text-xs text-[#7A4A00]">
                      <span className="font-semibold">
                        Logging what {activeConvo.customer_name} sent
                      </span>
                      <button
                        type="button"
                        onClick={() => setComposerMode("you")}
                        className="font-bold underline"
                      >
                        Switch to My reply
                      </button>
                    </div>
                  )}

                  {composerMode === "you" && (liveDraftWaUrl || lastWaUrl) && (
                    <div className="mb-2 flex items-center justify-between rounded-xl bg-[#ECFDF5] px-3 py-1.5 text-xs text-[#065F46]">
                      <span className="font-medium">Ready to send via WhatsApp app</span>
                      <a
                        href={liveDraftWaUrl || lastWaUrl || "#"}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          if (liveDraftWaUrl && draft.trim()) {
                            void sendMessageBody(draft);
                          }
                        }}
                        className="inline-flex items-center gap-1 font-bold text-[#047857] hover:underline"
                      >
                        <span>{liveDraftWaUrl ? "Send on WhatsApp" : "Open WhatsApp"}</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    </div>
                  )}

                  {/* Clean "+" Attachment & Tools Popover Grid */}
                  {toolsTrayOpen && (
                    <div className="mb-2.5 grid grid-cols-2 gap-2 rounded-2xl border border-[#E5E2F5] bg-[#FAF9FE] p-2.5 sm:grid-cols-4">
                      <button
                        type="button"
                        disabled={uploadingMedia || recordingAudio}
                        onClick={() => fileInputRef.current?.click()}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] border border-[#E5E2F5] hover:border-[#6039F5]"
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
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] border border-[#E5E2F5] hover:border-[#6039F5]"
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
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] border border-[#E5E2F5] hover:border-[#6039F5]"
                      >
                        <Zap size={16} className="shrink-0 text-[#D97706]" aria-hidden="true" />
                        <span>Quick replies</span>
                      </button>

                      <button
                        type="button"
                        disabled={suggestingAi}
                        onClick={() => void handleGenerateAiDraft()}
                        className="flex min-h-[54px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] border border-[#E5E2F5] hover:border-[#6039F5] disabled:opacity-50"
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
                          className="flex min-h-[54px] items-center gap-2.5 rounded-xl bg-white px-3 py-2 text-left text-xs font-semibold text-[#16132B] border border-[#E5E2F5] hover:border-[#6039F5]"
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
                        aria-label="Message"
                        rows={1}
                        disabled={isWhatsAppCloudRestricted && composerMode === "you"}
                        placeholder={
                          isWhatsAppCloudRestricted && composerMode === "you"
                            ? waWindowData?.consent.withdrawn
                              ? "Customer opted out of WhatsApp messages"
                              : "Outside 24h window — use Send WhatsApp template above"
                            : composerMode === "you"
                              ? `Message ${activeConvo.customer_name}…`
                              : `Log what ${activeConvo.customer_name} sent…`
                        }
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            e.preventDefault();
                            void sendMessageBody(draft);
                          }
                        }}
                        className="min-h-[44px] flex-1 resize-none rounded-2xl border border-[#DCD7F0] bg-[#F7F6FC] px-4 py-2.5 text-sm leading-relaxed text-[#16132B] placeholder:text-[#524E6E] focus:border-[#6039F5] focus:bg-white focus:outline-none disabled:opacity-60"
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
                    ) : draft.trim().length > 0 || sending || uploadingMedia ? (
                      <button
                        type="button"
                        aria-label="Send message"
                        disabled={
                          sending ||
                          uploadingMedia ||
                          (isWhatsAppCloudRestricted && composerMode === "you")
                        }
                        onClick={() => void sendMessageBody(draft)}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#6039F5] text-white shadow-xs transition-colors hover:bg-[#4C26DC] disabled:opacity-60"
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
        </div>
      </div>

      {/* Focused Bottom Sheets & Dialogs */}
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

      <ResponsiveSheet
        open={assignSheetOpen}
        title="Assign conversation"
        subtitle={activeConvo ? `Choose who handles ${activeConvo.customer_name}` : undefined}
        onClose={() => setAssignSheetOpen(false)}
      >
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void handleAssignStaff("")}
            className={`flex min-h-[46px] w-full items-center justify-between rounded-xl border px-3.5 text-sm font-medium ${
              !activeThread?.meta?.assignedToId
                ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                : "border-[#E5E2F5] bg-white text-[#16132B]"
            }`}
          >
            <span>Unassigned</span>
            {!activeThread?.meta?.assignedToId && <Check size={16} />}
          </button>

          {staffList.map((st) => {
            const active = activeThread?.meta?.assignedToId === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => void handleAssignStaff(st.id)}
                className={`flex min-h-[48px] w-full items-center justify-between rounded-xl border px-3.5 text-left ${
                  active
                    ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                    : "border-[#E5E2F5] bg-white text-[#16132B]"
                }`}
              >
                <span>
                  <span className="block text-sm font-semibold">{st.name}</span>
                  <span className="block text-xs text-[#524E6E]">{st.role}</span>
                </span>
                {active && <Check size={16} />}
              </button>
            );
          })}

          <div className="pt-2 text-center">
            <Link
              to="/inbox/team"
              className="inline-flex min-h-[38px] items-center gap-1.5 text-xs font-semibold text-[#6039F5] hover:underline"
            >
              <Users size={14} aria-hidden="true" />
              <span>Manage team members</span>
            </Link>
          </div>
        </div>
      </ResponsiveSheet>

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

      <ResponsiveSheet
        open={Boolean(humanAgentSheetOpen && activeConvo)}
        title="Human Agent manual reply"
        subtitle={
          activeConvo
            ? `Manual support reply within 7 days for ${activeConvo.customer_name} (no AI or automated broadcasts)`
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
          contextPurpose="general"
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
            await supabase.from("messages").insert({
              conversation_id: activeConvo.id,
              sender: "you",
              body: res.renderedFullText,
            });
            await supabase
              .from("conversations")
              .update({ mode: "oja", updated_at: new Date().toISOString() })
              .eq("id", activeConvo.id);
            await saveThreadMeta({
              conversationId: activeConvo.id,
              statusLabel: "waiting_customer",
            });
            void refetchWaDispatches();
            void refetchWaWindow();
            refreshAll();
            say("Approved WhatsApp template sent.");
          }}
        />
      )}
    </AppShell>
  );
}
