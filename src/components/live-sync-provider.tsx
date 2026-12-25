import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  bumpConversationUpdatedAt,
  createLiveBannerItem,
  createMessagePreview,
  detectNewInboundMessages,
  patchInboxThreadMeta,
  patchSocialLeadInWorkspace,
  resolveNotificationPrefs,
  shouldTriggerBrowserNotification,
  subscribeLiveSyncBroadcast,
  upsertConversationRow,
  upsertMessageRow,
  type LiveBannerItem,
  type LiveConversationRow,
  type LiveMessageRow,
} from "@/lib/live-sync";
import { fetchSettingsWorkspace } from "@/lib/storefront-sync";
import type { SocialLeadsWorkspaceResponse } from "@/lib/social-leads";
import type {
  TenantChannelsPublicStatus,
  TenantInboxWorkspacePublic,
} from "@/lib/storefront-types";

interface InboxWorkspaceQueryData {
  workspace: TenantInboxWorkspacePublic;
  channels: TenantChannelsPublicStatus;
}

interface LiveSyncContextValue {
  realtimeHealthy: boolean;
  banner: LiveBannerItem | null;
  dismissBanner: () => void;
  setActiveChatId: (chatId: string | null) => void;
  setActiveLeadId: (leadId: string | null) => void;
}

const defaultContext: LiveSyncContextValue = {
  realtimeHealthy: false,
  banner: null,
  dismissBanner: () => {},
  setActiveChatId: () => {},
  setActiveLeadId: () => {},
};

const LiveSyncContext = createContext<LiveSyncContextValue>(defaultContext);

export function useLiveSync(): LiveSyncContextValue {
  return useContext(LiveSyncContext);
}

function patchMessageAcrossCaches(qc: QueryClient, row: LiveMessageRow) {
  // Patch active thread message windows for this conversation
  qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["threadMessages", row.conversation_id] }, (old) => {
    if (!old) return old;
    return upsertMessageRow(old, row);
  });

  // Patch preview messages used by the Inbox conversation list
  qc.setQueriesData<LiveMessageRow[]>({ queryKey: ["allInboxMessages"] }, (old) => {
    if (!old) return old;
    return upsertMessageRow(old, row);
  });

  // Move the conversation to the top of cached conversation lists
  let foundInAnyList = false;
  qc.setQueriesData<LiveConversationRow[]>({ queryKey: ["conversations"] }, (old) => {
    if (!old) return old;
    const { rows, found } = bumpConversationUpdatedAt(old, row.conversation_id, row.created_at);
    if (found) foundInAnyList = true;
    return rows;
  });

  return foundInAnyList;
}

function formatLeadPlatformLabel(raw: string): string {
  switch (raw.toLowerCase()) {
    case "instagram":
      return "Instagram";
    case "tiktok":
      return "TikTok";
    case "facebook":
      return "Facebook";
    default:
      return "Social";
  }
}

function playSubtleNotificationChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.close().catch(() => undefined);
      return;
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.09);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
    osc.onended = () => {
      void ctx.close().catch(() => undefined);
    };
  } catch {
    // Audio playback is best-effort only
  }
}

function showBrowserNotificationForBanner(item: LiveBannerItem): void {
  if (typeof window === "undefined" || typeof Notification === "undefined") return;
  try {
    const note = new Notification(`${item.title} · ${item.channel}`, {
      body: item.preview,
      tag: `selliboo-${item.kind}-${item.targetId}`,
    });
    note.onclick = () => {
      try {
        window.focus();
        const dest =
          item.kind === "message"
            ? `/inbox?chat=${encodeURIComponent(item.targetId)}`
            : "/social-leads";
        if (window.location.pathname + window.location.search !== dest) {
          window.location.assign(dest);
        }
        note.close();
      } catch {
        // Ignore navigation errors inside restricted frames
      }
    };
  } catch {
    // Browser Notification API may throw in iframes or restricted contexts
  }
}

export function LiveSyncProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [userId, setUserId] = useState<string | null>(null);
  const [realtimeHealthy, setRealtimeHealthy] = useState(false);
  const [banner, setBanner] = useState<LiveBannerItem | null>(null);

  const activeChatIdRef = useRef<string | null>(null);
  const activeLeadIdRef = useRef<string | null>(null);
  const seenBannerIdsRef = useRef<Set<string>>(new Set());
  const polledSeenMsgIdsRef = useRef<Set<string>>(new Set());
  const polledInitializedRef = useRef(false);
  const bannerTimerRef = useRef<number | null>(null);
  const lastCatchUpRef = useRef(0);
  const realtimeHealthyRef = useRef(false);

  const { data: settingsData } = useQuery({
    queryKey: ["settingsWorkspace"],
    enabled: Boolean(userId),
    staleTime: 60_000,
    queryFn: fetchSettingsWorkspace,
  });

  const notifPrefsRef = useRef(resolveNotificationPrefs(settingsData));
  useEffect(() => {
    notifPrefsRef.current = resolveNotificationPrefs(settingsData);
  }, [settingsData]);

  useEffect(() => {
    realtimeHealthyRef.current = realtimeHealthy;
  }, [realtimeHealthy]);

  const dismissBanner = useCallback(() => {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
    setBanner(null);
  }, []);

  const showBanner = useCallback((item: LiveBannerItem | null) => {
    if (!item) return;
    setBanner(item);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBanner((cur) => (cur?.id === item.id ? null : cur));
      bannerTimerRef.current = null;
    }, 6500);
  }, []);

  const handleInboundCustomerMessage = useCallback(
    async (msg: LiveMessageRow, options?: { fromPoll?: boolean }) => {
      const foundConvo = patchMessageAcrossCaches(qc, msg);
      if (!foundConvo || options?.fromPoll) {
        void qc.invalidateQueries({ queryKey: ["conversations"] });
      }
      void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
      if (options?.fromPoll) {
        void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      }

      const prefs = notifPrefsRef.current;
      if (!prefs.newMessageAlert) return;

      const onInbox =
        typeof window !== "undefined" && window.location.pathname.startsWith("/inbox");
      const activeChat = onInbox ? activeChatIdRef.current : null;

      let senderTitle = "Customer message";
      let channelLabel = "Inbox";
      let foundMeta = false;
      const cachedLists = qc.getQueriesData<LiveConversationRow[]>({
        queryKey: ["conversations"],
      });
      for (const [, rows] of cachedLists) {
        const hit = rows?.find((r) => r.id === msg.conversation_id);
        if (hit) {
          senderTitle = hit.customer_name;
          channelLabel = hit.channel;
          foundMeta = true;
          break;
        }
      }

      if (!foundMeta && msg.conversation_id) {
        try {
          const { data: convoRow } = await supabase
            .from("conversations")
            .select("customer_name,channel")
            .eq("id", msg.conversation_id)
            .maybeSingle();
          if (convoRow) {
            senderTitle = convoRow.customer_name || senderTitle;
            channelLabel = convoRow.channel || channelLabel;
          }
        } catch {
          // Keep fallback labels when lookup fails
        }
      }

      const item = createLiveBannerItem({
        id: msg.id,
        kind: "message",
        title: senderTitle,
        channel: channelLabel,
        preview: createMessagePreview(msg.body),
        targetId: msg.conversation_id,
        activeChatId: activeChat,
        seenIds: seenBannerIdsRef.current,
        createdAt: msg.created_at,
      });

      if (!item) return;

      showBanner(item);
      playSubtleNotificationChime();

      if (typeof document !== "undefined" && typeof Notification !== "undefined") {
        const allowBrowserPush = shouldTriggerBrowserNotification({
          pushEnabled: prefs.pushEnabled,
          newMessageAlert: prefs.newMessageAlert,
          permission: Notification.permission,
          visibilityState: document.visibilityState,
          hasFocus: typeof document.hasFocus === "function" ? document.hasFocus() : true,
        });
        if (allowBrowserPush) {
          showBrowserNotificationForBanner(item);
        }
      }
    },
    [qc, showBanner],
  );

  const setActiveChatId = useCallback((chatId: string | null) => {
    activeChatIdRef.current = chatId;
    if (chatId) {
      setBanner((cur) => (cur?.kind === "message" && cur.targetId === chatId ? null : cur));
    }
  }, []);

  const setActiveLeadId = useCallback((leadId: string | null) => {
    activeLeadIdRef.current = leadId;
    if (leadId) {
      setBanner((cur) => (cur?.kind === "lead" && cur.targetId === leadId ? null : cur));
    }
  }, []);

  // Track authenticated user for user-scoped Realtime channel
  useEffect(() => {
    let active = true;
    void supabase.auth.getUser().then(({ data }) => {
      if (active) setUserId(data.user?.id ?? null);
    });

    const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextId = session?.user?.id ?? null;
      setUserId(nextId);
      if (!nextId) {
        setRealtimeHealthy(false);
        dismissBanner();
        seenBannerIdsRef.current.clear();
        polledSeenMsgIdsRef.current.clear();
        polledInitializedRef.current = false;
      }
    });

    return () => {
      active = false;
      authSub.subscription.unsubscribe();
    };
  }, [dismissBanner]);

  // Cross-tab instant BroadcastChannel sync (zero extra network requests for patched state)
  useEffect(() => {
    if (!userId) return;
    return subscribeLiveSyncBroadcast((event) => {
      if (event.type === "inbox:message") {
        patchMessageAcrossCaches(qc, event.message);
        if (event.threadMeta) {
          qc.setQueryData<InboxWorkspaceQueryData>(["inboxWorkspace"], (old) =>
            old
              ? {
                  ...old,
                  workspace: patchInboxThreadMeta(
                    old.workspace,
                    event.message.conversation_id,
                    event.threadMeta!,
                  ),
                }
              : old,
          );
        }
        if (event.message.sender === "customer") {
          void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
        }
        return;
      }
      if (event.type === "inbox:whisper") {
        if (event.threadMeta) {
          qc.setQueryData<InboxWorkspaceQueryData>(["inboxWorkspace"], (old) =>
            old
              ? {
                  ...old,
                  workspace: patchInboxThreadMeta(
                    old.workspace,
                    event.conversationId,
                    event.threadMeta!,
                  ),
                }
              : old,
          );
        } else {
          void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
        }
        return;
      }
      if (event.type === "inbox:conversation") {
        void qc.invalidateQueries({ queryKey: ["conversations"] });
        void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
        return;
      }
      if (event.type === "social:updated") {
        if (event.leadId || event.updatedLead) {
          qc.setQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"], (old) =>
            old
              ? patchSocialLeadInWorkspace(old, {
                  leadId: event.leadId ?? event.updatedLead!.id,
                  ...(event.status ? { status: event.status } : {}),
                  ...(event.productId !== undefined ? { productId: event.productId } : {}),
                  ...(event.applyProductToPost !== undefined
                    ? { applyProductToPost: event.applyProductToPost }
                    : {}),
                  ...(event.updatedLead ? { updatedLead: event.updatedLead } : {}),
                })
              : old,
          );
        }
        void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
        void qc.invalidateQueries({ queryKey: ["socialLeadsWorkspace"] });
        return;
      }
      if (event.type === "badges:refresh") {
        void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
        void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
      }
    });
  }, [qc, userId]);

  // Single persistent user-scoped Supabase Realtime channel + tab catch-up
  useEffect(() => {
    if (!userId) return;

    let threadMetaTimer: number | null = null;
    let socialTimer: number | null = null;
    let ordersTimer: number | null = null;

    const scheduleThreadMetaRefresh = () => {
      if (threadMetaTimer !== null) window.clearTimeout(threadMetaTimer);
      threadMetaTimer = window.setTimeout(() => {
        threadMetaTimer = null;
        void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      }, 200);
    };

    const scheduleSocialRefresh = () => {
      if (socialTimer !== null) window.clearTimeout(socialTimer);
      socialTimer = window.setTimeout(() => {
        socialTimer = null;
        void qc.invalidateQueries({ queryKey: ["socialLeadsWorkspace"] });
        void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
      }, 200);
    };

    const scheduleOrdersRefresh = () => {
      if (ordersTimer !== null) window.clearTimeout(ordersTimer);
      ordersTimer = window.setTimeout(() => {
        ordersTimer = null;
        void qc.invalidateQueries({ queryKey: ["orders"] });
      }, 250);
    };

    const userFilter = `user_id=eq.${userId}`;

    const channel = supabase
      .channel(`selliboo-live-${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "conversations", filter: userFilter },
        (payload) => {
          const eventType = payload.eventType;
          if (eventType === "DELETE") {
            const oldRow = payload.old as Partial<LiveConversationRow> | null;
            if (oldRow?.id) {
              qc.setQueriesData<LiveConversationRow[]>({ queryKey: ["conversations"] }, (old) =>
                old ? old.filter((r) => r.id !== oldRow.id) : old,
              );
            }
            void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
            return;
          }

          const newRow = payload.new as Partial<LiveConversationRow> | null;
          if (newRow?.id && newRow.updated_at && newRow.customer_name && newRow.channel && newRow.mode) {
            const fullRow = newRow as LiveConversationRow;
            qc.setQueriesData<LiveConversationRow[]>({ queryKey: ["conversations"] }, (old) =>
              old ? upsertConversationRow(old, fullRow) : old,
            );
          } else {
            void qc.invalidateQueries({ queryKey: ["conversations"] });
          }

          const prevMode = (payload.old as Partial<LiveConversationRow> | null)?.mode;
          if (eventType === "INSERT" || prevMode !== newRow?.mode) {
            void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages", filter: userFilter },
        (payload) => {
          const row = payload.new as Partial<LiveMessageRow> | null;
          if (!row?.id || !row.conversation_id || !row.created_at) {
            void qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
            void qc.invalidateQueries({ queryKey: ["threadMessages"] });
            return;
          }

          const msg: LiveMessageRow = {
            id: row.id,
            conversation_id: row.conversation_id,
            sender: row.sender ?? "customer",
            body: row.body ?? "",
            created_at: row.created_at,
          };

          if (msg.sender === "customer") {
            void handleInboundCustomerMessage(msg);
          } else {
            const foundConvo = patchMessageAcrossCaches(qc, msg);
            if (!foundConvo) {
              void qc.invalidateQueries({ queryKey: ["conversations"] });
            }
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "orders", filter: userFilter },
        scheduleOrdersRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tenant_inbox_threads", filter: userFilter },
        scheduleThreadMetaRefresh,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tenant_social_leads", filter: userFilter },
        (payload) => {
          scheduleSocialRefresh();
          if (payload.eventType === "INSERT") {
            const row = payload.new as {
              lead_id?: string;
              platform?: string;
              author_name?: string;
              status?: string;
              created_at?: string;
              payload?: Record<string, unknown>;
            } | null;
            if (!row?.lead_id) return;
            const status = String(row.payload?.["status"] ?? row.status ?? "pending");
            if (status !== "pending") return;

            const onSocial =
              typeof window !== "undefined" && window.location.pathname.startsWith("/social-leads");
            const activeLead = onSocial ? activeLeadIdRef.current : null;
            const commenterHandle = String(
              row.payload?.["commenterHandle"] ?? row.author_name ?? "New lead",
            );
            const commentText = String(row.payload?.["commentText"] ?? "New buying comment");

            showBanner(
              createLiveBannerItem({
                id: row.lead_id,
                kind: "lead",
                title: commenterHandle,
                channel: formatLeadPlatformLabel(String(row.platform ?? "")),
                preview:
                  commentText.length > 88 ? `${commentText.slice(0, 87).trimEnd()}…` : commentText,
                targetId: row.lead_id,
                activeLeadId: activeLead,
                seenIds: seenBannerIdsRef.current,
                createdAt: row.created_at,
              }),
            );
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tenant_social_leads_meta", filter: userFilter },
        scheduleSocialRefresh,
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setRealtimeHealthy(true);
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setRealtimeHealthy(false);
        }
      });

    const runCatchUp = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastCatchUpRef.current < 1500) return;
      lastCatchUpRef.current = now;

      void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
      void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });

      if (typeof window !== "undefined") {
        const path = window.location.pathname;
        if (path.startsWith("/inbox")) {
          void qc.invalidateQueries({ queryKey: ["conversations"] });
          void qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
          void qc.invalidateQueries({ queryKey: ["threadMessages"] });
          void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
        } else if (path.startsWith("/social-leads")) {
          void qc.invalidateQueries({ queryKey: ["socialLeadsWorkspace"] });
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") runCatchUp();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", runCatchUp);
    window.addEventListener("online", runCatchUp);

    return () => {
      if (threadMetaTimer !== null) window.clearTimeout(threadMetaTimer);
      if (socialTimer !== null) window.clearTimeout(socialTimer);
      if (ordersTimer !== null) window.clearTimeout(ordersTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", runCatchUp);
      window.removeEventListener("online", runCatchUp);
      void supabase.removeChannel(channel);
    };
  }, [handleInboundCustomerMessage, qc, showBanner, userId]);

  // Fallback poller so customer replies still trigger live banners, chimes, and
  // browser notifications even when Supabase Realtime replication is unavailable.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    let timerId: number | null = null;
    let inFlight = false;

    const scheduleNext = () => {
      if (!active) return;
      if (timerId !== null) window.clearTimeout(timerId);
      const isVisible =
        typeof document === "undefined" || document.visibilityState === "visible";
      const prefs = notifPrefsRef.current;
      const delayMs = isVisible
        ? realtimeHealthyRef.current
          ? 25_000
          : 8_000
        : prefs.pushEnabled && prefs.newMessageAlert && !realtimeHealthyRef.current
          ? 20_000
          : 30_000;
      timerId = window.setTimeout(() => {
        void pollLatestReplies();
      }, delayMs);
    };

    const pollLatestReplies = async () => {
      if (!active || inFlight) {
        scheduleNext();
        return;
      }
      const isVisible =
        typeof document === "undefined" || document.visibilityState === "visible";
      const prefs = notifPrefsRef.current;
      if (!isVisible && !(prefs.pushEnabled && prefs.newMessageAlert)) {
        scheduleNext();
        return;
      }
      inFlight = true;
      try {
        const { data, error } = await supabase
          .from("messages")
          .select("id,conversation_id,sender,body,created_at")
          .eq("sender", "customer")
          .order("created_at", { ascending: false })
          .limit(15);

        if (!active || error || !data) return;

        const { newMessages, nextSeenIds } = detectNewInboundMessages(
          polledSeenMsgIdsRef.current,
          data,
          polledInitializedRef.current,
        );
        polledSeenMsgIdsRef.current = nextSeenIds;
        polledInitializedRef.current = true;

        for (const msg of newMessages) {
          void handleInboundCustomerMessage(msg, { fromPoll: true });
        }
      } catch {
        // Ignore transient poll errors; next tick retries cleanly
      } finally {
        inFlight = false;
        scheduleNext();
      }
    };

    void pollLatestReplies();

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        void pollLatestReplies();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);

    return () => {
      active = false;
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
    };
  }, [handleInboundCustomerMessage, userId]);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  const value = useMemo<LiveSyncContextValue>(
    () => ({
      realtimeHealthy,
      banner,
      dismissBanner,
      setActiveChatId,
      setActiveLeadId,
    }),
    [realtimeHealthy, banner, dismissBanner, setActiveChatId, setActiveLeadId],
  );

  return <LiveSyncContext.Provider value={value}>{children}</LiveSyncContext.Provider>;
}
