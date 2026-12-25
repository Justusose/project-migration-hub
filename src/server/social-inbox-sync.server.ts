import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import { META_GRAPH_API_VERSION } from "../lib/meta-permissions";
import {
  isSafeHttpOrLocalUrl,
  serializeMediaToken,
  type InboxMessageDelivery,
} from "../lib/storefront-types";
import {
  bindConversationCustomerIdentity,
  findConversationIdForCustomerIdentity,
  getTenantChannels,
  getTenantInboxWorkspace,
  recordInboxMessageDelivery,
  saveTenantExternalContactIdentity,
  updateTenantThreadMeta,
} from "./storefront-store.server";

interface GraphParticipant {
  id?: string;
  name?: string;
  username?: string;
}

interface GraphAttachment {
  mime_type?: string;
  file_url?: string;
  image_data?: { url?: string };
  video_data?: { url?: string };
  name?: string;
}

interface GraphMessage {
  id?: string;
  message?: string;
  created_time?: string;
  from?: GraphParticipant;
  attachments?: { data?: GraphAttachment[] };
}

interface GraphConversation {
  id?: string;
  updated_time?: string;
  participants?: { data?: GraphParticipant[] };
  messages?: { data?: GraphMessage[] };
}

interface GraphConversationsResponse {
  data?: GraphConversation[];
  error?: { message?: string; code?: number };
}

export interface ChannelSocialSyncResult {
  connected: boolean;
  checkedConversations: number;
  importedMessages: number;
  error?: string | undefined;
}

export interface SocialInboxSyncSummary {
  ok: true;
  importedCount: number;
  channels: {
    instagram: ChannelSocialSyncResult;
    facebook: ChannelSocialSyncResult;
  };
}

function buildGraphMessageBody(msg: GraphMessage, channelLabel: "Instagram" | "Facebook"): string {
  const mediaTokens: string[] = [];
  for (const att of msg.attachments?.data ?? []) {
    const url = att.image_data?.url?.trim() || att.file_url?.trim() || "";
    const mime = (att.mime_type || "").toLowerCase();
    if (url && isSafeHttpOrLocalUrl(url)) {
      if (mime.startsWith("image/") || att.image_data?.url) {
        mediaTokens.push(
          serializeMediaToken({
            kind: "image",
            url,
            mimeType: mime || "image/jpeg",
            label: `${channelLabel} image`,
          }),
        );
      } else if (mime.startsWith("audio/")) {
        mediaTokens.push(
          serializeMediaToken({
            kind: "audio",
            url,
            mimeType: mime || "audio/mp4",
            label: `${channelLabel} voice note`,
          }),
        );
      }
    }
  }
  const rawText = (msg.message ?? "").trim();
  const fallback =
    !rawText && mediaTokens.length === 0 && (msg.attachments?.data?.length ?? 0) > 0
      ? `[media sent on ${channelLabel}]`
      : "";
  return [...mediaTokens, rawText || fallback].filter(Boolean).join("\n");
}

function hasRecentMatchingMessage(
  existing: Array<{ sender: string; body: string; created_at: string }>,
  body: string,
  createdTimeMs: number,
): boolean {
  const normBody = body.trim();
  if (!normBody) return false;
  return existing.some((row) => {
    if (row.sender !== "customer" || row.body.trim() !== normBody) return false;
    if (!Number.isFinite(createdTimeMs)) return true;
    const rowMs = Date.parse(row.created_at);
    if (!Number.isFinite(rowMs)) return false;
    return Math.abs(rowMs - createdTimeMs) <= 5 * 60 * 1000;
  });
}

async function syncSingleMetaChannel(params: {
  userId: string;
  db: SupabaseClient<Database>;
  provider: "instagram" | "facebook";
  channelLabel: "Instagram" | "Facebook";
  endpointUrl: string;
  accessToken: string;
  ownIds: Set<string>;
  identityAssetId: string;
}): Promise<ChannelSocialSyncResult> {
  const { userId, db, provider, channelLabel, endpointUrl, accessToken, ownIds, identityAssetId } =
    params;

  let res: Response;
  try {
    res = await fetch(endpointUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
    });
  } catch (err) {
    return {
      connected: true,
      checkedConversations: 0,
      importedMessages: 0,
      error: err instanceof Error ? err.message : `Could not reach ${channelLabel} API.`,
    };
  }

  let json: GraphConversationsResponse = {};
  try {
    json = (await res.json()) as GraphConversationsResponse;
  } catch {
    return {
      connected: true,
      checkedConversations: 0,
      importedMessages: 0,
      error: `${channelLabel} returned an unreadable response (${res.status}).`,
    };
  }

  if (!res.ok || json.error) {
    return {
      connected: true,
      checkedConversations: 0,
      importedMessages: 0,
      error: json.error?.message || `${channelLabel} sync failed (${res.status}).`,
    };
  }

  const graphConvos = Array.isArray(json.data) ? json.data : [];
  let importedMessages = 0;
  let firstWriteError: string | undefined;
  const ws = await getTenantInboxWorkspace(userId);

  for (const gConvo of graphConvos) {
    const participants = gConvo.participants?.data ?? [];
    const customerParticipant = participants.find((p) => {
      const pid = p.id?.trim() ?? "";
      return pid && !ownIds.has(pid);
    });
    const remoteMsgs = (gConvo.messages?.data ?? [])
      .filter((m) => Boolean(m.id?.trim()))
      .sort((a, b) => {
        const am = a.created_time ? Date.parse(a.created_time) : 0;
        const bm = b.created_time ? Date.parse(b.created_time) : 0;
        return am - bm;
      });

    const fallbackCustomer =
      customerParticipant ??
      remoteMsgs.find((m) => {
        const fid = m.from?.id?.trim() ?? "";
        return fid && !ownIds.has(fid);
      })?.from;
    const customerScopedId = fallbackCustomer?.id?.trim() ?? "";
    if (!customerScopedId || ownIds.has(customerScopedId)) continue;

    const inboundMsgs = remoteMsgs.filter((m) => {
      const fid = m.from?.id?.trim() ?? "";
      return fid === customerScopedId && !ownIds.has(fid);
    });
    if (inboundMsgs.length === 0) continue;

    const senderHandle = fallbackCustomer?.username?.trim()
      ? `@${fallbackCustomer.username.trim().replace(/^@/, "")}`
      : undefined;
    const explicitName = fallbackCustomer?.name?.trim() || senderHandle || "";
    const identity = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: provider,
      assetId: identityAssetId,
      providerScopedId: customerScopedId,
      displayName: explicitName,
      handle: senderHandle,
    });
    if (!identity) continue;

    let conversationId: string | null = null;
    const boundId = await findConversationIdForCustomerIdentity(userId, identity.id);
    if (boundId) {
      const { data: owned } = await db
        .from("conversations")
        .select("id")
        .eq("id", boundId)
        .eq("user_id", userId)
        .maybeSingle();
      if (owned?.id) conversationId = owned.id;
    }

    const threadDeliveries = conversationId
      ? (ws.threadMeta[conversationId]?.messageDeliveries ?? {})
      : {};
    const seenProviderIds = new Set(
      Object.values(threadDeliveries)
        .map((d) => d.providerMessageId?.trim())
        .filter((v): v is string => Boolean(v)),
    );

    const existingRows = conversationId
      ? (
          (
            await db
              .from("messages")
              .select("id,sender,body,created_at")
              .eq("conversation_id", conversationId)
              .eq("user_id", userId)
              .order("created_at", { ascending: false })
              .limit(40)
          ).data ?? []
        )
      : [];

    const customerName =
      explicitName || identity.displayName?.trim() || `${channelLabel} ${customerScopedId.slice(-6)}`;
    let latestInboundIso: string | null = null;
    let convoChanged = false;

    for (const m of inboundMsgs) {
      const mid = m.id!.trim();
      if (seenProviderIds.has(mid)) continue;

      const body = buildGraphMessageBody(m, channelLabel);
      if (!body) continue;

      const msgCreatedMs = m.created_time ? Date.parse(m.created_time) : NaN;
      const msgCreatedIso = Number.isFinite(msgCreatedMs)
        ? new Date(msgCreatedMs).toISOString()
        : new Date().toISOString();

      if (hasRecentMatchingMessage(existingRows, body, msgCreatedMs)) {
        seenProviderIds.add(mid);
        continue;
      }

      if (!conversationId) {
        const { data: insertedConvo, error: convoErr } = await db
          .from("conversations")
          .insert({
            user_id: userId,
            customer_name: customerName,
            channel: channelLabel,
            mode: "you",
            updated_at: msgCreatedIso,
          })
          .select("id")
          .single();
        if (convoErr || !insertedConvo?.id) {
          firstWriteError ??= convoErr?.message || `Could not save ${channelLabel} conversation.`;
          break;
        }
        conversationId = insertedConvo.id;
        await bindConversationCustomerIdentity({
          userId,
          conversationId,
          identity,
        });
      }

      const { data: insertedMsg, error: msgErr } = await db
        .from("messages")
        .insert({
          conversation_id: conversationId,
          user_id: userId,
          sender: "customer",
          body,
        })
        .select("id")
        .single();
      if (msgErr || !insertedMsg?.id) {
        firstWriteError ??= msgErr?.message || `Could not save ${channelLabel} reply.`;
        continue;
      }

      existingRows.push({ id: insertedMsg.id, sender: "customer", body, created_at: msgCreatedIso });
      seenProviderIds.add(mid);
      importedMessages += 1;
      convoChanged = true;

      if (!latestInboundIso || Date.parse(msgCreatedIso) > Date.parse(latestInboundIso)) {
        latestInboundIso = msgCreatedIso;
      }

      const delivery: InboxMessageDelivery = {
        messageId: insertedMsg.id,
        conversationId,
        status: "delivered",
        provider,
        providerMessageId: mid,
        attemptCount: 1,
        deliveredAt: msgCreatedIso,
        updatedAt: new Date().toISOString(),
      };
      await recordInboxMessageDelivery(userId, conversationId, delivery, {
        statusLabel: "needs_action",
      });
    }

    if (convoChanged && conversationId && latestInboundIso) {
      await db
        .from("conversations")
        .update({ mode: "you", updated_at: latestInboundIso })
        .eq("id", conversationId)
        .eq("user_id", userId);

      const prevCustomerAt = ws.threadMeta[conversationId]?.lastCustomerMessageAt;
      const shouldAdvanceWindow =
        !prevCustomerAt || Date.parse(latestInboundIso) > Date.parse(prevCustomerAt);
      if (shouldAdvanceWindow) {
        await updateTenantThreadMeta(userId, conversationId, {
          lastCustomerMessageAt: latestInboundIso,
          statusLabel: "needs_action",
        });
      }
    }
  }

  return {
    connected: true,
    checkedConversations: graphConvos.length,
    importedMessages,
    ...(firstWriteError ? { error: firstWriteError } : {}),
  };
}

export async function syncSocialInboxReplies(
  userId: string,
  db: SupabaseClient<Database>,
): Promise<SocialInboxSyncSummary> {
  const channels = await getTenantChannels(userId);
  const fields = encodeURIComponent(
    "id,updated_time,participants,messages.limit(20){id,message,from,to,created_time,attachments}",
  );

  let igResult: ChannelSocialSyncResult = {
    connected: false,
    checkedConversations: 0,
    importedMessages: 0,
  };
  let fbResult: ChannelSocialSyncResult = {
    connected: false,
    checkedConversations: 0,
    importedMessages: 0,
  };

  const ig = channels?.instagram;
  if (ig?.connected && ig.accessToken) {
    const isDirect = ig.authProvider === "instagram_login";
    const igAccountId = (ig.accountId || "").trim();
    const igLinkedPageId = (ig.linkedPageId || "").trim();
    const endpointUrl = isDirect
      ? `https://graph.instagram.com/${META_GRAPH_API_VERSION}/me/conversations?platform=instagram&fields=${fields}&limit=15`
      : igLinkedPageId
        ? `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(igLinkedPageId)}/conversations?platform=instagram&fields=${fields}&limit=15`
        : "";
    if (endpointUrl && igAccountId) {
      const ownIds = new Set([igAccountId, igLinkedPageId].filter(Boolean));
      igResult = await syncSingleMetaChannel({
        userId,
        db,
        provider: "instagram",
        channelLabel: "Instagram",
        endpointUrl,
        accessToken: ig.accessToken,
        ownIds,
        identityAssetId: igAccountId,
      });
    } else if (!endpointUrl) {
      igResult = {
        connected: true,
        checkedConversations: 0,
        importedMessages: 0,
        error: "Instagram Page link is missing; reconnect Instagram to pull DM replies.",
      };
    }
  }

  const fb = channels?.facebook;
  if (fb?.connected && fb.accessToken && fb.pageId) {
    const pageId = fb.pageId.trim();
    const endpointUrl = `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}/conversations?platform=messenger&fields=${fields}&limit=15`;
    fbResult = await syncSingleMetaChannel({
      userId,
      db,
      provider: "facebook",
      channelLabel: "Facebook",
      endpointUrl,
      accessToken: fb.accessToken,
      ownIds: new Set([pageId]),
      identityAssetId: pageId,
    });
  }

  return {
    ok: true,
    importedCount: igResult.importedMessages + fbResult.importedMessages,
    channels: {
      instagram: igResult,
      facebook: fbResult,
    },
  };
}
