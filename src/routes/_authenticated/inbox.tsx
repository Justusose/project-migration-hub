import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  Clock,
  CreditCard,
  FileText,
  Image as ImageIcon,
  Lock,
  Mic,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  Users,
  X,
  Zap,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { AuthenticatedImage, VoiceNotePlayer } from "@/components/inbox-media";
import {
  isPaidRevenueStatus,
  normalizeNigerianWhatsApp,
  parseInboxMessageBody,
  type InboxQuickReply,
  type InboxStaffMember,
  type ThreadStatusLabel,
} from "@/lib/storefront-types";
import {
  fetchCatalogWorkspace,
  fetchInboxWorkspace,
  reconcilePendingStorefrontItems,
  requestSuggestedReply,
  resolveSuggestedReply,
  saveQuickReplies,
  saveStaffTeam,
  saveThreadMeta,
  sendChannelReply,
  sendWhatsAppOrBuildLink,
  uploadInboxMedia,
} from "@/lib/storefront-sync";
import {
  fetchConversationPolicy,
  fetchScopedContactProfile,
  fetchUtilityTemplatesWorkspace,
  sendHumanAgentReplyClient,
  sendUtilityTemplateClient,
} from "@/lib/meta-sync";
import { buildCatalogQuoteText, computePriceRange } from "@/lib/catalog";

export const Route = createFileRoute("/_authenticated/inbox")({
  head: () => ({
    meta: [
      { title: "Inbox · selliboo" },
      {
        name: "description",
        content:
          "Reply to customers on WhatsApp, Instagram, and Facebook in one place alongside their orders.",
      },
      { property: "og:title", content: "Inbox · selliboo" },
      {
        property: "og:description",
        content:
          "Reply to customers on WhatsApp, Instagram, and Facebook in one place alongside their orders.",
      },
    ],
  }),
  component: InboxPage,
});

function formatRelativeTime(iso: string): string {
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function formatDurationMinutes(min: number | null): string {
  if (min === null || !Number.isFinite(min)) return "—";
  if (min < 1) return "<1m";
  if (min < 60) return `${Math.round(min)}m`;
  const h = Math.floor(min / 60);
  const rem = Math.round(min % 60);
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

function computeResponseStats(msgs: Array<{ sender: string; created_at: string }>): {
  firstReplyMin: number | null;
  avgReplyMin: number | null;
  waitingMin: number | null;
} {
  if (msgs.length === 0) {
    return { firstReplyMin: null, avgReplyMin: null, waitingMin: null };
  }
  const replyDelays: number[] = [];
  let pendingCustomerAt: number | null = null;

  for (const m of msgs) {
    const ts = new Date(m.created_at).getTime();
    if (m.sender === "customer") {
      if (pendingCustomerAt === null) pendingCustomerAt = ts;
    } else {
      if (pendingCustomerAt !== null && ts >= pendingCustomerAt) {
        replyDelays.push((ts - pendingCustomerAt) / 60_000);
        pendingCustomerAt = null;
      }
    }
  }

  const waitingMin =
    pendingCustomerAt !== null ? Math.max(0, (Date.now() - pendingCustomerAt) / 60_000) : null;
  const firstReplyMin = replyDelays.length > 0 ? (replyDelays[0] ?? null) : null;
  const avgReplyMin =
    replyDelays.length > 0 ? replyDelays.reduce((sum, n) => sum + n, 0) / replyDelays.length : null;

  return { firstReplyMin, avgReplyMin, waitingMin };
}

function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

const ORDER_STATUS_LABEL: Record<string, string> = {
  awaiting: "Awaiting payment",
  paid: "Paid",
  delivery: "In delivery",
  delivered: "Delivered",
};

const THREAD_STATUS_LABEL: Record<ThreadStatusLabel, string> = {
  needs_action: "Needs action",
  waiting_customer: "Waiting customer",
  handled: "Handled",
};

function InboxPage() {
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const [filterTab, setFilterTab] = useState<
    "all" | "needs" | "WhatsApp" | "Instagram" | "Facebook" | "TikTok"
  >("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>("");
  const [mobilePane, setMobilePane] = useState<"list" | "chat">("list");
  const [mobileOrderDrawerOpen, setMobileOrderDrawerOpen] = useState(false);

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

  // Media recording & upload state
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [recordingAudio, setRecordingAudio] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline customer WhatsApp save
  const [phoneInput, setPhoneInput] = useState("");
  const [editingPhone, setEditingPhone] = useState(false);

  // Internal note local buffer per active thread
  const [noteBuffer, setNoteBuffer] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Quick replies drawer/modal
  const [quickPanelOpen, setQuickPanelOpen] = useState(false);
  const [qrTitle, setQrTitle] = useState("");
  const [qrBody, setQrBody] = useState("");

  // Catalog Quote builder drawer
  const [quotePanelOpen, setQuotePanelOpen] = useState(false);
  const [quoteProdId, setQuoteProdId] = useState("");
  const [quoteVariantId, setQuoteVariantId] = useState("");
  const [quoteQty, setQuoteQty] = useState("1");
  const [quoteDeliveryMethod, setQuoteDeliveryMethod] = useState<"delivery" | "pickup">("delivery");
  const [quoteZoneId, setQuoteZoneId] = useState("");

  // New conversation modal
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newChannel, setNewChannel] = useState("WhatsApp");
  const [newFirstMsg, setNewFirstMsg] = useState("");

  // Order builder inside right-hand card
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [orderProdId, setOrderProdId] = useState("");
  const [orderQty, setOrderQty] = useState("1");
  const [sendingPayLinkOrderId, setSendingPayLinkOrderId] = useState<string | null>(null);

  // Team management modal (P3)
  const [teamModalOpen, setTeamModalOpen] = useState(false);
  const [staffName, setStaffName] = useState("");
  const [staffRole, setStaffRole] = useState("Sales rep");

  // Meta M02 & M05: Human Agent + Messenger Utility Template modals
  const [humanAgentModalOpen, setHumanAgentModalOpen] = useState(false);
  const [humanAgentReason, setHumanAgentReason] = useState("Order dispatch & delivery support");
  const [humanAgentMessage, setHumanAgentMessage] = useState("");
  const [humanAgentSending, setHumanAgentSending] = useState(false);

  const [utilitySendOpen, setUtilitySendOpen] = useState(false);
  const [utilityTemplateId, setUtilityTemplateId] = useState("");
  const [utilityOrderNum, setUtilityOrderNum] = useState("");
  const [utilityVarNote, setUtilityVarNote] = useState("");
  const [utilitySending, setUtilitySending] = useState(false);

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

  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("created_at");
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
  const channelsStatus = workspaceData?.channels;
  const catalogProducts = useMemo(
    () => (catalogData?.products ?? []).filter((p) => p.available),
    [catalogData?.products],
  );
  const catalogDeliveryAreas = useMemo(
    () => catalogData?.deliveryAreas ?? [],
    [catalogData?.deliveryAreas],
  );

  // Derived message lookup per conversation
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

  const staffList: InboxStaffMember[] = workspace?.staff ?? [];
  const quickReplies: InboxQuickReply[] = workspace?.quickReplies ?? [];

  // Enrich + sort conversations strictly by Needs Action first, then Waiting customer, then Handled
  const enrichedThreads = useMemo(() => {
    const priority: Record<ThreadStatusLabel, number> = {
      needs_action: 0,
      waiting_customer: 1,
      handled: 2,
    };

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
        return {
          convo: c,
          meta,
          status,
          threadMsgs,
          lastMsg,
          customer: cust,
          orders: custOrders,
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

  const activeThread = useMemo(() => {
    return (
      filteredThreads.find((t) => t.convo.id === selectedId) ??
      enrichedThreads.find((t) => t.convo.id === selectedId) ??
      filteredThreads[0] ??
      enrichedThreads[0] ??
      null
    );
  }, [filteredThreads, enrichedThreads, selectedId]);

  const activeConvo = activeThread?.convo ?? null;
  const activeMsgs = activeThread?.threadMsgs ?? [];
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

  const {
    data: scopedProfileData,
    isFetching: refreshingScopedProfile,
    refetch: refetchScopedProfile,
  } = useQuery({
    queryKey: [
      "metaScopedProfile",
      activeConvoId,
      activeConvo?.channel,
      activeConvo?.customer_name,
    ],
    enabled: Boolean(activeConvo && isMetaInboxChannel),
    queryFn: async () => {
      if (!activeConvo || !isMetaInboxChannel) return null;
      const provider = activeConvo.channel.toLowerCase() as "facebook" | "instagram" | "whatsapp";
      const res = await fetchScopedContactProfile({
        provider,
        customerName: activeConvo.customer_name,
      });
      return res.ok ? (res.data?.profile ?? null) : null;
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

  // Keep internal note buffer synced when switching threads
  useEffect(() => {
    if (!activeConvoId) {
      setNoteBuffer("");
      return;
    }
    setNoteBuffer(workspace?.threadMeta[activeConvoId]?.internalNote ?? "");
    setEditingPhone(false);
    setPhoneInput(activePhone);
    setLastWaUrl(null);
  }, [activeConvoId, workspace?.threadMeta, activePhone]);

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

  async function handleSaveCustomerPhone() {
    if (!activeConvo || !phoneInput.trim()) {
      say("Enter a WhatsApp number");
      return;
    }
    const phone = phoneInput.trim();
    if (activeThread?.customer) {
      await supabase.from("customers").update({ phone }).eq("id", activeThread.customer.id);
    } else {
      await supabase
        .from("customers")
        .insert({ name: activeConvo.customer_name, phone, channel: activeConvo.channel });
    }
    setEditingPhone(false);
    refreshAll();
    say("WhatsApp number saved");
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
  }

  async function handleSaveInternalNote() {
    if (!activeConvo) return;
    setSavingNote(true);
    const res = await saveThreadMeta({
      conversationId: activeConvo.id,
      internalNote: noteBuffer,
    });
    setSavingNote(false);
    if (res.error) {
      say(res.error);
      return;
    }
    refreshAll();
    say("Internal note saved");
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
    setSending(true);
    try {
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

      const textToSend = (plainTextForExternal ?? trimmed).trim();
      setReplyPermissionError(null);

      if (
        activeSender === "you" &&
        (activeConvo.channel === "Instagram" || activeConvo.channel === "Facebook")
      ) {
        const res = await sendChannelReply({
          channel: activeConvo.channel,
          customerName: activeConvo.customer_name,
          message: textToSend,
        });
        setDraft("");
        setLastWaUrl(null);
        refreshAll();
        if (!res.delivered && (res.error || res.reconnectUrl)) {
          const permCh = activeConvo.channel === "Instagram" ? "instagram" : "facebook";
          setReplyPermissionError({
            channel: permCh,
            error: res.error || `${activeConvo.channel} messaging permission needs attention.`,
            missingPermissions: res.missingPermissions,
          });
          say(res.error || "Reconnect channel permissions in Settings.");
        } else {
          say(
            res.delivered ? `Sent on ${activeConvo.channel} & saved` : res.reason || "Reply saved",
          );
        }
        return;
      }

      if (activeSender === "you" && activePhone && textToSend) {
        const waRes = await sendWhatsAppOrBuildLink({
          customerName: activeConvo.customer_name,
          customerPhone: activePhone,
          message: textToSend,
        });
        setDraft("");
        refreshAll();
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
        if (waRes.data?.sentViaCloudApi) {
          setLastWaUrl(null);
          say("Reply sent via WhatsApp Cloud API");
        } else {
          setLastWaUrl(waRes.data?.whatsappUrl ?? null);
          say(
            waRes.data?.cloudApiError
              ? "Saved. Click Open WhatsApp to send."
              : "Saved — tap Open WhatsApp to send.",
          );
        }
        return;
      }

      setDraft("");
      setLastWaUrl(null);
      refreshAll();
      say("Message saved");
    } finally {
      setSending(false);
    }
  }

  async function handleGenerateAiDraft() {
    if (!activeConvo) return;
    setSuggestingAi(true);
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
      say("Draft ready for your approval");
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
    say("Suggested reply dismissed");
  }

  async function handleImageSelected(file: File | null) {
    if (!file || !activeConvo) return;
    if (file.size > 5.5 * 1024 * 1024) {
      say("Choose an image under 5 MB");
      return;
    }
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

  async function handleOrderStatusChange(orderId: string, status: string) {
    const { error } = await supabase.from("orders").update({ status }).eq("id", orderId);
    if (error) {
      say(error.message);
      return;
    }
    refreshAll();
    say(`Order marked ${ORDER_STATUS_LABEL[status] || status}`);
  }

  async function handleSendOrderPaystackLink(ord: (typeof allOrders)[number]) {
    if (!activeConvo) return;
    setSendingPayLinkOrderId(ord.id);
    try {
      const baseMsg = `Hello ${activeConvo.customer_name}, here is your payment link for Order #${ord.order_number} (${ord.items}, ${naira(ord.total)}).`;
      const { data, error } = await sendWhatsAppOrBuildLink({
        customerName: activeConvo.customer_name,
        customerPhone: activePhone || undefined,
        orderNumber: ord.order_number,
        itemsSummary: ord.items,
        amount: ord.total,
        attachPaystackLink: true,
        message: baseMsg,
      });
      if (error || !data) {
        say(error || "Could not prepare payment link");
        return;
      }

      await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: data.finalMessage,
      });
      await supabase
        .from("conversations")
        .update({ mode: "oja", updated_at: new Date().toISOString() })
        .eq("id", activeConvo.id);

      if (data.whatsappUrl && !data.sentViaCloudApi) {
        setLastWaUrl(data.whatsappUrl);
      }
      refreshAll();
      say(
        data.sentViaCloudApi
          ? "Paystack link sent on WhatsApp & logged"
          : "Paystack link added — tap Open WhatsApp to send",
      );
    } finally {
      setSendingPayLinkOrderId(null);
    }
  }

  async function handleCreateOrderFromSidebar() {
    if (!activeConvo) return;
    const prod = products.find((p) => p.id === orderProdId) ?? products[0];
    if (!prod) {
      say("Add products on the Website page first");
      return;
    }
    const qty = Math.max(1, parseInt(orderQty, 10) || 1);
    const { data: latest } = await supabase
      .from("orders")
      .select("order_number")
      .order("order_number", { ascending: false })
      .limit(1);
    const nextNum = (latest?.[0]?.order_number ?? 1000) + 1;
    const total = prod.price * qty;

    const { error } = await supabase.from("orders").insert({
      order_number: nextNum,
      customer_name: activeConvo.customer_name,
      items: `${qty} × ${prod.name}`,
      total,
      status: "awaiting",
      channel: activeConvo.channel,
    });
    if (error) {
      say(error.message);
      return;
    }

    setNewOrderOpen(false);
    setOrderQty("1");
    refreshAll();
    say(`Order #${nextNum} created`);
  }

  async function handleCreateConversation() {
    if (!newName.trim()) {
      say("Enter the customer name");
      return;
    }
    const { data, error } = await supabase
      .from("conversations")
      .insert({ customer_name: newName.trim(), channel: newChannel, mode: "you" })
      .select()
      .single();
    if (error || !data) {
      say(error?.message || "Could not create chat");
      return;
    }

    if (newFirstMsg.trim()) {
      await supabase
        .from("messages")
        .insert({ conversation_id: data.id, sender: "customer", body: newFirstMsg.trim() });
    }
    if (newPhone.trim()) {
      const existing = customerByLowerName.get(newName.trim().toLowerCase());
      if (existing) {
        await supabase.from("customers").update({ phone: newPhone.trim() }).eq("id", existing.id);
      } else {
        await supabase
          .from("customers")
          .insert({ name: newName.trim(), phone: newPhone.trim(), channel: newChannel });
      }
    }

    setNewChatOpen(false);
    setNewName("");
    setNewPhone("");
    setNewFirstMsg("");
    setSelectedId(data.id);
    setMobilePane("chat");
    refreshAll();
    say("Conversation added");
  }

  async function handleAddQuickReply() {
    if (!qrTitle.trim() || !qrBody.trim()) {
      say("Enter both title and message");
      return;
    }
    const next: InboxQuickReply[] = [
      ...quickReplies,
      {
        id: `qr_${Date.now().toString(36)}`,
        title: qrTitle.trim(),
        body: qrBody.trim(),
        channel: "all",
      },
    ];
    await saveQuickReplies(next);
    setQrTitle("");
    setQrBody("");
    refreshAll();
    say("Quick reply saved");
  }

  async function handleDeleteQuickReply(id: string) {
    const next = quickReplies.filter((q) => q.id !== id);
    await saveQuickReplies(next);
    refreshAll();
  }

  async function handleAddStaffMember() {
    if (!staffName.trim()) return;
    const next: InboxStaffMember[] = [
      ...staffList,
      {
        id: `st_${Date.now().toString(36)}`,
        name: staffName.trim(),
        role: staffRole.trim() || "Staff",
      },
    ];
    await saveStaffTeam(next);
    setStaffName("");
    refreshAll();
    say("Team member added");
  }

  async function handleRemoveStaffMember(id: string) {
    const next = staffList.filter((s) => s.id !== id);
    await saveStaffTeam(next);
    refreshAll();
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
      setHumanAgentModalOpen(false);
      setHumanAgentMessage("");
      void refetchPolicy();
      refreshAll();
      say(
        res.data?.delivered
          ? `Human Agent reply sent on ${activeConvo.channel}`
          : res.data?.reason || "Human Agent reply logged with policy audit.",
      );
    } finally {
      setHumanAgentSending(false);
    }
  }

  async function handleSendUtilityTemplateMessage() {
    if (!activeConvo) return;
    const pickedId = utilityTemplateId || utilityWorkspace?.templates[0]?.id || "";
    if (!pickedId) {
      say("Save or adopt a Messenger Utility Template in Settings → Templates first.");
      return;
    }
    setUtilitySending(true);
    try {
      const orderNum = utilityOrderNum ? Number(utilityOrderNum) : activeOrders[0]?.order_number;
      const res = await sendUtilityTemplateClient({
        templateId: pickedId,
        customerName: activeConvo.customer_name,
        variables: [
          activeConvo.customer_name,
          String(orderNum ?? "1001"),
          utilityVarNote.trim() || "Confirmed & processing",
        ],
        ...(orderNum !== undefined && Number.isFinite(orderNum) ? { orderNumber: orderNum } : {}),
      });
      if (!res.ok) {
        say(res.error || "Could not dispatch Messenger utility template.");
        return;
      }
      await supabase.from("messages").insert({
        conversation_id: activeConvo.id,
        sender: "you",
        body: `[Messenger Utility] Sent order update for #${orderNum ?? "1001"}`,
      });
      setUtilitySendOpen(false);
      setUtilityVarNote("");
      refreshAll();
      say(
        res.data?.delivered
          ? "Messenger utility notification sent via Graph API."
          : res.data?.reason || "Messenger utility notification logged.",
      );
    } finally {
      setUtilitySending(false);
    }
  }

  const sellerIdentityLine = useMemo(() => {
    const biz = profile?.business_name || "Your shop";
    const parts: string[] = [];
    if (channelsStatus?.whatsapp.connected && channelsStatus.whatsapp.displayPhone) {
      parts.push(`WhatsApp ${channelsStatus.whatsapp.displayPhone}`);
    } else if (profile?.phone) {
      parts.push(`WhatsApp ${profile.phone}`);
    }
    if (channelsStatus?.instagram.connected) {
      parts.push(
        channelsStatus.instagram.handle
          ? `@${channelsStatus.instagram.handle}`
          : "Instagram connected",
      );
    }
    if (channelsStatus?.facebook.connected) {
      parts.push(channelsStatus.facebook.pageName || "Facebook connected");
    }
    return parts.length > 0 ? `${biz} · ${parts.join(" / ")}` : biz;
  }, [profile, channelsStatus]);

  const liveDraftWaUrl =
    activeWaDigits && draft.trim()
      ? `https://wa.me/${activeWaDigits}?text=${encodeURIComponent(draft.trim())}`
      : null;

  return (
    <AppShell title="Inbox" fullBleed>
      <div className="flex flex-col min-h-[calc(100vh-56px)] lg:h-screen bg-[#F7F6FC]">
        {/* Top Inbox Toolbar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E2F5] bg-white px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[#16132B]">Inbox</h1>
              <span className="text-xs font-medium text-[#524E6E] tabular-nums">
                {needsActionCount} needs action · {convs.length} total
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#524E6E] truncate">
              Replying as <span className="font-semibold text-[#16132B]">{sellerIdentityLine}</span>{" "}
              ·{" "}
              <Link to="/settings" className="font-medium text-[#6039F5] hover:underline">
                Channel settings
              </Link>
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTeamModalOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] whitespace-nowrap"
            >
              <Users size={14} aria-hidden="true" />
              <span>Team ({staffList.length})</span>
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={() => {
                void handleSyncNow();
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
              <span>{syncing ? "Syncing…" : "Sync"}</span>
            </button>
            <button
              type="button"
              onClick={() => setNewChatOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
            >
              <Plus size={14} aria-hidden="true" />
              <span>New chat</span>
            </button>
          </div>
        </header>

        {toast && (
          <div
            role="status"
            className="border-b border-[#16132B] bg-[#16132B] px-4 py-2 text-xs font-medium text-white sm:px-6"
          >
            {toast}
          </div>
        )}

        {/* 3-Pane Responsive Workspace */}
        <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[300px_1fr] xl:grid-cols-[320px_1fr_340px]">
          {/* PANE 1: Thread List (sorted by Needs Action) */}
          <section
            aria-label="Conversation threads"
            className={`${
              mobilePane === "chat" ? "hidden md:flex" : "flex"
            } flex-col min-h-0 border-r border-[#E5E2F5] bg-white`}
          >
            <div className="border-b border-[#E5E2F5] p-3 space-y-2.5">
              {/* Search */}
              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Search chats, customers, or orders"
                  placeholder="Search name, message, #order…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-[#F7F6FC] pl-9 pr-3 text-sm text-[#16132B] placeholder:text-[#524E6E] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Segmented Filter Controls */}
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {(
                  [
                    ["all", `All (${convs.length})`],
                    ["needs", `Needs (${needsActionCount})`],
                    ["WhatsApp", "WhatsApp"],
                    ["Instagram", "Instagram"],
                    ["Facebook", "Facebook"],
                    ["TikTok", "TikTok"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilterTab(key)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      filterTab === key
                        ? "bg-[#6039F5] text-white"
                        : "bg-[#F7F6FC] text-[#28234A] hover:bg-[#E5E2F5]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Staff Assignee Filter (P3) */}
              {staffList.length > 0 && (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="assignee-filter"
                    className="text-[11px] font-medium text-[#524E6E] shrink-0"
                  >
                    Assignee:
                  </label>
                  <select
                    id="assignee-filter"
                    value={assigneeFilter}
                    onChange={(e) => setAssigneeFilter(e.target.value)}
                    className="flex-1 min-h-[32px] rounded-md border border-[#C6C0DE] bg-white px-2 text-xs text-[#16132B]"
                  >
                    <option value="all">All team</option>
                    <option value="unassigned">Unassigned</option>
                    {staffList.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#F2EEFE]">
              {convsLoading ? (
                <div className="p-4 space-y-3">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="h-16 animate-pulse rounded-lg bg-[#F2EEFE]" />
                  ))}
                </div>
              ) : filteredThreads.length === 0 ? (
                <Empty>
                  {searchQuery
                    ? "No conversations match that search."
                    : "No chats here yet. Storefront orders, WhatsApp messages, and Instagram DMs appear here."}
                </Empty>
              ) : (
                filteredThreads.map((t) => {
                  const isSelected = activeConvo?.id === t.convo.id;
                  const parsedPreview = t.lastMsg ? parseInboxMessageBody(t.lastMsg.body) : null;
                  const previewText = parsedPreview
                    ? parsedPreview.text ||
                      (parsedPreview.media[0]?.kind === "audio"
                        ? "Voice note"
                        : parsedPreview.media[0]?.kind === "image"
                          ? "Photo"
                          : "Message")
                    : "No messages yet";
                  const assignedMember = t.meta?.assignedToId
                    ? staffList.find((s) => s.id === t.meta?.assignedToId)
                    : undefined;

                  return (
                    <button
                      key={t.convo.id}
                      type="button"
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        setSelectedId(t.convo.id);
                        setMobilePane("chat");
                        setLastWaUrl(null);
                        setReplyPermissionError(null);
                      }}
                      className={`w-full text-left px-4 py-3.5 transition-colors hover:bg-[#F7F6FC] ${
                        isSelected ? "bg-[#F2EEFE]" : "bg-white"
                      }`}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold text-sm text-[#16132B] truncate">
                          {t.convo.customer_name}
                        </span>
                        <span className="font-mono text-[11px] text-[#524E6E] tabular-nums shrink-0">
                          {formatRelativeTime(t.convo.updated_at)}
                        </span>
                      </div>

                      <p className="mt-1 text-xs text-[#524E6E] truncate">{previewText}</p>

                      {/* Clean zero-pill metadata line */}
                      <div className="mt-1.5 flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[11px]">
                        <span className="font-medium text-[#28234A]">{t.convo.channel}</span>
                        <span aria-hidden="true" className="text-[#7A7499]">
                          ·
                        </span>
                        <span
                          className={
                            t.status === "needs_action"
                              ? "font-semibold text-[#B45309]"
                              : t.status === "waiting_customer"
                                ? "font-medium text-[#6039F5]"
                                : "text-[#524E6E]"
                          }
                        >
                          {THREAD_STATUS_LABEL[t.status]}
                        </span>
                        {t.stats.waitingMin !== null && t.status === "needs_action" && (
                          <>
                            <span aria-hidden="true" className="text-[#7A7499]">
                              ·
                            </span>
                            <span className="font-mono text-[#B45309] tabular-nums">
                              {formatDurationMinutes(t.stats.waitingMin)} wait
                            </span>
                          </>
                        )}
                        {assignedMember && (
                          <>
                            <span aria-hidden="true" className="text-[#7A7499]">
                              ·
                            </span>
                            <span className="text-[#28234A]">{assignedMember.name}</span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* PANE 2: Active Chat View + Media Playback + Approval Queue + Composer */}
          <section
            aria-label="Active conversation"
            className={`${
              mobilePane === "list" ? "hidden md:flex" : "flex"
            } flex-col min-h-0 min-w-0 bg-[#F9FBFA] xl:border-r xl:border-[#E5E2F5]`}
          >
            {!activeConvo || !activeThread ? (
              <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
                <p className="text-base font-semibold text-[#16132B]">Select a customer thread</p>
                <p className="mt-1 max-w-sm text-sm text-[#524E6E]">
                  Choose a conversation on the left or start a new chat to reply on WhatsApp or
                  Instagram.
                </p>
              </div>
            ) : (
              <>
                {/* Thread Header */}
                <div className="border-b border-[#E5E2F5] bg-white px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        aria-label="Back to threads"
                        onClick={() => setMobilePane("list")}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#C6C0DE] text-[#16132B] md:hidden shrink-0"
                      >
                        <ArrowLeft size={16} />
                      </button>
                      <div className="min-w-0">
                        <h2 className="text-base sm:text-lg font-bold text-[#16132B] truncate">
                          {activeConvo.customer_name}
                        </h2>
                        <div className="flex items-center flex-wrap gap-x-2 text-xs text-[#524E6E]">
                          <span>{activeConvo.channel}</span>
                          {activePhone && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{activePhone}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <Clock size={12} aria-hidden="true" />
                            {activeThread.stats.avgReplyMin !== null
                              ? `Avg reply ${formatDurationMinutes(activeThread.stats.avgReplyMin)}`
                              : "No replies yet"}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center flex-wrap gap-2">
                      {/* Status selector */}
                      <div className="relative">
                        <select
                          aria-label="Thread status"
                          value={activeThread.status}
                          onChange={(e) => {
                            void handleSetThreadStatus(e.target.value as ThreadStatusLabel);
                          }}
                          className="min-h-[36px] appearance-none rounded-lg border border-[#C6C0DE] bg-white pl-2.5 pr-7 text-xs font-semibold text-[#16132B]"
                        >
                          <option value="needs_action">Needs action</option>
                          <option value="waiting_customer">Waiting customer</option>
                          <option value="handled">Handled</option>
                        </select>
                        <ChevronDown
                          size={13}
                          className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#524E6E]"
                        />
                      </div>

                      {/* Staff assignment selector (P3) */}
                      <div className="relative">
                        <select
                          aria-label="Assign to staff"
                          value={activeThread.meta?.assignedToId ?? ""}
                          onChange={(e) => {
                            void handleAssignStaff(e.target.value);
                          }}
                          className="min-h-[36px] appearance-none rounded-lg border border-[#C6C0DE] bg-white pl-2.5 pr-7 text-xs font-medium text-[#16132B]"
                        >
                          <option value="">Unassigned</option>
                          {staffList.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={13}
                          className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#524E6E]"
                        />
                      </div>

                      {/* Tablet/Mobile toggle for Order & Notes panel */}
                      <button
                        type="button"
                        onClick={() => setMobileOrderDrawerOpen(true)}
                        className="inline-flex xl:hidden min-h-[36px] items-center gap-1.5 rounded-lg border border-[#6039F5]/30 bg-[#EEF7F3] px-3 text-xs font-semibold text-[#16132B]"
                      >
                        <PanelRightOpen size={14} aria-hidden="true" />
                        <span>Orders ({activeOrders.length})</span>
                      </button>
                    </div>
                  </div>

                  {/* Meta Messaging Policy Window Strip (M02 & M05) */}
                  {isMetaInboxChannel && metaPolicyData?.policy && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2 text-[#28234A]">
                        <span
                          className={`font-bold ${
                            metaPolicyData.policy.recommendedMode === "standard_reply"
                              ? "text-[#065F46]"
                              : metaPolicyData.policy.recommendedMode === "human_agent"
                                ? "text-[#4C26DC]"
                                : "text-[#B42318]"
                          }`}
                        >
                          {metaPolicyData.policy.recommendedMode === "standard_reply"
                            ? "24h Standard Window Open"
                            : metaPolicyData.policy.recommendedMode === "human_agent"
                              ? "7-Day Human Agent Window"
                              : metaPolicyData.policy.optedOut
                                ? "Customer Opted Out"
                                : metaPolicyData.policy.recommendedMode === "utility_template"
                                  ? "Utility Template Required"
                                  : "Outside Messaging Window"}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {metaPolicyData.policy.blockedReason?.message ||
                            (metaPolicyData.policy.recommendedMode === "standard_reply"
                              ? "Standard 24-hour customer reply window active"
                              : metaPolicyData.policy.recommendedMode === "human_agent"
                                ? "Manual support reply allowed up to 7 days"
                                : "Approved transactional utility template ready")}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(activeConvo.channel === "Facebook" ||
                          activeConvo.channel === "Instagram") && (
                          <button
                            type="button"
                            onClick={() => {
                              setHumanAgentMessage(draft);
                              setHumanAgentModalOpen(true);
                            }}
                            className="rounded-md border border-[#C6C0DE] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                          >
                            Human Agent Reply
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
                              setUtilitySendOpen(true);
                            }}
                            className="rounded-md border border-[#C6C0DE] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                          >
                            Send Utility Update
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Message Feed */}
                <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 space-y-4">
                  {activeMsgs.length === 0 ? (
                    <p className="text-center text-sm text-[#524E6E] py-8">
                      No messages in this thread yet. Send a reply or log the customer&apos;s
                      message below.
                    </p>
                  ) : (
                    activeMsgs.map((m) => {
                      const isCust = m.sender === "customer";
                      const parsed = parseInboxMessageBody(m.body);
                      return (
                        <div
                          key={m.id}
                          className={`flex flex-col ${isCust ? "items-start" : "items-end"}`}
                        >
                          <div className="mb-1 flex items-center gap-2 text-[11px] text-[#524E6E]">
                            <span className="font-semibold text-[#28234A]">
                              {isCust ? activeConvo.customer_name : profile?.business_name || "You"}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatRelativeTime(m.created_at)}
                            </span>
                          </div>

                          <div
                            className={`max-w-[88%] sm:max-w-[75%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed space-y-2.5 ${
                              isCust
                                ? "bg-white border border-[#E5E2F5] text-[#16132B]"
                                : "bg-[#6039F5] text-white"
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
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Suggested Reply Approval Queue Card */}
                {activePendingSuggestion && activePendingSuggestion.status === "pending" && (
                  <div className="mx-3 mb-2 rounded-xl border border-[#F4B63F] bg-[#FFFBEB] p-3.5 sm:mx-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#7A4A00]">
                        <Sparkles size={14} aria-hidden="true" />
                        <span>Suggested reply · Waiting for your approval</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(activePendingSuggestion.draft);
                            void handleDismissSuggestion();
                          }}
                          className="rounded-md border border-[#D9B978] bg-white px-2.5 py-1 text-xs font-semibold text-[#5C3D0A] hover:bg-[#FEF3C7]"
                        >
                          Edit in box
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void handleDismissSuggestion();
                          }}
                          className="rounded-md px-2 py-1 text-xs font-medium text-[#7A4A00] hover:underline"
                        >
                          Dismiss
                        </button>
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => {
                            void handleApproveSuggestion();
                          }}
                          className="inline-flex items-center gap-1 rounded-md bg-[#6039F5] px-3 py-1 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                        >
                          <Check size={13} />
                          <span>Approve &amp; send</span>
                        </button>
                      </div>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-[#16132B]">
                      {activePendingSuggestion.draft}
                    </p>
                  </div>
                )}

                {/* Composer */}
                <div className="border-t border-[#E5E2F5] bg-white px-3 py-3 sm:px-5 sm:py-4">
                  {replyPermissionError && (
                    <div
                      role="alert"
                      className="mb-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]"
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
                          className="rounded-lg border border-[#FECACA] bg-white px-2.5 py-1 font-semibold text-[#B42318] hover:bg-[#FFF5F5] whitespace-nowrap"
                        >
                          Fix permissions in Settings
                        </Link>
                        <button
                          type="button"
                          aria-label="Dismiss permission warning"
                          onClick={() => setReplyPermissionError(null)}
                          className="text-[#991B1B] hover:opacity-75"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}
                  {/* Quick Replies Strip */}
                  {quickPanelOpen && (
                    <div className="mb-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-xs font-bold text-[#16132B]">
                          Saved quick replies
                        </span>
                        <button
                          type="button"
                          onClick={() => setQuickPanelOpen(false)}
                          className="text-xs text-[#524E6E] hover:text-[#16132B]"
                        >
                          Hide
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                        {quickReplies.map((qr) => (
                          <div
                            key={qr.id}
                            className="flex items-start justify-between gap-2 rounded-lg border border-[#E5E2F5] bg-white p-2.5"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setDraft((d) => (d ? `${d}\n${qr.body}` : qr.body));
                                setComposerMode("you");
                                setQuickPanelOpen(false);
                              }}
                              className="text-left flex-1 min-w-0"
                            >
                              <p className="text-xs font-semibold text-[#6039F5] truncate">
                                {qr.title}
                              </p>
                              <p className="mt-0.5 text-xs text-[#524E6E] line-clamp-2">
                                {qr.body}
                              </p>
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete quick reply ${qr.title}`}
                              onClick={() => {
                                void handleDeleteQuickReply(qr.id);
                              }}
                              className="p-1 text-[#524E6E] hover:text-[#B42318]"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-2 border-t border-[#E5E2F5] pt-2.5">
                        <input
                          type="text"
                          placeholder="Title (e.g. Pickup hours)"
                          value={qrTitle}
                          onChange={(e) => setQrTitle(e.target.value)}
                          className="min-h-[34px] flex-1 min-w-[120px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="Reply text…"
                          value={qrBody}
                          onChange={(e) => setQrBody(e.target.value)}
                          className="min-h-[34px] flex-[2] min-w-[180px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            void handleAddQuickReply();
                          }}
                          className="min-h-[34px] rounded-md bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                        >
                          Save reply
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Catalog Quote Picker Panel */}
                  {quotePanelOpen && (
                    <div className="mb-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-[#16132B]">
                          Insert catalog quote
                        </span>
                        <div className="flex items-center gap-3">
                          <Link
                            to="/catalog"
                            className="text-[11px] font-semibold text-[#6039F5] hover:underline"
                          >
                            Manage Catalog
                          </Link>
                          <button
                            type="button"
                            onClick={() => setQuotePanelOpen(false)}
                            aria-label="Close catalog quote picker"
                            className="text-xs text-[#524E6E] hover:text-[#16132B]"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                      {catalogProducts.length === 0 ? (
                        <p className="text-xs text-[#524E6E]">
                          Add available items on the{" "}
                          <Link to="/catalog" className="font-semibold text-[#6039F5] underline">
                            Catalog page
                          </Link>{" "}
                          to insert accurate quotes.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          <div className="grid gap-2 sm:grid-cols-2">
                            <select
                              aria-label="Catalog product"
                              value={quoteProdId || catalogProducts[0]?.id || ""}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                setQuoteProdId(nextId);
                                const nextP = catalogProducts.find((p) => p.id === nextId);
                                setQuoteVariantId(
                                  nextP?.variants.find((v) => v.available)?.id || "",
                                );
                              }}
                              className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                            >
                              {catalogProducts.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({computePriceRange(p).display})
                                </option>
                              ))}
                            </select>
                            {(() => {
                              const picked =
                                catalogProducts.find((p) => p.id === quoteProdId) ||
                                catalogProducts[0];
                              const activeVars = picked?.variants.filter((v) => v.available) ?? [];
                              if (activeVars.length === 0) {
                                return (
                                  <input
                                    type="number"
                                    min={1}
                                    aria-label="Quote quantity"
                                    value={quoteQty}
                                    onChange={(e) => setQuoteQty(e.target.value)}
                                    placeholder="Qty"
                                    className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs tabular-nums"
                                  />
                                );
                              }
                              return (
                                <select
                                  aria-label="Product variant"
                                  value={quoteVariantId || activeVars[0]?.id || ""}
                                  onChange={(e) => setQuoteVariantId(e.target.value)}
                                  className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                                >
                                  {activeVars.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.title} — {naira(v.price)}
                                    </option>
                                  ))}
                                </select>
                              );
                            })()}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="number"
                              min={1}
                              aria-label="Quantity"
                              value={quoteQty}
                              onChange={(e) => setQuoteQty(e.target.value)}
                              className="w-16 min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2 text-xs tabular-nums"
                            />
                            <select
                              aria-label="Delivery method"
                              value={quoteDeliveryMethod}
                              onChange={(e) =>
                                setQuoteDeliveryMethod(e.target.value as "delivery" | "pickup")
                              }
                              className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2 text-xs"
                            >
                              <option value="delivery">Delivery</option>
                              <option value="pickup">Store pickup (₦0)</option>
                            </select>
                            {quoteDeliveryMethod === "delivery" &&
                              catalogDeliveryAreas.length > 0 && (
                                <select
                                  aria-label="Delivery area"
                                  value={quoteZoneId || catalogDeliveryAreas[0]?.id || ""}
                                  onChange={(e) => setQuoteZoneId(e.target.value)}
                                  className="flex-1 min-w-[140px] min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2 text-xs"
                                >
                                  {catalogDeliveryAreas.map((d) => (
                                    <option key={d.id} value={d.id}>
                                      {d.zone} ({naira(d.fee)})
                                    </option>
                                  ))}
                                </select>
                              )}
                            <button
                              type="button"
                              onClick={() => {
                                const picked =
                                  catalogProducts.find((p) => p.id === quoteProdId) ||
                                  catalogProducts[0];
                                if (!picked) return;
                                const activeVars = picked.variants.filter((v) => v.available);
                                const pickedVar =
                                  activeVars.find((v) => v.id === quoteVariantId) || activeVars[0];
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
                                setQuotePanelOpen(false);
                              }}
                              className="min-h-[34px] rounded-md bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
                            >
                              Insert quote
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Top Composer Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-1 rounded-lg bg-[#F2EEFE] p-1">
                      <button
                        type="button"
                        onClick={() => setComposerMode("you")}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                          composerMode === "you"
                            ? "bg-white text-[#16132B] shadow-xs"
                            : "text-[#524E6E]"
                        }`}
                      >
                        My reply
                      </button>
                      <button
                        type="button"
                        onClick={() => setComposerMode("customer")}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                          composerMode === "customer"
                            ? "bg-white text-[#16132B] shadow-xs"
                            : "text-[#524E6E]"
                        }`}
                      >
                        Log customer note
                      </button>
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setQuotePanelOpen((o) => !o);
                          setQuickPanelOpen(false);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                      >
                        <FileText size={13} className="text-[#6039F5]" />
                        <span>Quote</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setQuickPanelOpen((o) => !o);
                          setQuotePanelOpen(false);
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                      >
                        <Zap size={13} className="text-[#6039F5]" />
                        <span>Quick replies</span>
                      </button>

                      <button
                        type="button"
                        disabled={suggestingAi}
                        onClick={() => {
                          void handleGenerateAiDraft();
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                      >
                        <Sparkles size={13} className="text-[#6039F5]" />
                        <span>{suggestingAi ? "Drafting…" : "Draft AI reply"}</span>
                      </button>
                    </div>
                  </div>

                  <textarea
                    aria-label="Message"
                    rows={2}
                    placeholder={
                      composerMode === "you"
                        ? `Reply to ${activeConvo.customer_name} via ${activeConvo.channel}…`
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
                    className="w-full rounded-xl border border-[#7A7499] bg-white px-3.5 py-2.5 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/20 resize-y"
                  />

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    {/* Media Attachments */}
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => {
                          void handleImageSelected(e.target.files?.[0] ?? null);
                        }}
                      />
                      <button
                        type="button"
                        disabled={uploadingMedia || recordingAudio}
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-medium text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
                      >
                        <ImageIcon size={14} />
                        <span>{uploadingMedia ? "Uploading…" : "Photo"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={uploadingMedia}
                        onClick={() => {
                          void toggleVoiceRecording();
                        }}
                        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                          recordingAudio
                            ? "border-[#B42318] bg-[#FEF3F2] text-[#B42318]"
                            : "border-[#C6C0DE] bg-white text-[#16132B] hover:bg-[#F7F6FC]"
                        }`}
                      >
                        {recordingAudio ? <Square size={12} /> : <Mic size={14} />}
                        <span className="font-mono tabular-nums">
                          {recordingAudio ? `Stop ${recordSeconds}s` : "Voice note"}
                        </span>
                      </button>
                    </div>

                    {/* Send Controls */}
                    <div className="flex items-center flex-wrap gap-2">
                      {composerMode === "you" && liveDraftWaUrl && (
                        <a
                          href={liveDraftWaUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            void sendMessageBody(draft);
                          }}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#EEF7F3]"
                        >
                          <span>Send on WhatsApp</span>
                        </a>
                      )}
                      {lastWaUrl && !liveDraftWaUrl && (
                        <a
                          href={lastWaUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#EEF7F3]"
                        >
                          <span>Open WhatsApp</span>
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={sending || uploadingMedia}
                        onClick={() => {
                          void sendMessageBody(draft);
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                      >
                        <Send size={13} />
                        <span>
                          {sending
                            ? "Sending…"
                            : composerMode === "you"
                              ? "Save & send reply"
                              : "Save log"}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>

          {/* PANE 3: Order Card + Customer Contact + Internal Notes + Response Stats (Desktop inline, Tablet/Mobile slide-over) */}
          {activeConvo && activeThread && (
            <aside
              aria-label="Customer order and notes"
              className={`${
                mobileOrderDrawerOpen
                  ? "fixed inset-0 z-40 flex justify-end bg-black/45 xl:static xl:inset-auto xl:bg-transparent"
                  : "hidden xl:flex xl:flex-col"
              } min-h-0`}
              onClick={() => setMobileOrderDrawerOpen(false)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex h-full w-full max-w-[360px] flex-col overflow-y-auto bg-white xl:max-w-none"
              >
                <div className="flex items-center justify-between border-b border-[#E5E2F5] px-4 py-3 xl:hidden">
                  <span className="text-sm font-bold text-[#16132B]">Order card &amp; notes</span>
                  <button
                    type="button"
                    aria-label="Close order drawer"
                    onClick={() => setMobileOrderDrawerOpen(false)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#C6C0DE]"
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Order Card Section */}
                <div className="border-b border-[#E5E2F5] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                      <ShoppingBag size={15} className="text-[#6039F5]" />
                      <span>Customer orders ({activeOrders.length})</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setOrderProdId(products[0]?.id ?? "");
                        setNewOrderOpen((v) => !v);
                      }}
                      className="text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      {newOrderOpen ? "Cancel" : "+ New order"}
                    </button>
                  </div>

                  {/* Inline Order Builder */}
                  {newOrderOpen && (
                    <div className="mt-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 space-y-2.5">
                      {products.length === 0 ? (
                        <p className="text-xs text-[#524E6E]">
                          Add products on the{" "}
                          <Link to="/catalog" className="font-semibold underline">
                            Catalog page
                          </Link>{" "}
                          first.
                        </p>
                      ) : (
                        <>
                          <select
                            aria-label="Select product"
                            value={orderProdId}
                            onChange={(e) => setOrderProdId(e.target.value)}
                            className="w-full min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs"
                          >
                            {products.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({naira(p.price)})
                              </option>
                            ))}
                          </select>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min={1}
                              aria-label="Quantity"
                              value={orderQty}
                              onChange={(e) => setOrderQty(e.target.value)}
                              className="w-20 min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-mono tabular-nums"
                            />
                            <span className="flex-1 text-right text-xs font-bold text-[#16132B] font-mono tabular-nums">
                              {naira(
                                (products.find((p) => p.id === orderProdId)?.price ?? 0) *
                                  Math.max(1, parseInt(orderQty, 10) || 1),
                              )}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              void handleCreateOrderFromSidebar();
                            }}
                            className="w-full min-h-[36px] rounded-lg bg-[#6039F5] text-xs font-semibold text-white hover:bg-[#4C26DC]"
                          >
                            Create order
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {activeOrders.length === 0 ? (
                    <p className="mt-2.5 text-xs text-[#524E6E]">
                      No orders yet for {activeConvo.customer_name}. Create one above when they are
                      ready to buy.
                    </p>
                  ) : (
                    <div className="mt-3 space-y-2.5">
                      {activeOrders.slice(0, 4).map((ord) => (
                        <div
                          key={ord.id}
                          className="rounded-xl border border-[#E5E2F5] bg-[#F9FBFA] p-3 space-y-2"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="font-mono text-xs font-bold text-[#16132B] tabular-nums">
                              #{ord.order_number}
                            </span>
                            <span className="font-mono text-sm font-bold text-[#16132B] tabular-nums">
                              {naira(ord.total)}
                            </span>
                          </div>
                          <p className="text-xs text-[#28234A] leading-snug">{ord.items}</p>

                          <div className="flex items-center justify-between gap-2 pt-1">
                            <select
                              aria-label={`Status for order #${ord.order_number}`}
                              value={ord.status}
                              onChange={(e) => {
                                void handleOrderStatusChange(ord.id, e.target.value);
                              }}
                              className={`min-h-[30px] rounded-md border px-2 text-[11px] font-semibold ${
                                ord.status === "awaiting"
                                  ? "border-[#F4B63F] bg-[#FFFBEB] text-[#7A4A00]"
                                  : "border-[#C6C0DE] bg-[#F2EEFE] text-[#4C26DC]"
                              }`}
                            >
                              <option value="awaiting">Awaiting payment</option>
                              <option value="paid">Paid</option>
                              <option value="delivery">In delivery</option>
                              <option value="delivered">Delivered</option>
                            </select>

                            {ord.status === "awaiting" && (
                              <button
                                type="button"
                                disabled={sendingPayLinkOrderId === ord.id}
                                onClick={() => {
                                  void handleSendOrderPaystackLink(ord);
                                }}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-md bg-[#6039F5] px-2.5 text-[11px] font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                              >
                                <CreditCard size={12} />
                                <span>
                                  {sendingPayLinkOrderId === ord.id ? "Sending…" : "Paystack link"}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Contact Number & Total Spend */}
                <div className="border-b border-[#E5E2F5] p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                      Customer details
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingPhone((v) => !v)}
                      className="text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      {activePhone ? (editingPhone ? "Cancel" : "Edit") : "Add WhatsApp"}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[#524E6E] block">Total spent</span>
                      <span className="font-mono font-bold text-sm text-[#16132B] tabular-nums">
                        {naira(
                          activeOrders
                            .filter((o) => isPaidRevenueStatus(o.status))
                            .reduce((s, o) => s + o.total, 0),
                        )}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#524E6E] block">First reply</span>
                      <span className="font-mono font-bold text-sm text-[#16132B] tabular-nums">
                        {formatDurationMinutes(activeThread.stats.firstReplyMin)}
                      </span>
                    </div>
                  </div>

                  {(editingPhone || !activePhone) && (
                    <div className="flex gap-1.5 pt-1">
                      <input
                        type="tel"
                        placeholder="0803 000 0000"
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        className="flex-1 min-h-[34px] rounded-lg border border-[#C6C0DE] px-2.5 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          void handleSaveCustomerPhone();
                        }}
                        className="min-h-[34px] rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                      >
                        Save
                      </button>
                    </div>
                  )}

                  {/* Scoped Customer Profile Drawer Card (M02: Business Asset User Profile Access) */}
                  {isMetaInboxChannel && scopedProfileData && (
                    <div className="mt-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#16132B]">
                          Scoped {activeConvo.channel} Profile
                        </span>
                        <button
                          type="button"
                          disabled={refreshingScopedProfile}
                          onClick={async () => {
                            const provider = activeConvo.channel.toLowerCase() as
                              "facebook" | "instagram" | "whatsapp";
                            await fetchScopedContactProfile({
                              provider,
                              customerName: activeConvo.customer_name,
                              refresh: true,
                            });
                            void refetchScopedProfile();
                          }}
                          className="text-[11px] font-semibold text-[#6039F5] hover:underline"
                        >
                          {refreshingScopedProfile ? "Refreshing…" : "Refresh"}
                        </button>
                      </div>
                      <p className="text-[#16132B]">
                        <strong>{scopedProfileData.displayName}</strong>{" "}
                        <span className="font-mono text-[10px] text-[#524E6E]">
                          ({scopedProfileData.scopedUserId})
                        </span>
                      </p>
                      <p className="text-[11px] text-[#524E6E]">
                        Profile Access:{" "}
                        <span className="font-semibold text-[#16132B]">
                          {scopedProfileData.profileAccessAvailable
                            ? "Live Business Asset User Profile Access"
                            : "Standard Scoped Fallback (Pending Meta feature approval)"}
                        </span>
                      </p>
                    </div>
                  )}
                </div>

                {/* Internal Team Notes (Never sent to customer) */}
                <div className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                      <Lock size={12} aria-hidden="true" />
                      <span>Internal notes</span>
                    </h3>
                    <span className="text-[11px] text-[#524E6E]">Team only</span>
                  </div>
                  <textarea
                    rows={4}
                    aria-label="Internal team note"
                    placeholder="Private note about delivery preference, size, or follow-up… Never sent to the customer."
                    value={noteBuffer}
                    onChange={(e) => setNoteBuffer(e.target.value)}
                    className="w-full rounded-xl border border-[#C6C0DE] bg-[#FFFDF7] p-2.5 text-xs text-[#16132B] focus:border-[#6039F5] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={savingNote}
                    onClick={() => {
                      void handleSaveInternalNote();
                    }}
                    className="w-full min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                  >
                    {savingNote ? "Saving note…" : "Save internal note"}
                  </button>
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {zoomedImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setZoomedImageUrl(null)}
        >
          <button
            type="button"
            aria-label="Close image preview"
            onClick={() => setZoomedImageUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X size={20} />
          </button>
          <img
            src={zoomedImageUrl}
            alt="Full size attachment"
            className="max-h-[88vh] max-w-[92vw] rounded-lg object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* New Chat Modal */}
      {newChatOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 p-4 pt-16"
          onClick={() => setNewChatOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New conversation"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#16132B]">New conversation</h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setNewChatOpen(false)}
                className="rounded-lg p-1.5 text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>
            <label className="block text-xs font-semibold text-[#16132B]">
              Customer name
              <input
                className="mt-1 w-full min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm"
                placeholder="e.g. Chidi Okonkwo"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <label className="block text-xs font-semibold text-[#16132B]">
              WhatsApp / phone (optional)
              <input
                type="tel"
                className="mt-1 w-full min-h-[42px] rounded-lg border border-[#7A7499] px-3 text-sm font-mono"
                placeholder="0803 123 4567"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
              />
            </label>
            <label className="block text-xs font-semibold text-[#16132B]">
              Channel
              <select
                className="mt-1 w-full min-h-[42px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
                value={newChannel}
                onChange={(e) => setNewChannel(e.target.value)}
              >
                <option>WhatsApp</option>
                <option>Instagram</option>
                <option>Facebook</option>
                <option>Website</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-[#16132B]">
              First message from customer (optional)
              <textarea
                rows={3}
                className="mt-1 w-full rounded-lg border border-[#7A7499] p-3 text-sm"
                value={newFirstMsg}
                onChange={(e) => setNewFirstMsg(e.target.value)}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                void handleCreateConversation();
              }}
              className="w-full min-h-[44px] rounded-lg bg-[#6039F5] text-sm font-semibold text-white hover:bg-[#4C26DC]"
            >
              Add conversation
            </button>
          </div>
        </div>
      )}

      {/* Team Staff Assignment Modal (P3) */}
      {teamModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 p-4 pt-16"
          onClick={() => setTeamModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Team assignment"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#16132B]">Staff &amp; assignment</h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setTeamModalOpen(false)}
                className="rounded-lg p-1.5 text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-xs text-[#524E6E]">
              Add teammates so you can assign customer conversations and track response speed.
            </p>

            <div className="space-y-2 max-h-48 overflow-y-auto">
              {staffList.length === 0 ? (
                <p className="rounded-lg bg-[#F7F6FC] p-3 text-xs text-[#524E6E]">
                  No staff added yet. Add your first team member below.
                </p>
              ) : (
                staffList.map((st) => (
                  <div
                    key={st.id}
                    className="flex items-center justify-between rounded-lg border border-[#E5E2F5] px-3 py-2"
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#16132B]">{st.name}</p>
                      <p className="text-xs text-[#524E6E]">{st.role}</p>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${st.name}`}
                      onClick={() => {
                        void handleRemoveStaffMember(st.id);
                      }}
                      className="rounded p-1.5 text-[#524E6E] hover:text-[#B42318]"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="border-t border-[#E5E2F5] pt-3 space-y-2.5">
              <input
                type="text"
                placeholder="Staff name (e.g. Tunde)"
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-sm"
              />
              <input
                type="text"
                placeholder="Role (e.g. Sales rep, Dispatch)"
                value={staffRole}
                onChange={(e) => setStaffRole(e.target.value)}
                className="w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-sm"
              />
              <button
                type="button"
                onClick={() => {
                  void handleAddStaffMember();
                }}
                className="inline-flex w-full min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-[#6039F5] text-xs font-semibold text-white hover:bg-[#4C26DC]"
              >
                <UserPlus size={14} />
                <span>Add team member</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Human Agent 7-Day Manual Support Reply Modal (M02) */}
      {humanAgentModalOpen && activeConvo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setHumanAgentModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Human Agent Manual Reply"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-[#16132B]">Human Agent Manual Reply</h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Strict Meta policy: manual human support only (never AI/automated broadcasts)
                  within 7 days of {activeConvo.customer_name}&apos;s message.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setHumanAgentModalOpen(false)}
                className="rounded-lg p-1.5 text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>

            <label className="block text-xs font-semibold text-[#16132B]">
              Support reason (logged for Meta audit)
              <input
                type="text"
                value={humanAgentReason}
                onChange={(e) => setHumanAgentReason(e.target.value)}
                placeholder="e.g. Order dispatch tracking inquiry"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-sm"
              />
            </label>

            <label className="block text-xs font-semibold text-[#16132B]">
              Manual support reply
              <textarea
                rows={4}
                value={humanAgentMessage}
                onChange={(e) => setHumanAgentMessage(e.target.value)}
                placeholder="Write a helpful human reply resolving their order or support issue…"
                className="mt-1 w-full rounded-lg border border-[#7A7499] p-3 text-sm"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setHumanAgentModalOpen(false)}
                className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={humanAgentSending}
                onClick={() => void handleSendHumanAgentReply()}
                className="min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {humanAgentSending ? "Sending…" : "Send Human Agent Reply"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Messenger Utility Template Dispatch Modal (M05) */}
      {utilitySendOpen && activeConvo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setUtilitySendOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Send Messenger Utility Update"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-[#16132B]">Send Messenger Utility Update</h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Dispatches a strictly non-promotional <code className="font-mono">UTILITY</code>{" "}
                  template to {activeConvo.customer_name}.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setUtilitySendOpen(false)}
                className="rounded-lg p-1.5 text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>

            {!utilityWorkspace || utilityWorkspace.templates.length === 0 ? (
              <p className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#524E6E]">
                No Messenger utility templates saved yet. Visit{" "}
                <Link
                  to="/settings"
                  search={{ tab: "templates" }}
                  className="font-semibold text-[#6039F5] underline"
                >
                  Settings → Message templates
                </Link>{" "}
                to adopt a preset or create one.
              </p>
            ) : (
              <>
                <label className="block text-xs font-semibold text-[#16132B]">
                  Select utility template
                  <select
                    value={utilityTemplateId || utilityWorkspace.templates[0]?.id || ""}
                    onChange={(e) => setUtilityTemplateId(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm"
                  >
                    {utilityWorkspace.templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({tpl.status})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-semibold text-[#16132B]">
                  Order Number
                  <input
                    type="number"
                    value={utilityOrderNum}
                    onChange={(e) => setUtilityOrderNum(e.target.value)}
                    placeholder="1001"
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-sm"
                  />
                </label>

                <label className="block text-xs font-semibold text-[#16132B]">
                  Update detail / tracking note
                  <input
                    type="text"
                    value={utilityVarNote}
                    onChange={(e) => setUtilityVarNote(e.target.value)}
                    placeholder="e.g. Rider dispatched from Lekki hub"
                    className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-sm"
                  />
                </label>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setUtilitySendOpen(false)}
                    className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={utilitySending}
                    onClick={() => void handleSendUtilityTemplateMessage()}
                    className="min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    {utilitySending ? "Sending…" : "Send Utility Update"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
