import type { SocialLeadRecord, SocialLeadStatus, SocialLeadsWorkspaceResponse } from "@/lib/social-leads";
import { parseInboxMessageBody, type InboxThreadMeta, type TenantInboxWorkspacePublic } from "@/lib/storefront-types";

export const LIVE_SYNC_CHANNEL_NAME = "selliboo-live-sync";

export interface LiveMessageRow {
  id: string;
  conversation_id: string;
  sender: string;
  body: string;
  created_at: string;
}

export interface LiveConversationRow {
  id: string;
  channel: string;
  created_at: string;
  customer_name: string;
  mode: string;
  updated_at: string;
  user_id: string;
}

export interface LiveBannerItem {
  id: string;
  kind: "message" | "lead";
  title: string;
  channel: string;
  preview: string;
  targetId: string;
  createdAt: string;
}

export type LiveSyncBroadcastEvent =
  | {
      type: "inbox:message";
      message: LiveMessageRow;
      threadMeta?: InboxThreadMeta | undefined;
    }
  | {
      type: "inbox:whisper";
      conversationId: string;
      threadMeta?: InboxThreadMeta | undefined;
    }
  | {
      type: "inbox:conversation";
      conversationId?: string | undefined;
    }
  | {
      type: "social:updated";
      leadId?: string | undefined;
      status?: SocialLeadStatus | undefined;
      productId?: string | null | undefined;
      applyProductToPost?: boolean | undefined;
      updatedLead?: SocialLeadRecord | undefined;
    }
  | {
      type: "badges:refresh";
    };

/**
 * Adaptive polling helper: pauses completely while the browser tab is hidden,
 * runs a relaxed safety-net poll when Realtime is SUBSCRIBED, and falls back to
 * a brisk visible-only poll when Realtime replication or the socket is degraded.
 */
export function getVisiblePollInterval(
  realtimeHealthy: boolean,
  healthyMs: number,
  fallbackMs: number,
): () => number | false {
  return () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return false;
    }
    return realtimeHealthy ? healthyMs : fallbackMs;
  };
}

export function isNearScrollBottom(
  metrics: { scrollHeight: number; scrollTop: number; clientHeight: number },
  thresholdPx = 120,
): boolean {
  const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceFromBottom <= thresholdPx;
}

function compareMessagesAsc<T extends Pick<LiveMessageRow, "id" | "created_at">>(a: T, b: T): number {
  const aMs = new Date(a.created_at).getTime();
  const bMs = new Date(b.created_at).getTime();
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return aMs - bMs;
  }
  return a.id.localeCompare(b.id);
}

/**
 * Idempotently inserts or updates a message row and optionally replaces an
 * optimistic temporary row (e.g. `temp_...`) without duplicating it even if
 * a Realtime INSERT arrives before the HTTP response.
 */
export function upsertMessageRow<T extends LiveMessageRow>(
  existing: T[],
  incoming: T,
  options?: { replaceTempId?: string | undefined },
): T[] {
  const replaceId = options?.replaceTempId;
  const next: T[] = [];
  let replaced = false;

  for (const row of existing) {
    if (replaceId && row.id === replaceId) {
      // Skip temp row; incoming row will be added once below (unless already present).
      continue;
    }
    if (row.id === incoming.id) {
      next.push(incoming);
      replaced = true;
    } else {
      next.push(row);
    }
  }

  if (!replaced) {
    next.push(incoming);
  }

  return next.sort(compareMessagesAsc);
}

export function removeMessageById<T extends { id: string }>(existing: T[], id: string): T[] {
  const next = existing.filter((row) => row.id !== id);
  return next.length === existing.length ? existing : next;
}

/**
 * Idempotently inserts or updates a conversation row and keeps newest threads first.
 */
export function upsertConversationRow<T extends LiveConversationRow>(existing: T[], incoming: T): T[] {
  const next = existing.filter((row) => row.id !== incoming.id);
  next.push(incoming);
  next.sort((a, b) => {
    const aMs = new Date(a.updated_at).getTime();
    const bMs = new Date(b.updated_at).getTime();
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return bMs - aMs;
    }
    return b.id.localeCompare(a.id);
  });
  return next;
}

export function bumpConversationUpdatedAt<T extends { id: string; updated_at: string }>(
  existing: T[],
  conversationId: string,
  updatedAt: string,
): { rows: T[]; found: boolean } {
  let found = false;
  const next = existing.map((row) => {
    if (row.id !== conversationId) return row;
    found = true;
    const prevMs = new Date(row.updated_at).getTime();
    const nextMs = new Date(updatedAt).getTime();
    if (Number.isFinite(prevMs) && Number.isFinite(nextMs) && prevMs >= nextMs) {
      return row;
    }
    return { ...row, updated_at: updatedAt };
  });

  if (!found) return { rows: existing, found: false };

  next.sort((a, b) => {
    const aMs = new Date(a.updated_at).getTime();
    const bMs = new Date(b.updated_at).getTime();
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return bMs - aMs;
    }
    return b.id.localeCompare(a.id);
  });

  return { rows: next, found: true };
}

export function patchInboxThreadMeta(
  workspace: TenantInboxWorkspacePublic,
  conversationId: string,
  threadMeta: InboxThreadMeta,
): TenantInboxWorkspacePublic {
  return {
    ...workspace,
    threadMeta: {
      ...workspace.threadMeta,
      [conversationId]: threadMeta,
    },
  };
}

/**
 * Applies an optimistic or server-confirmed social lead update to the cached
 * SocialLeadsWorkspaceResponse and keeps post counts + headline metrics aligned.
 */
export function patchSocialLeadInWorkspace(
  workspace: SocialLeadsWorkspaceResponse,
  params: {
    leadId: string;
    status?: SocialLeadStatus | undefined;
    productId?: string | null | undefined;
    applyProductToPost?: boolean | undefined;
    updatedLead?: SocialLeadRecord | undefined;
    repliedAt?: string | undefined;
  },
): SocialLeadsWorkspaceResponse {
  const target = workspace.leads.find((l) => l.id === params.leadId);
  if (!target && !params.updatedLead) return workspace;

  const targetKey = target ? `${target.platform}:${target.postId}` : "";
  const linkedProduct =
    params.productId && params.productId.length > 0
      ? workspace.catalogProducts.find((p) => p.id === params.productId) ?? null
      : null;

  const nowIso = new Date().toISOString();
  const nextLeads = workspace.leads.map((lead) => {
    if (lead.id === params.leadId) {
      if (params.updatedLead) {
        return params.updatedLead;
      }
      const next: SocialLeadRecord = {
        ...lead,
        updatedAt: nowIso,
      };
      if (params.status) {
        next.status = params.status;
        if (
          (params.status === "replied_dm" || params.status === "replied_public") &&
          !next.repliedAt
        ) {
          next.repliedAt = params.repliedAt ?? nowIso;
        }
      }
      if (params.productId !== undefined) {
        if (linkedProduct) {
          next.productId = linkedProduct.id;
          next.productName = linkedProduct.name;
          next.productPrice = linkedProduct.price;
        } else {
          delete next.productId;
          delete next.productName;
          delete next.productPrice;
        }
      }
      return next;
    }

    if (
      params.applyProductToPost &&
      params.productId !== undefined &&
      targetKey &&
      `${lead.platform}:${lead.postId}` === targetKey
    ) {
      const next: SocialLeadRecord = {
        ...lead,
        updatedAt: nowIso,
      };
      if (linkedProduct) {
        next.productId = linkedProduct.id;
        next.productName = linkedProduct.name;
        next.productPrice = linkedProduct.price;
      } else {
        delete next.productId;
        delete next.productName;
        delete next.productPrice;
      }
      return next;
    }

    return lead;
  });

  if (!target && params.updatedLead) {
    nextLeads.unshift(params.updatedLead);
  }

  let activeLeadsCount = 0;
  let handledCount = 0;
  let potentialPipelineValue = 0;
  let pricedLeadCount = 0;
  const postPendingCounts = new Map<string, number>();

  for (const lead of nextLeads) {
    const postKey = `${lead.platform}:${lead.postId}`;
    if (lead.status === "pending") {
      activeLeadsCount++;
      postPendingCounts.set(postKey, (postPendingCounts.get(postKey) ?? 0) + 1);
      if (typeof lead.productPrice === "number" && lead.productPrice > 0) {
        potentialPipelineValue += lead.productPrice;
        pricedLeadCount++;
      }
    } else if (lead.status !== "dismissed") {
      handledCount++;
    }
  }

  const nextPosts = workspace.posts.map((post) => {
    const postKey = `${post.platform}:${post.postId}`;
    const nextPending = postPendingCounts.get(postKey) ?? 0;
    const shouldPatchProduct =
      params.applyProductToPost && params.productId !== undefined && postKey === targetKey;

    if (!shouldPatchProduct && post.pendingCount === nextPending) return post;
    if (!shouldPatchProduct) {
      return { ...post, pendingCount: nextPending };
    }
    if (linkedProduct) {
      return {
        ...post,
        pendingCount: nextPending,
        productId: linkedProduct.id,
        productName: linkedProduct.name,
        productPrice: linkedProduct.price,
      };
    }
    const { productId: _pid, productName: _pname, productPrice: _pprice, ...rest } = post;
    void _pid;
    void _pname;
    void _pprice;
    return {
      ...rest,
      pendingCount: nextPending,
    };
  });

  return {
    ...workspace,
    leads: nextLeads,
    posts: nextPosts,
    metrics: {
      ...workspace.metrics,
      activeLeadsCount,
      totalLeadsCount: nextLeads.length,
      handledCount,
      potentialPipelineValue,
      pricedLeadCount,
    },
  };
}

export function createMessagePreview(rawBody: string, maxLen = 88): string {
  const parsed = parseInboxMessageBody(rawBody || "");
  const cleanText = parsed.text.replace(/\s+/g, " ").trim();
  if (cleanText) {
    return cleanText.length > maxLen ? `${cleanText.slice(0, maxLen - 1).trimEnd()}…` : cleanText;
  }
  if (parsed.media.length > 0) {
    const first = parsed.media[0];
    return first?.kind === "audio" ? "Voice note" : "Photo attachment";
  }
  return "New message";
}

export function createLiveBannerItem(params: {
  id: string;
  kind: "message" | "lead";
  title: string;
  channel: string;
  preview: string;
  targetId: string;
  activeChatId?: string | null | undefined;
  activeLeadId?: string | null | undefined;
  seenIds: Set<string>;
  createdAt?: string | undefined;
}): LiveBannerItem | null {
  const dedupeKey = `${params.kind}:${params.id}`;
  if (params.seenIds.has(dedupeKey)) return null;

  if (params.kind === "message" && params.activeChatId && params.activeChatId === params.targetId) {
    params.seenIds.add(dedupeKey);
    return null;
  }
  if (params.kind === "lead" && params.activeLeadId && params.activeLeadId === params.targetId) {
    params.seenIds.add(dedupeKey);
    return null;
  }

  params.seenIds.add(dedupeKey);
  if (params.seenIds.size > 200) {
    const oldest = params.seenIds.values().next().value;
    if (oldest) params.seenIds.delete(oldest);
  }

  return {
    id: dedupeKey,
    kind: params.kind,
    title: params.title.trim() || (params.kind === "message" ? "New message" : "New social lead"),
    channel: params.channel,
    preview: params.preview.trim() || (params.kind === "message" ? "New message received" : "New buying comment"),
    targetId: params.targetId,
    createdAt: params.createdAt ?? new Date().toISOString(),
  };
}

/**
 * Compares the latest polled message rows against previously seen IDs.
 * On the initial baseline load (`initialized === false`), records IDs without
 * emitting alerts so opening the app never spams old history.
 */
export function detectNewInboundMessages<T extends LiveMessageRow>(
  prevSeenIds: Set<string>,
  latestRows: T[],
  initialized: boolean,
  maxSeenIds = 250,
): { newMessages: T[]; nextSeenIds: Set<string> } {
  const nextSeenIds = new Set(prevSeenIds);
  const newMessages: T[] = [];

  for (const row of latestRows) {
    if (!row?.id) continue;
    const isNew = !prevSeenIds.has(row.id);
    if (isNew) {
      nextSeenIds.add(row.id);
      if (initialized && row.sender === "customer") {
        newMessages.push(row);
      }
    }
  }

  while (nextSeenIds.size > maxSeenIds) {
    const oldest = nextSeenIds.values().next().value;
    if (!oldest) break;
    nextSeenIds.delete(oldest);
  }

  newMessages.sort(compareMessagesAsc);
  return { newMessages, nextSeenIds };
}

export function formatUnreadDocumentTitle(baseTitle: string, unreadCount: number): string {
  const cleanTitle = (baseTitle || "selliboo").replace(/^\(\d+\)\s+/, "").trim() || "selliboo";
  if (!Number.isFinite(unreadCount) || unreadCount <= 0) return cleanTitle;
  return `(${Math.floor(unreadCount)}) ${cleanTitle}`;
}

export function shouldTriggerBrowserNotification(params: {
  pushEnabled: boolean;
  newMessageAlert: boolean;
  permission: string;
  visibilityState: string;
  hasFocus: boolean;
}): boolean {
  if (!params.pushEnabled || !params.newMessageAlert) return false;
  if (params.permission !== "granted") return false;
  return params.visibilityState !== "visible" || !params.hasFocus;
}

export function resolveNotificationPrefs(
  settingsData:
    | { settings?: { notifications?: { pushEnabled?: boolean; newMessageAlert?: boolean } } }
    | null
    | undefined,
): { pushEnabled: boolean; newMessageAlert: boolean } {
  const prefs = settingsData?.settings?.notifications;
  return {
    pushEnabled: Boolean(prefs?.pushEnabled),
    newMessageAlert: prefs?.newMessageAlert !== false,
  };
}

let sharedBroadcastChannel: BroadcastChannel | null = null;

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!sharedBroadcastChannel) {
    try {
      sharedBroadcastChannel = new BroadcastChannel(LIVE_SYNC_CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedBroadcastChannel;
}

export function postLiveSyncBroadcast(event: LiveSyncBroadcastEvent): void {
  const ch = getBroadcastChannel();
  if (!ch) return;
  try {
    ch.postMessage(event);
  } catch {
    // Best-effort cross-tab notification
  }
}

export function subscribeLiveSyncBroadcast(
  handler: (event: LiveSyncBroadcastEvent) => void,
): () => void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return () => {};
  }
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(LIVE_SYNC_CHANNEL_NAME);
  } catch {
    return () => {};
  }
  const onMessage = (ev: MessageEvent<LiveSyncBroadcastEvent>) => {
    if (!ev.data || typeof ev.data !== "object" || !("type" in ev.data)) return;
    handler(ev.data);
  };
  ch.addEventListener("message", onMessage);
  return () => {
    ch?.removeEventListener("message", onMessage);
    ch?.close();
  };
}
