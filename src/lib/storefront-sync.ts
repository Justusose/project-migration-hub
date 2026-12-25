import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { withImpersonationFetch } from "@/lib/admin";
import { supabase } from "@/integrations/supabase/client";
import { getActiveAccessToken } from "@/lib/auth-session";
import { postLiveSyncBroadcast } from "@/lib/live-sync";
import {
  parseMfaChallengeDetail,
  type MfaChallengeDetail,
  type MfaStatusSnapshot,
} from "@/lib/mfa-security";
import type { UnifiedFourChannelDiagnosticsReport } from "@/lib/channel-diagnostics";
import type {
  AbandonedBagRecord,
  BillingWorkspaceState,
  BusinessProfileSettings,
  DeliveryAreaItem,
  InboxMessageDelivery,
  InboxQuickReply,
  InboxStaffMember,
  InboxSuggestedReply,
  InboxThreadMeta,
  NotificationPreferences,
  OrderDeliveryMethod,
  OrderLineItem,
  OrderPipelineRecord,
  OrderPipelineStage,
  OrderRefundFlag,
  PaymentRecord,
  PaymentsSetupConfig,
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  PrivacyGovernanceConfig,
  PublicStorefrontReview,
  RegionPreferences,
  StorefrontSnapshot,
  TenantChannelsPublicStatus,
  TenantInboxWorkspacePublic,
  TenantSettingsWorkspace,
  TenantStorefrontAnalytics,
  ThreadStatusLabel,
  WhatsAppTemplateDispatchRecord,
  WhatsAppTemplateItem,
} from "@/lib/storefront-types";
import type {
  CreateWhatsAppTemplateInput,
  WhatsApp24hWindowEvaluation,
  WhatsAppDeliveryStatus,
  WhatsAppTemplateContextSource,
} from "@/lib/whatsapp-templates";
import type {
  MetaRejectionGuidance,
  MetaTemplateTriggerKey,
  StarterPackReadiness,
} from "@/lib/meta-template-assistant";
import type {
  SocialContentItem,
  SocialContentMediaType,
  SocialContentWorkspaceResponse,
  SocialPublishPlatform,
  TikTokPostOptions,
} from "@/lib/social-content";
import type { HydratedPipelineOrder } from "@/lib/orders-pipeline";
import type {
  MerchantPayoutAccount,
  MerchantPayoutChange,
  MerchantSecurityNotification,
} from "@/lib/payout-security";
import type {
  HydratedPaymentRow,
  PaymentsWorkspaceSummary,
  PaystackBankOption,
  PaystackSettlementItem,
  PublicOrderDocument,
} from "@/lib/payments-ledger";
import type {
  CustomerFeedback,
  CustomerPreferences,
  DuplicateCustomerGroup,
  FollowUpDraftItem,
  FollowUpRule,
  FollowUpRuleAttribution,
  FollowUpRuleCategory,
  FollowUpSchedulePolicy,
  FollowUpTemplateSample,
  HydratedCustomer,
} from "@/lib/customers-followups";
import type {
  CatalogImportLog,
  CatalogMediaItem,
  CatalogProduct,
  CatalogSourceChannel,
  CatalogVariant,
  CatalogVariantOption,
  ImportedCatalogDraft,
} from "@/lib/catalog";
import type { InsightsAiBrief, InsightsRangeDays, InsightsWorkspaceResponse } from "@/lib/insights";
import type {
  SocialLeadPlatform,
  SocialLeadRecord,
  SocialLeadStatus,
  SocialLeadsWorkspaceResponse,
  SocialLeadThreadResponse,
} from "@/lib/social-leads";

export interface MineStorefrontResponse {
  storefront: StorefrontSnapshot | null;
  pendingOrders: PendingStorefrontOrder[];
  pendingInquiries: PendingStorefrontInquiry[];
  baseDomain?: string | undefined;
  envStatus: {
    geminiConfigured: boolean;
    paystackConfigured: boolean;
    whatsappConfigured: boolean;
    whatsappCloudApiConfigured?: boolean;
    storagePersistent?: boolean;
  };
}

export interface SendWhatsAppResponse {
  ok: boolean;
  sentViaCloudApi: boolean;
  cloudApiConfigured: boolean;
  cloudApiError?: string | undefined;
  whatsappUrl: string | null;
  finalMessage: string;
  paymentUrl: string | null;
}

async function getAccessToken(): Promise<string | null> {
  return getActiveAccessToken();
}

export async function fetchMyStorefrontState(): Promise<MineStorefrontResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/storefront/mine", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as MineStorefrontResponse;
}

export async function syncStorefrontSnapshotToServer(
  snapshot: StorefrontSnapshot,
): Promise<{ storefront?: StorefrontSnapshot | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to save your storefront." };

  const res = await withImpersonationFetch("/api/storefront/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(snapshot),
  });
  const json = (await res.json()) as { storefront?: StorefrontSnapshot; error?: string };
  if (!res.ok) return { error: json.error || "Could not sync storefront." };
  return { storefront: json.storefront };
}

export async function requestAiSection(payload: {
  prompt: string;
  shopName: string;
  businessType: string;
}): Promise<{
  section?: StorefrontSnapshot["sections"][number] | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to generate sections." };

  const res = await withImpersonationFetch("/api/ai/generate-section", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    section?: StorefrontSnapshot["sections"][number];
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not generate section." };
  return { section: json.section };
}

export async function sendWhatsAppOrBuildLink(payload: {
  customerName: string;
  customerPhone?: string | undefined;
  message?: string | undefined;
  orderNumber?: number | undefined;
  orderId?: string | undefined;
  paymentKey?: string | undefined;
  itemsSummary?: string | undefined;
  amount?: number | undefined;
  attachPaystackLink?: boolean | undefined;
  conversationId?: string | undefined;
  customerId?: string | undefined;
  customerIdentityId?: string | undefined;
  templateId?: string | undefined;
  templateName?: string | undefined;
  templateLanguage?: string | undefined;
  templateVariables?: Record<string, string> | undefined;
  contextPurpose?: "general" | "order_update" | "payment_nudge" | "payment_receipt" | "follow_up" | undefined;
  idempotencyKey?: string | undefined;
}): Promise<{
  data?: (SendWhatsAppResponse & {
    wabaMessageId?: string | undefined;
    dispatch?: WhatsAppTemplateDispatchRecord | undefined;
  }) | undefined;
  error?: string | undefined;
  code?: string | undefined;
  window?: WhatsApp24hWindowEvaluation | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to send messages." };

  const res = await withImpersonationFetch("/api/whatsapp/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as SendWhatsAppResponse & {
    error?: string;
    code?: string;
    window?: WhatsApp24hWindowEvaluation;
    wabaMessageId?: string;
    dispatch?: WhatsAppTemplateDispatchRecord;
    missingPermissions?: string[];
    reconnectUrl?: string;
  };
  if (!res.ok) {
    return {
      error: json.error || `Could not prepare WhatsApp message (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(json.window ? { window: json.window } : {}),
      ...(Array.isArray(json.missingPermissions)
        ? { missingPermissions: json.missingPermissions }
        : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return { data: json };
}

export async function fetchMyChannels(): Promise<TenantChannelsPublicStatus | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/channels", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { channels?: TenantChannelsPublicStatus };
  return json.channels ?? null;
}

export async function connectTenantChannel(
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
  payload: Record<string, string | boolean | undefined>,
): Promise<{
  channels?: TenantChannelsPublicStatus | undefined;
  error?: string | undefined;
  code?: string | undefined;
  currentProvider?: "meta" | "instagram_login" | undefined;
  targetProvider?: "meta" | "instagram_login" | undefined;
  currentHandle?: string | undefined;
  historyPreserved?: boolean | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to connect channels." };
  const res = await withImpersonationFetch(`/api/channels/${channel}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    channels?: TenantChannelsPublicStatus;
    error?: string;
    code?: string;
    currentProvider?: "meta" | "instagram_login";
    targetProvider?: "meta" | "instagram_login";
    currentHandle?: string;
    historyPreserved?: boolean;
  };
  if (!res.ok) {
    return {
      error: json.error || `Could not connect ${channel} (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(json.currentProvider ? { currentProvider: json.currentProvider } : {}),
      ...(json.targetProvider ? { targetProvider: json.targetProvider } : {}),
      ...(json.currentHandle ? { currentHandle: json.currentHandle } : {}),
      ...(typeof json.historyPreserved === "boolean"
        ? { historyPreserved: json.historyPreserved }
        : {}),
    };
  }
  return { channels: json.channels };
}

export async function disconnectTenantChannel(
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
  accountType?: "business",
): Promise<{ channels?: TenantChannelsPublicStatus | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to disconnect channels." };
  const suffix =
    channel === "tiktok" && accountType ? `?accountType=${encodeURIComponent(accountType)}` : "";
  const res = await withImpersonationFetch(`/api/channels/${channel}${suffix}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json().catch(() => ({}))) as {
    channels?: TenantChannelsPublicStatus;
    error?: string;
  };
  if (!res.ok) return { error: json.error || `Could not disconnect ${channel} (HTTP ${res.status}).` };
  return { channels: json.channels };
}

export async function sendChannelReply(payload: {
  channel: "Instagram" | "Facebook" | "TikTok";
  customerName: string;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  recipientId?: string | undefined;
  message: string;
}): Promise<{
  delivered: boolean;
  reason?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
  candidateCount?: number | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { delivered: false, error: "Sign in to reply." };
  const res = await withImpersonationFetch("/api/channels/reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    delivered?: boolean;
    reason?: string;
    error?: string;
    code?: string;
    candidateCount?: number;
    missingPermissions?: string[];
    reconnectUrl?: string;
  };
  if (!res.ok) {
    return {
      delivered: false,
      error: json.error || `Could not send reply (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(typeof json.candidateCount === "number" ? { candidateCount: json.candidateCount } : {}),
      ...(Array.isArray(json.missingPermissions)
        ? { missingPermissions: json.missingPermissions }
        : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    delivered: Boolean(json.delivered),
    reason: json.reason,
    ...(json.code ? { code: json.code } : {}),
    ...(Array.isArray(json.missingPermissions)
      ? { missingPermissions: json.missingPermissions }
      : {}),
    ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
  };
}

export async function fetchInboxWorkspaceStrict(): Promise<{
  workspace: TenantInboxWorkspacePublic;
  channels: TenantChannelsPublicStatus;
}> {
  const token = await getAccessToken();
  if (!token) throw new Error("Sign in required to load inbox settings.");
  const res = await withImpersonationFetch("/api/inbox/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      errJson.error || `Could not reach inbox service (HTTP ${res.status}).`,
    );
  }
  return (await res.json()) as {
    workspace: TenantInboxWorkspacePublic;
    channels: TenantChannelsPublicStatus;
  };
}

export async function fetchInboxWorkspace(): Promise<{
  workspace: TenantInboxWorkspacePublic;
  channels: TenantChannelsPublicStatus;
} | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/inbox/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    workspace: TenantInboxWorkspacePublic;
    channels: TenantChannelsPublicStatus;
  };
}

export async function saveThreadMeta(payload: {
  conversationId: string;
  internalNote?: string | undefined;
  assignedToId?: string | undefined;
  statusLabel?: ThreadStatusLabel | undefined;
  customerIdentityId?: string | undefined;
}): Promise<{ threadMeta?: InboxThreadMeta | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update thread." };
  const res = await withImpersonationFetch("/api/inbox/thread-meta", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { threadMeta?: InboxThreadMeta; error?: string };
  if (!res.ok) return { error: json.error || "Could not save note." };
  return { threadMeta: json.threadMeta };
}

export async function saveQuickReplies(
  quickReplies: InboxQuickReply[],
): Promise<{ quickReplies?: InboxQuickReply[] | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to save quick replies." };
  const res = await withImpersonationFetch("/api/inbox/quick-replies", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ quickReplies }),
  });
  const json = (await res.json().catch(() => ({}))) as { quickReplies?: InboxQuickReply[]; error?: string };
  if (!res.ok) return { error: json.error || `Could not save quick replies (HTTP ${res.status}).` };
  return { quickReplies: json.quickReplies };
}

export async function saveStaffTeam(staff: InboxStaffMember[]): Promise<{
  staff?: InboxStaffMember[] | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update team." };
  const res = await withImpersonationFetch("/api/inbox/team", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ staff }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    staff?: InboxStaffMember[];
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not update team.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return { staff: json.staff };
}

export async function requestSuggestedReply(payload: {
  conversationId: string;
  customerName: string;
  channel: string;
  orderSummary: string;
  recentMessages: Array<{ sender: string; body: string }>;
}): Promise<{ suggestion?: InboxSuggestedReply | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to draft replies." };
  const res = await withImpersonationFetch("/api/inbox/suggest-reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { suggestion?: InboxSuggestedReply; error?: string };
  if (!res.ok) return { error: json.error || `Could not generate suggested reply (HTTP ${res.status}).` };
  return { suggestion: json.suggestion };
}

export async function resolveSuggestedReply(
  conversationId: string,
  action: "approve" | "dismiss",
): Promise<boolean> {
  const token = await getAccessToken();
  if (!token) return false;
  const res = await withImpersonationFetch("/api/inbox/suggest-reply/resolve", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ conversationId, action }),
  });
  return res.ok;
}

export async function uploadInboxMedia(payload: {
  kind: "image" | "audio";
  mimeType: string;
  base64Data: string;
  label?: string | undefined;
}): Promise<{ token?: string | undefined; url?: string | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to upload media." };
  const res = await withImpersonationFetch("/api/inbox/media", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { token?: string; url?: string; error?: string };
  if (!res.ok) return { error: json.error || `Could not upload media (HTTP ${res.status}).` };
  return { token: json.token, url: json.url };
}

export async function fetchAuthenticatedMediaBlobUrl(url: string): Promise<string | null> {
  if (!url.startsWith("/api/inbox/media/")) return url;
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export interface InboxSendResponse {
  ok: boolean;
  message?: {
    id: string;
    conversation_id: string;
    sender: string;
    body: string;
    created_at: string;
  } | undefined;
  delivery?: InboxMessageDelivery | undefined;
  threadMeta?: InboxThreadMeta | undefined;
  whatsappUrl?: string | null | undefined;
  sentExternally?: boolean | undefined;
  paymentUrl?: string | null | undefined;
  replyError?: string | undefined;
  replyCode?: string | undefined;
  reconnectUrl?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
}

export async function sendInboxMessage(payload: {
  conversationId: string;
  body: string;
  plainText?: string | undefined;
  sender?: "you" | "customer" | undefined;
  customerPhone?: string | undefined;
  customerId?: string | undefined;
  customerIdentityId?: string | undefined;
  attachPaystackLink?: boolean | undefined;
  orderNumber?: number | undefined;
  itemsSummary?: string | undefined;
  amount?: number | undefined;
}): Promise<InboxSendResponse> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to send messages." };
  const res = await withImpersonationFetch("/api/inbox/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<InboxSendResponse>;
  if (!res.ok) {
    return {
      ok: false,
      error: json.error || `Could not send message (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    ok: true,
    ...json,
  };
}

export async function retryInboxMessage(payload: {
  conversationId: string;
  messageId: string;
}): Promise<InboxSendResponse> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to retry message." };
  const res = await withImpersonationFetch("/api/inbox/retry", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as Partial<InboxSendResponse>;
  if (!res.ok) {
    return {
      ok: false,
      error: json.error || `Could not retry message (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    ok: true,
    ...json,
  };
}

export async function addInboxWhisperNote(payload: {
  conversationId: string;
  body: string;
}): Promise<{ ok: boolean; threadMeta?: InboxThreadMeta | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to save whisper notes." };
  const res = await withImpersonationFetch("/api/inbox/whisper", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "add", ...payload }),
  });
  const json = (await res.json().catch(() => ({}))) as { threadMeta?: InboxThreadMeta; error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not save whisper note." };
  return { ok: true, threadMeta: json.threadMeta };
}

export async function deleteInboxWhisperNote(payload: {
  conversationId: string;
  noteId: string;
}): Promise<{ ok: boolean; threadMeta?: InboxThreadMeta | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to remove whisper note." };
  const res = await withImpersonationFetch("/api/inbox/whisper", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "delete", ...payload }),
  });
  const json = (await res.json().catch(() => ({}))) as { threadMeta?: InboxThreadMeta; error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not remove whisper note." };
  return { ok: true, threadMeta: json.threadMeta };
}

export async function linkInboxCustomer(payload: {
  conversationId: string;
  customerId: string;
}): Promise<{ ok: boolean; threadMeta?: InboxThreadMeta | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to link customer." };
  const res = await withImpersonationFetch("/api/inbox/link-customer", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { threadMeta?: InboxThreadMeta; error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not link customer." };
  return { ok: true, threadMeta: json.threadMeta };
}

export async function createNewInboxChat(payload: {
  customerName: string;
  phone?: string | undefined;
  channel: "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | "Website";
  firstMessage?: string | undefined;
  existingCustomerId?: string | undefined;
}): Promise<{
  ok: boolean;
  conversation?: { id: string; customer_name: string; channel: string } | undefined;
  delivery?: InboxMessageDelivery | undefined;
  whatsappUrl?: string | null | undefined;
  replyError?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to start a chat." };
  const res = await withImpersonationFetch("/api/inbox/new-chat", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    conversation?: { id: string; customer_name: string; channel: string };
    delivery?: InboxMessageDelivery;
    whatsappUrl?: string | null;
    replyError?: string;
    error?: string;
  };
  if (!res.ok) return { ok: false, error: json.error || `Could not start chat (HTTP ${res.status}).` };
  return {
    ok: true,
    conversation: json.conversation,
    delivery: json.delivery,
    whatsappUrl: json.whatsappUrl,
    replyError: json.replyError,
  };
}

export interface SettingsWorkspaceResponse {
  settings: TenantSettingsWorkspace;
  channels: TenantChannelsPublicStatus;
  envStatus: {
    paystackConfigured: boolean;
    geminiConfigured: boolean;
    metaOAuthConfigured: boolean;
    storagePersistent: boolean;
  };
  sessionContext: {
    email: string;
    userAgent: string;
    ipHint: string;
    serverTime: string;
  };
}

export async function fetchSettingsWorkspace(): Promise<SettingsWorkspaceResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/settings/workspace", {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) return null;
  return (await res.json()) as SettingsWorkspaceResponse;
}

export async function saveSettingsSection(
  payload:
    | { section: "businessProfile"; data: BusinessProfileSettings }
    | { section: "payments"; data: PaymentsSetupConfig }
    | { section: "templates"; data: WhatsAppTemplateItem[] }
    | { section: "notifications"; data: NotificationPreferences }
    | { section: "region"; data: RegionPreferences }
    | { section: "privacy"; data: PrivacyGovernanceConfig }
    | { section: "billingPrefs"; data: { autoTopUp: boolean } },
): Promise<{ settings?: TenantSettingsWorkspace | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to save settings." };
  const res = await withImpersonationFetch("/api/settings/section", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as { settings?: TenantSettingsWorkspace; error?: string };
  if (!res.ok) return { error: json.error || `Could not save settings (HTTP ${res.status}).` };
  return { settings: json.settings };
}

export async function runChannelsHealthCheck(): Promise<{
  channels?: TenantChannelsPublicStatus | undefined;
  diagnostics?: UnifiedFourChannelDiagnosticsReport | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to check channel health." };
  const res = await withImpersonationFetch("/api/channels/health", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json().catch(() => ({}))) as {
    channels?: TenantChannelsPublicStatus;
    diagnostics?: UnifiedFourChannelDiagnosticsReport;
    error?: string;
  };
  if (!res.ok) return { error: json.error || `Could not run health check (HTTP ${res.status}).` };
  return { channels: json.channels, diagnostics: json.diagnostics };
}

export async function fetchChannelPermissions(): Promise<{
  channels?: TenantChannelsPublicStatus | undefined;
  diagnostics?: UnifiedFourChannelDiagnosticsReport | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to inspect channel permissions." };
  const res = await withImpersonationFetch("/api/channels/permissions", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json().catch(() => ({}))) as {
    channels?: TenantChannelsPublicStatus;
    diagnostics?: UnifiedFourChannelDiagnosticsReport;
    error?: string;
  };
  if (!res.ok) return { error: json.error || `Could not load channel permissions (HTTP ${res.status}).` };
  return { channels: json.channels, diagnostics: json.diagnostics };
}

export async function refreshDirectInstagramToken(): Promise<{
  ok: boolean;
  tokenRef?: string | undefined;
  tokenExpiresAt?: string | undefined;
  lastTokenRefreshAt?: string | undefined;
  channels?: TenantChannelsPublicStatus | undefined;
  code?: string | undefined;
  error?: string | undefined;
  remedialAction?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to refresh Instagram token." };
  const res = await withImpersonationFetch("/api/channels/instagram/refresh", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    ok?: boolean;
    tokenRef?: string;
    tokenExpiresAt?: string;
    lastTokenRefreshAt?: string;
    channels?: TenantChannelsPublicStatus;
    code?: string;
    error?: string;
    remedialAction?: string;
  };
  if (!res.ok || !json.ok) {
    return {
      ok: false,
      code: json.code,
      error: json.error || "Could not refresh Instagram token.",
      remedialAction: json.remedialAction,
    };
  }
  return {
    ok: true,
    tokenRef: json.tokenRef,
    tokenExpiresAt: json.tokenExpiresAt,
    lastTokenRefreshAt: json.lastTokenRefreshAt,
    channels: json.channels,
  };
}

export async function fetchInstagramInsights(params?: {
  metric?: string;
  period?: string;
}): Promise<{
  ok: boolean;
  provider?: "meta" | "instagram_login" | undefined;
  host?: string | undefined;
  metrics?: Array<{
    name: string;
    period?: string;
    title?: string;
    values: Array<{ value: number | Record<string, number>; end_time?: string }>;
  }>;
  code?: string | undefined;
  error?: string | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to fetch Instagram insights." };
  const qs = new URLSearchParams();
  if (params?.metric) qs.set("metric", params.metric);
  if (params?.period) qs.set("period", params.period);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await withImpersonationFetch(`/api/channels/instagram/insights${suffix}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    ok?: boolean;
    provider?: "meta" | "instagram_login";
    host?: string;
    metrics?: Array<{
      name: string;
      period?: string;
      title?: string;
      values: Array<{ value: number | Record<string, number>; end_time?: string }>;
    }>;
    code?: string;
    error?: string;
    reconnectUrl?: string;
  };
  if (!res.ok || !json.ok) {
    return {
      ok: false,
      code: json.code,
      error: json.error || "Could not fetch Instagram insights.",
      reconnectUrl: json.reconnectUrl,
    };
  }
  return {
    ok: true,
    provider: json.provider,
    host: json.host,
    metrics: json.metrics ?? [],
  };
}

async function parseOAuthStartResponse<
  T extends { configured: boolean; error?: string | undefined },
>(res: Response, providerLabel: string): Promise<T> {
  const raw = await res.text();
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as Partial<T> & { error?: string };
      if (parsed && typeof parsed === "object") {
        if (!res.ok && !parsed.error) {
          return {
            configured: false,
            ...parsed,
            error: `${providerLabel} sign-in failed (HTTP ${res.status}).`,
          } as T;
        }
        return {
          configured: Boolean(parsed.configured),
          ...parsed,
        } as T;
      }
    } catch {
      // Non-JSON response (e.g. proxy HTML error page)
    }
  }
  return {
    configured: false,
    error: `${providerLabel} sign-in server returned HTTP ${res.status}. Please check server logs and environment variables.`,
  } as T;
}

export async function startMetaOAuth(
  channel: "whatsapp" | "instagram" | "facebook" | "all" | "identity" | "ads" | "leads" | "full_29",
  options?: {
    capabilities?: readonly string[] | undefined;
    rerequest?: boolean | undefined;
    confirmSwitch?: boolean | undefined;
    switchAccount?: boolean | undefined;
    importExisting?: boolean | undefined;
    coexistence?: boolean | undefined;
  },
): Promise<{
  configured: boolean;
  url?: string | undefined;
  callbackUrl?: string | undefined;
  scopes?: string[] | undefined;
  code?: string | undefined;
  currentProvider?: "meta" | "instagram_login" | undefined;
  targetProvider?: "meta" | "instagram_login" | undefined;
  currentHandle?: string | undefined;
  historyPreserved?: boolean | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { configured: false, error: "Sign in to connect channels." };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const params = new URLSearchParams({ channel, origin });
  if (options?.capabilities && options.capabilities.length > 0) {
    params.set("capabilities", options.capabilities.join(","));
  }
  if (options?.rerequest) params.set("rerequest", "1");
  if (options?.confirmSwitch) params.set("confirmSwitch", "1");
  if (options?.switchAccount) params.set("switch_account", "1");
  if (options?.importExisting) params.set("import_existing", "1");
  if (options?.coexistence === false) params.set("coexistence", "0");
  const res = await withImpersonationFetch(`/api/oauth/meta/start?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseOAuthStartResponse<{
    configured: boolean;
    url?: string;
    callbackUrl?: string;
    scopes?: string[];
    code?: string;
    currentProvider?: "meta" | "instagram_login";
    targetProvider?: "meta" | "instagram_login";
    currentHandle?: string;
    historyPreserved?: boolean;
    error?: string;
  }>(res, "Meta");
}

export async function startInstagramOAuth(options?: {
  capabilities?: readonly string[] | undefined;
  confirmSwitch?: boolean | undefined;
}): Promise<{
  configured: boolean;
  provider?: "instagram_login" | undefined;
  url?: string | undefined;
  callbackUrl?: string | undefined;
  scopes?: string[] | undefined;
  code?: string | undefined;
  currentProvider?: "meta" | "instagram_login" | undefined;
  targetProvider?: "meta" | "instagram_login" | undefined;
  currentHandle?: string | undefined;
  historyPreserved?: boolean | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { configured: false, error: "Sign in to connect channels." };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const params = new URLSearchParams({ origin });
  if (options?.capabilities && options.capabilities.length > 0) {
    params.set("capabilities", options.capabilities.join(","));
  }
  if (options?.confirmSwitch) params.set("confirmSwitch", "1");
  const res = await withImpersonationFetch(`/api/oauth/instagram/start?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseOAuthStartResponse<{
    configured: boolean;
    provider?: "instagram_login";
    url?: string;
    callbackUrl?: string;
    scopes?: string[];
    code?: string;
    currentProvider?: "meta" | "instagram_login";
    targetProvider?: "meta" | "instagram_login";
    currentHandle?: string;
    historyPreserved?: boolean;
    error?: string;
  }>(res, "Instagram");
}

export async function startTikTokOAuth(
  accountType: "business" = "business",
  options?: { forcePrompt?: boolean; switchAccount?: boolean; authMode?: "account_holder" | "advertiser" },
): Promise<{
  configured: boolean;
  accountType?: "business" | undefined;
  authMode?: "account_holder" | "advertiser" | undefined;
  url?: string | undefined;
  callbackUrl?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { configured: false, error: "Sign in to connect channels." };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const params = new URLSearchParams({ origin, accountType });
  if (options?.authMode) {
    params.set("authMode", options.authMode);
  }
  if (options?.forcePrompt !== false || options?.switchAccount) {
    params.set("forcePrompt", "1");
  }
  const res = await withImpersonationFetch(`/api/oauth/tiktok/start?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseOAuthStartResponse<{
    configured: boolean;
    accountType?: "business";
    authMode?: "account_holder" | "advertiser";
    url?: string;
    callbackUrl?: string;
    error?: string;
  }>(res, "TikTok");
}

export async function syncWhatsAppTemplates(): Promise<{
  templates?: WhatsAppTemplateItem[] | undefined;
  syncedFromMeta?: boolean | undefined;
  message?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to sync templates." };
  const res = await withImpersonationFetch("/api/settings/templates/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    templates?: WhatsAppTemplateItem[];
    syncedFromMeta?: boolean;
    message?: string;
    code?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not sync templates.", code: json.code };
  return json;
}

export async function createMetaWhatsAppTemplate(
  payload: CreateWhatsAppTemplateInput,
): Promise<{
  ok?: boolean | undefined;
  template?: WhatsAppTemplateItem | undefined;
  templates?: WhatsAppTemplateItem[] | undefined;
  code?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to create WhatsApp templates." };
  const res = await withImpersonationFetch("/api/settings/templates/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    template?: WhatsAppTemplateItem;
    templates?: WhatsAppTemplateItem[];
    code?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: json.error || "Could not submit template to Meta.", code: json.code };
  }
  return json;
}

export async function deleteMetaWhatsAppTemplateClient(payload: {
  id: string;
}): Promise<{
  ok?: boolean | undefined;
  deletedId?: string | undefined;
  deletedName?: string | undefined;
  deletedFromMeta?: boolean | undefined;
  templates?: WhatsAppTemplateItem[] | undefined;
  message?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to delete WhatsApp templates." };
  const res = await withImpersonationFetch("/api/settings/templates/delete", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    deletedId?: string;
    deletedName?: string;
    deletedFromMeta?: boolean;
    templates?: WhatsAppTemplateItem[];
    message?: string;
    code?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: json.error || "Could not delete template from Meta.", code: json.code };
  }
  return json;
}

export interface ProvisionStarterChannelClientResult {
  channel: "whatsapp" | "messenger";
  syncedFromMeta: boolean;
  syncMessage: string;
  submitted: Array<{ key: MetaTemplateTriggerKey; name: string; status: string }>;
  skipped: Array<{ key: MetaTemplateTriggerKey; name: string; reason: string }>;
  failed: Array<{
    key: MetaTemplateTriggerKey;
    name: string;
    error: string;
    guidance: MetaRejectionGuidance;
  }>;
  permissionIssue?: {
    message: string;
    reconnectUrl: string;
    guidance: MetaRejectionGuidance;
  } | undefined;
  readiness: StarterPackReadiness;
  whatsappTemplates?: WhatsAppTemplateItem[] | undefined;
}

export async function provisionStarterMetaTemplatesClient(payload?: {
  channels?: ("whatsapp" | "messenger")[];
  templateKeys?: MetaTemplateTriggerKey[];
  retryRejected?: boolean;
}): Promise<{
  ok?: boolean | undefined;
  channels?: Partial<Record<"whatsapp" | "messenger", ProvisionStarterChannelClientResult>> | undefined;
  summary?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to submit starter templates." };
  const res = await withImpersonationFetch("/api/settings/templates/provision", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload ?? {}),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    channels?: Partial<Record<"whatsapp" | "messenger", ProvisionStarterChannelClientResult>>;
    summary?: string;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: json.error || "Could not submit starter templates to Meta." };
  }
  return json;
}

export async function saveTemplatePreferencesClient(
  autoSubmitStarterTemplates: boolean,
): Promise<{
  ok?: boolean | undefined;
  autoSubmitStarterTemplates?: boolean | undefined;
  settings?: TenantSettingsWorkspace | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to save template preferences." };
  const res = await withImpersonationFetch("/api/settings/templates/preferences", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ autoSubmitStarterTemplates }),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    autoSubmitStarterTemplates?: boolean;
    settings?: TenantSettingsWorkspace;
    error?: string;
  };
  if (!res.ok) {
    return { ok: false, error: json.error || "Could not save template preference." };
  }
  return json;
}

export async function sendWhatsAppTemplateDispatch(payload: {
  templateId?: string | undefined;
  templateName?: string | undefined;
  language?: string | undefined;
  recipientPhone: string;
  customerName: string;
  customerId?: string | undefined;
  customerIdentityId?: string | undefined;
  conversationId?: string | undefined;
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  paymentKey?: string | undefined;
  followUpId?: string | undefined;
  variables?: Record<string, string> | undefined;
  contextSource: WhatsAppTemplateContextSource;
  contextPurpose?: "general" | "order_update" | "payment_nudge" | "payment_receipt" | "follow_up" | undefined;
  idempotencyKey?: string | undefined;
}): Promise<{
  ok?: boolean | undefined;
  wabaMessageId?: string | undefined;
  dispatch?: WhatsAppTemplateDispatchRecord | undefined;
  rendered?: {
    header?: string | undefined;
    body: string;
    footer?: string | undefined;
    fullText: string;
  } | undefined;
  code?: string | undefined;
  error?: string | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to send WhatsApp templates." };
  const res = await withImpersonationFetch("/api/whatsapp/templates/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    wabaMessageId?: string;
    dispatch?: WhatsAppTemplateDispatchRecord;
    rendered?: {
      header?: string;
      body: string;
      footer?: string;
      fullText: string;
    };
    code?: string;
    error?: string;
    reconnectUrl?: string;
  };
  if (!res.ok) {
    return {
      ok: false,
      error: json.error || "Could not send WhatsApp template.",
      code: json.code,
      dispatch: json.dispatch,
      reconnectUrl: json.reconnectUrl,
    };
  }
  return json;
}

export async function fetchWhatsAppDispatches(filter?: {
  orderId?: string | undefined;
  paymentKey?: string | undefined;
  conversationId?: string | undefined;
  followUpId?: string | undefined;
}): Promise<{
  dispatches: WhatsAppTemplateDispatchRecord[];
  templates: WhatsAppTemplateItem[];
} | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const qs = new URLSearchParams();
  if (filter?.orderId) qs.set("orderId", filter.orderId);
  if (filter?.paymentKey) qs.set("paymentKey", filter.paymentKey);
  if (filter?.conversationId) qs.set("conversationId", filter.conversationId);
  if (filter?.followUpId) qs.set("followUpId", filter.followUpId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const res = await withImpersonationFetch(`/api/whatsapp/templates/dispatches${suffix}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    dispatches: WhatsAppTemplateDispatchRecord[];
    templates: WhatsAppTemplateItem[];
  };
}

export interface WhatsAppConsentEntry {
  id: string;
  channel: string;
  contactKey: string;
  purpose: "transactional_utility" | "marketing";
  source: string;
  granted: boolean;
  grantedAt?: string | undefined;
  optedOutAt?: string | undefined;
  updatedAt?: string | undefined;
}

export async function fetchWhatsAppConsents(): Promise<{
  consents: WhatsAppConsentEntry[];
  suppressedContacts: Array<{ id: string; contact: string; reason: string; createdAt: string }>;
} | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/whatsapp/consent", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    consents: WhatsAppConsentEntry[];
    suppressedContacts: Array<{ id: string; contact: string; reason: string; createdAt: string }>;
  };
}

export async function saveWhatsAppConsent(payload: {
  contactKey: string;
  customerPhone?: string | undefined;
  customerId?: string | undefined;
  purpose: "transactional_utility" | "marketing";
  granted: boolean;
  source?: string | undefined;
  reason?: string | undefined;
}): Promise<{
  ok?: boolean | undefined;
  record?: WhatsAppConsentEntry | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to manage customer consent." };
  const res = await withImpersonationFetch("/api/whatsapp/consent", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    record?: WhatsAppConsentEntry;
    error?: string;
  };
  if (!res.ok) return { ok: false, error: json.error || "Could not save consent status." };
  return json;
}

export async function checkWhatsAppWindowStatus(params: {
  phone?: string | undefined;
  conversationId?: string | undefined;
  customerName?: string | undefined;
  customerId?: string | undefined;
}): Promise<{
  cloudApiConfigured: boolean;
  window: WhatsApp24hWindowEvaluation;
  consent: {
    withdrawn: boolean;
    utilityAllowed: boolean;
    marketingAllowed: boolean;
    reason?: string | undefined;
  };
} | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const qs = new URLSearchParams();
  if (params.phone) qs.set("phone", params.phone);
  if (params.conversationId) qs.set("conversationId", params.conversationId);
  if (params.customerName) qs.set("customerName", params.customerName);
  if (params.customerId) qs.set("customerId", params.customerId);
  const res = await withImpersonationFetch(`/api/whatsapp/window?${qs.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    cloudApiConfigured: boolean;
    window: WhatsApp24hWindowEvaluation;
    consent: {
      withdrawn: boolean;
      utilityAllowed: boolean;
      marketingAllowed: boolean;
      reason?: string;
    };
  };
}

export async function startBillingCheckout(
  payload:
    | {
        kind: "plan";
        planId: "free" | "starter" | "growth" | "pro";
        promoCode?: string | undefined;
      }
    | {
        kind: "topup";
        packId: "pack_500" | "pack_2000" | "pack_5000";
        promoCode?: string | undefined;
      },
): Promise<{
  requiresPayment?: boolean | undefined;
  paymentUrl?: string | undefined;
  reference?: string | undefined;
  billing?: BillingWorkspaceState | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to manage billing." };
  const res = await withImpersonationFetch("/api/settings/billing/checkout", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    requiresPayment?: boolean;
    paymentUrl?: string;
    reference?: string;
    billing?: BillingWorkspaceState;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not start checkout." };
  return json;
}

export async function verifyBillingPayment(reference: string): Promise<{
  status?: string | undefined;
  billing?: BillingWorkspaceState | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to verify payment." };
  const res = await withImpersonationFetch("/api/settings/billing/verify", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ reference }),
  });
  const json = (await res.json()) as {
    status?: string;
    billing?: BillingWorkspaceState;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not verify payment." };
  return json;
}

export async function downloadBusinessExport(): Promise<{
  ok: boolean;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Sign in to export data." };
  const res = await withImpersonationFetch("/api/settings/export", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: err.error || "Could not prepare export." };
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `selliboo-business-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { ok: true };
}

export async function deleteMyAccount(confirmation: string): Promise<{
  deleted?: boolean | undefined;
  deletedAt?: string | undefined;
  deletionRef?: string | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to delete account." };
  const res = await withImpersonationFetch("/api/settings/account/delete", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ confirmation }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    deleted?: boolean;
    deletedAt?: string;
    deletionRef?: string;
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not delete account.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}

export async function appendMessageToCustomerInbox(params: {
  customerName: string;
  body: string;
  sender: "you" | "customer";
  channel?: string | undefined;
  mode?: "you" | "oja" | undefined;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  boundConversationId?: string | undefined;
}): Promise<{
  ok: boolean;
  conversationId?: string | undefined;
  error?: string | undefined;
}> {
  const cleanName = params.customerName.trim();
  if (!cleanName || !params.body.trim()) return { ok: false, error: "Message body is empty." };

  let convoId = "";
  let existingMode: string | undefined;

  const preferredId = (params.conversationId || params.boundConversationId || "").trim();
  if (preferredId) {
    const { data: boundConvo, error: boundErr } = await supabase
      .from("conversations")
      .select("id,mode")
      .eq("id", preferredId)
      .maybeSingle();
    if (boundErr) {
      console.warn("[inbox-sync] Could not look up bound conversation:", boundErr.message);
      return { ok: false, error: boundErr.message };
    }
    if (boundConvo?.id) {
      convoId = boundConvo.id;
      existingMode = boundConvo.mode;
    }
  } else if (!params.customerIdentityId) {
    // Only match by display name for non-social storefront inquiries that lack an immutable identity.
    const { data: existingConvo, error: existingErr } = await supabase
      .from("conversations")
      .select("id,mode")
      .ilike("customer_name", cleanName)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existingErr) {
      console.warn("[inbox-sync] Could not look up existing conversation:", existingErr.message);
      return { ok: false, error: existingErr.message };
    }
    if (existingConvo?.id) {
      convoId = existingConvo.id;
      existingMode = existingConvo.mode;
    }
  }

  const nextMode = params.mode ?? (params.sender === "customer" ? "you" : (existingMode ?? "you"));

  if (convoId) {
    const { error: updateErr } = await supabase
      .from("conversations")
      .update({
        mode: nextMode,
        customer_name: cleanName,
        updated_at: new Date().toISOString(),
      })
      .eq("id", convoId);
    if (updateErr) {
      console.warn("[inbox-sync] Could not update conversation:", updateErr.message);
    }
  } else {
    const { data: created, error: convoErr } = await supabase
      .from("conversations")
      .insert({
        customer_name: cleanName,
        channel: params.channel ?? "WhatsApp",
        mode: nextMode,
      })
      .select("id")
      .single();
    if (convoErr || !created) {
      console.warn("[inbox-sync] Could not create conversation:", convoErr?.message || "unknown");
      return { ok: false, error: convoErr?.message || "Could not create conversation." };
    }
    convoId = created.id;
  }

  if (params.customerIdentityId && convoId) {
    await saveThreadMeta({
      conversationId: convoId,
      customerIdentityId: params.customerIdentityId,
    }).catch(() => undefined);
  }

  const { error: msgErr } = await supabase.from("messages").insert({
    conversation_id: convoId,
    sender: params.sender,
    body: params.body,
  });

  if (msgErr) {
    console.warn("[inbox-sync] Could not insert message:", msgErr.message);
    return { ok: false, error: msgErr.message };
  }
  return { ok: true, conversationId: convoId };
}

let inflightSync: Promise<number> | null = null;

export function reconcilePendingStorefrontItems(): Promise<number> {
  if (!inflightSync) {
    inflightSync = runReconcilePendingStorefrontItems().finally(() => {
      inflightSync = null;
    });
  }
  return inflightSync;
}

async function runReconcilePendingStorefrontItems(): Promise<number> {
  const token = await getAccessToken();
  if (!token) return 0;

  const mine = await fetchMyStorefrontState();
  if (!mine) return 0;

  const { pendingOrders, pendingInquiries } = mine;
  if (pendingOrders.length === 0 && pendingInquiries.length === 0) return 0;

  const ackedOrderIds: string[] = [];
  const ackedInquiryIds: string[] = [];

  const { data: existingCustomers } = await supabase.from("customers").select("id,name,phone");
  const customerByLowerName = new Map(
    (existingCustomers ?? []).map((c) => [c.name.trim().toLowerCase(), c]),
  );

  async function ensureClientCustomer(
    name: string,
    phone: string | undefined,
    channel: string,
    notes = "",
    tag?: string,
  ) {
    const key = name.trim().toLowerCase();
    if (!key) return;
    const existing = customerByLowerName.get(key);
    if (existing) {
      if (phone && !existing.phone) {
        await supabase.from("customers").update({ phone }).eq("id", existing.id);
        existing.phone = phone;
      }
      return;
    }
    const { data: inserted } = await supabase
      .from("customers")
      .insert({
        name: name.trim(),
        phone: phone ?? "",
        channel,
        notes,
        tags: tag ? [tag] : [],
      })
      .select("id,name,phone")
      .single();
    if (inserted) {
      customerByLowerName.set(key, inserted);
    }
  }

  if (pendingOrders.length > 0) {
    const { data: existingOrders } = await supabase
      .from("orders")
      .select("id,order_number,customer_name,items,status");

    let nextOrderNum = (existingOrders ?? []).reduce(
      (max, o) => Math.max(max, o.order_number),
      1000,
    );

    for (const ord of pendingOrders) {
      const existing = (existingOrders ?? []).find(
        (e) =>
          e.order_number === ord.orderNumber &&
          e.customer_name.trim().toLowerCase() === ord.customerName.trim().toLowerCase(),
      );

      if (existing) {
        if (
          ord.status === "paid" &&
          (existing.status === "awaiting" || existing.status === "quoted")
        ) {
          await supabase.from("orders").update({ status: "paid" }).eq("id", existing.id);
        }
      } else {
        const numberTaken = (existingOrders ?? []).some((e) => e.order_number === ord.orderNumber);
        const orderNumberToInsert = numberTaken
          ? (nextOrderNum = Math.max(nextOrderNum + 1, ord.orderNumber + 1))
          : ord.orderNumber;
        nextOrderNum = Math.max(nextOrderNum, orderNumberToInsert);
        const { error: ordErr } = await supabase.from("orders").insert({
          order_number: orderNumberToInsert,
          customer_name: ord.customerName,
          items: ord.itemsSummary,
          total: ord.total,
          status: ord.status,
          channel: ord.channel,
        });
        if (ordErr) continue;
      }

      await ensureClientCustomer(
        ord.customerName,
        ord.customerPhone,
        "Website",
        ord.deliveryAddress ? `Delivery: ${ord.deliveryAddress}` : "",
        "Website shopper",
      );

      ackedOrderIds.push(ord.id);
    }
  }

  const convoByIdentityId = new Map<string, string>();
  if (pendingInquiries.some((inq) => Boolean(inq.customerIdentityId))) {
    const wsRes = await fetchInboxWorkspace().catch(() => null);
    for (const meta of Object.values(wsRes?.workspace.threadMeta ?? {})) {
      if (meta.customerIdentityId && meta.conversationId) {
        convoByIdentityId.set(meta.customerIdentityId, meta.conversationId);
      }
    }
  }

  for (const inq of pendingInquiries) {
    const boundConvoId = inq.customerIdentityId
      ? convoByIdentityId.get(inq.customerIdentityId)
      : undefined;
    const res = await appendMessageToCustomerInbox({
      customerName: inq.customerName,
      body: inq.body,
      sender: "customer",
      channel: inq.channel,
      mode: "you",
      conversationId: inq.conversationId,
      customerIdentityId: inq.customerIdentityId,
      boundConversationId: boundConvoId,
    });
    if (!res.ok) continue;
    if (inq.customerIdentityId && res.conversationId) {
      convoByIdentityId.set(inq.customerIdentityId, res.conversationId);
    }

    if (inq.customerPhone) {
      await ensureClientCustomer(inq.customerName, inq.customerPhone, inq.channel);
    }
    ackedInquiryIds.push(inq.id);
  }

  if (ackedOrderIds.length > 0 || ackedInquiryIds.length > 0) {
    await withImpersonationFetch("/api/storefront/ack-pending", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        orderIds: ackedOrderIds,
        inquiryIds: ackedInquiryIds,
      }),
    });
  }

  return ackedOrderIds.length + ackedInquiryIds.length;
}

export async function syncSocialInboxReplies(): Promise<{
  importedCount: number;
  instagramError?: string | undefined;
  facebookError?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { importedCount: 0 };
  try {
    const res = await withImpersonationFetch("/api/inbox/sync-social", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { importedCount: 0 };
    const json = (await res.json()) as {
      importedCount?: number;
      channels?: {
        instagram?: { error?: string };
        facebook?: { error?: string };
      };
    };
    return {
      importedCount: typeof json.importedCount === "number" ? json.importedCount : 0,
      ...(json.channels?.instagram?.error ? { instagramError: json.channels.instagram.error } : {}),
      ...(json.channels?.facebook?.error ? { facebookError: json.channels.facebook.error } : {}),
    };
  } catch {
    return { importedCount: 0 };
  }
}

export function useStorefrontSyncOnMount() {
  const qc = useQueryClient();

  useEffect(() => {
    let active = true;

    const triggerSync = () => {
      reconcilePendingStorefrontItems()
        .then((count) => {
          if (!active || count <= 0) return;
          qc.invalidateQueries({ queryKey: ["orders"] });
          qc.invalidateQueries({ queryKey: ["ordersWorkspace"] });
          qc.invalidateQueries({ queryKey: ["paymentsWorkspace"] });
          qc.invalidateQueries({ queryKey: ["customers"] });
          qc.invalidateQueries({ queryKey: ["customerPhones"] });
          qc.invalidateQueries({ queryKey: ["conversations"] });
          qc.invalidateQueries({ queryKey: ["messages"] });
          qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
          qc.invalidateQueries({ queryKey: ["threadMessages"] });
          qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
          qc.invalidateQueries({ queryKey: ["waInboxWindow"] });
          qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
          qc.invalidateQueries({ queryKey: ["dashboard"] });
          qc.invalidateQueries({ queryKey: ["storefrontMine"] });
          postLiveSyncBroadcast({ type: "inbox:conversation" });
          postLiveSyncBroadcast({ type: "badges:refresh" });
        })
        .catch(() => {
          // Ignore transient sync errors; will retry on next poll or focus
        });
    };

    const onFocus = () => triggerSync();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        triggerSync();
      }
    };

    triggerSync();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    const intervalId = window.setInterval(triggerSync, 15000);

    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(intervalId);
    };
  }, [qc]);
}

export interface OrdersWorkspaceResponse {
  cards: HydratedPipelineOrder[];
  deliveryAreas: DeliveryAreaItem[];
  products: Array<{ id: string; name: string; price: number }>;
  currency: string;
}

export async function fetchOrdersWorkspace(): Promise<OrdersWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await withImpersonationFetch("/api/orders/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as OrdersWorkspaceResponse & { error?: string };
  if (!res.ok) throw new Error(json.error || "Could not load orders pipeline.");
  return json;
}

export async function createPipelineOrder(payload: {
  initialStage: "enquiry" | "quoted" | "awaiting_payment";
  customerName: string;
  customerPhone: string;
  channel: string;
  items: OrderLineItem[];
  deliveryMethod: OrderDeliveryMethod;
  deliveryArea: string;
  deliveryAddress: string;
  deliveryFee: number;
  discount: number;
  notes: string;
  enquiryMessage?: string;
}): Promise<{ data: { key: string; record: OrderPipelineRecord } | null; error: string | null }> {
  const token = await getAccessToken();
  if (!token) return { data: null, error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/orders/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    key?: string;
    record?: OrderPipelineRecord;
    error?: string;
  };
  if (!res.ok || !json.key || !json.record) {
    return { data: null, error: json.error || "Could not create order." };
  }
  return { data: { key: json.key, record: json.record }, error: null };
}

export type OrderPipelineAction =
  | "save_details"
  | "convert_to_quote"
  | "convert_to_awaiting"
  | "mark_paid"
  | "mark_delivered"
  | "mark_delivery_transit"
  | "set_override"
  | "clear_override"
  | "set_cancel"
  | "set_refund"
  | "save_notes"
  | "log_reminder"
  | "log_followup";

export async function updatePipelineOrder(payload: {
  key: string;
  action?: OrderPipelineAction;
  items?: OrderLineItem[];
  deliveryMethod?: OrderDeliveryMethod;
  deliveryArea?: string;
  deliveryAddress?: string;
  deliveryFee?: number;
  discount?: number;
  customerPhone?: string;
  notes?: string;
  manualStage?: OrderPipelineStage;
  useManualOverride?: boolean;
  cancelled?: boolean;
  cancelledReason?: string;
  refundFlag?: OrderRefundFlag;
  refundAmount?: number;
  refundNote?: string;
  reminderLabel?: string;
}): Promise<{ data: OrderPipelineRecord | null; error: string | null }> {
  const token = await getAccessToken();
  if (!token) return { data: null, error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/orders/pipeline", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { record?: OrderPipelineRecord; error?: string };
  if (!res.ok || !json.record) {
    return { data: null, error: json.error || "Could not update order." };
  }
  return { data: json.record, error: null };
}

export interface PaymentsWorkspaceResponse {
  rows: HydratedPaymentRow[];
  settlements: PaystackSettlementItem[];
  settlementSyncError?: string | undefined;
  reconcileIssues?: Array<{ reference: string; reason: string }> | undefined;
  summary: PaymentsWorkspaceSummary;
  settingsPayments: PaymentsSetupConfig;
  subaccountConfigured: boolean;
  payoutAccount: MerchantPayoutAccount | null;
  payoutHistory: MerchantPayoutChange[];
  payoutNotifications: MerchantSecurityNotification[];
  paystackConfigured: boolean;
  businessName: string;
}

export async function fetchPaymentsWorkspace(): Promise<PaymentsWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await withImpersonationFetch("/api/payments/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as PaymentsWorkspaceResponse & { error?: string };
  if (!res.ok) throw new Error(json.error || "Could not load payments ledger.");
  return json;
}

export async function generateOrderPaymentLink(payload: {
  key: string;
  balanceOnly?: boolean | undefined;
}): Promise<{
  record?: PaymentRecord | undefined;
  paymentUrl?: string | undefined;
  reference?: string | undefined;
  documentToken?: string | undefined;
  invoicePath?: string | undefined;
  receiptPath?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to generate payment links." };
  const res = await withImpersonationFetch("/api/payments/link", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    record?: PaymentRecord;
    paymentUrl?: string;
    reference?: string;
    documentToken?: string;
    invoicePath?: string;
    receiptPath?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not generate payment link." };
  return json;
}

export async function fetchPublicOrderDocument(
  token: string,
  type?: "invoice" | "receipt" | undefined,
): Promise<PublicOrderDocument> {
  const access = await getAccessToken().catch(() => null);
  const qs = type ? `?type=${type}` : "";
  const res = await withImpersonationFetch(`/api/documents/${encodeURIComponent(token)}${qs}`, {
    ...(access ? { headers: { Authorization: `Bearer ${access}` } } : {}),
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  const json = (await res.json()) as PublicOrderDocument & { error?: string };
  if (!res.ok) {
    throw new Error(json.error || "Invoice or receipt link is invalid or unavailable.");
  }
  return json;
}

export async function manageDocumentLinks(payload: {
  action: "revoke" | "regenerate";
  key: string;
  type?: "all" | "invoice" | "receipt";
  reason?: string;
  orderNumber?: number | undefined;
}): Promise<{ ok?: boolean; invoiceUrl?: string; receiptUrl?: string | null; error?: string }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/documents/links", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    invoiceUrl?: string;
    receiptUrl?: string | null;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not update the document links." };
  return json;
}

export async function verifyOrderPayment(payload: {
  key: string;
  reference?: string | undefined;
}): Promise<{
  record?: PaymentRecord | undefined;
  paystackStatus?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to verify payments." };
  const res = await withImpersonationFetch("/api/payments/verify-order", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    record?: PaymentRecord;
    paystackStatus?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not verify payment with Paystack." };
  return json;
}

export async function sendPaymentNudgeOrReceipt(payload: {
  key: string;
  kind: "nudge" | "receipt";
  message?: string | undefined;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  templatePayload?: {
    templateId?: string | undefined;
    templateName?: string | undefined;
    language?: string | undefined;
    variables?: Record<string, string> | undefined;
    idempotencyKey?: string | undefined;
  } | undefined;
}): Promise<{
  ok?: boolean | undefined;
  sentViaCloudApi?: boolean | undefined;
  cloudApiConfigured?: boolean | undefined;
  cloudApiError?: string | undefined;
  whatsappUrl?: string | null | undefined;
  wabaMessageId?: string | undefined;
  dispatch?: WhatsAppTemplateDispatchRecord | undefined;
  record?: PaymentRecord | null | undefined;
  code?: string | undefined;
  window?: WhatsApp24hWindowEvaluation | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to send WhatsApp messages." };
  const res = await withImpersonationFetch("/api/payments/send-nudge", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    sentViaCloudApi?: boolean;
    cloudApiConfigured?: boolean;
    cloudApiError?: string;
    whatsappUrl?: string | null;
    wabaMessageId?: string;
    dispatch?: WhatsAppTemplateDispatchRecord;
    record?: PaymentRecord | null;
    code?: string;
    window?: WhatsApp24hWindowEvaluation;
    error?: string;
  };
  if (!res.ok) {
    return {
      ok: false,
      error: json.error || "Could not send message.",
      ...(json.code ? { code: json.code } : {}),
      ...(json.window ? { window: json.window } : {}),
    };
  }
  return json;
}

export async function reconcilePaystackSettlements(): Promise<{
  ok?: boolean | undefined;
  settlements?: PaystackSettlementItem[] | undefined;
  reconciledCount?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/payments/settlements/reconcile", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    ok?: boolean;
    settlements?: PaystackSettlementItem[];
    reconciledCount?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not sync Paystack settlements." };
  return json;
}

export async function fetchPaystackBanks(): Promise<{
  banks: PaystackBankOption[];
  source: string;
}> {
  const token = await getAccessToken();
  if (!token) return { banks: [], source: "none" };
  const res = await withImpersonationFetch("/api/payments/banks", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return { banks: [], source: "error" };
  return (await res.json()) as { banks: PaystackBankOption[]; source: string };
}

export async function connectPaystackSubaccount(payload: {
  mode: "create" | "link";
  businessName?: string | undefined;
  bankCode?: string | undefined;
  bankName?: string | undefined;
  accountNumber?: string | undefined;
  existingSubaccountCode?: string | undefined;
  payoutSchedule?: "daily" | "weekly" | "manual" | undefined;
  autoSendReceipt?: boolean | undefined;
  currentPassword: string;
}): Promise<{
  payments?: PaymentsSetupConfig | undefined;
  subaccountCode?: string | undefined;
  verificationStatus?: "verified" | undefined;
  notificationCreated?: boolean | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to connect your subaccount." };
  const res = await withImpersonationFetch("/api/payments/subaccount", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    payments?: PaymentsSetupConfig;
    subaccountCode?: string;
    verificationStatus?: "verified";
    notificationCreated?: boolean;
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not connect subaccount.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}

export async function issuePaymentRefund(payload: {
  key: string;
  refundType: "partial" | "full";
  amount: number;
  reason: string;
  idempotencyKey: string;
}): Promise<{
  record?: PaymentRecord | undefined;
  paystackSynced?: boolean | undefined;
  refundReference?: string | undefined;
  confirmationStatus?: "pending" | "unknown" | "processed" | undefined;
  error?: string | undefined;
  retrySameRequest?: boolean | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to issue refunds." };
  const res = await withImpersonationFetch("/api/payments/refund", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json().catch(() => ({}))) as {
    record?: PaymentRecord;
    paystackSynced?: boolean;
    refundReference?: string;
    confirmationStatus?: "pending" | "unknown" | "processed";
    error?: string;
    retrySameRequest?: boolean;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not record refund.",
      ...(json.retrySameRequest ? { retrySameRequest: true } : {}),
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}

export async function reconcilePaymentRefund(key: string): Promise<{
  record?: PaymentRecord | null | undefined;
  openRefunds?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to check refunds." };
  try {
    const res = await withImpersonationFetch("/api/payments/refund/reconcile", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      record?: PaymentRecord | null;
      openRefunds?: number;
      error?: string;
    };
    if (!res.ok) return { error: json.error || "Could not check this refund with Paystack." };
    return json;
  } catch {
    return { error: "Could not reach the server. Try again." };
  }
}

// ───────────────────────────── CUSTOMERS CRM SYNC ─────────────────────────────

export interface CustomersWorkspaceResponse {
  customers: HydratedCustomer[];
  duplicateGroups: DuplicateCustomerGroup[];
  autoCreatedCount: number;
  shopName: string;
  currency: string;
}

export async function fetchCustomersWorkspace(): Promise<CustomersWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await withImpersonationFetch("/api/customers/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as CustomersWorkspaceResponse & { error?: string };
  if (!res.ok) throw new Error(json.error || "Could not load customers.");
  return json;
}

export async function createCustomerProfile(payload: {
  name: string;
  phone?: string | undefined;
  email?: string | undefined;
  channel?: string | undefined;
  notes?: string | undefined;
  tags?: string[] | undefined;
  preferences?: CustomerPreferences | undefined;
}): Promise<{ ok: boolean; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/customers/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not add customer." };
  return { ok: true };
}

export async function updateCustomerProfile(payload: {
  customerId: string;
  name?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  channel?: string | undefined;
  notes?: string | undefined;
  tags?: string[] | undefined;
  preferences?: CustomerPreferences | undefined;
  optedOut?: boolean | undefined;
  optOutReason?: string | undefined;
}): Promise<{ ok: boolean; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/customers/profile", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not update customer profile." };
  return { ok: true };
}

export async function addCustomerFeedback(payload: {
  customerId: string;
  rating: number;
  comment: string;
  orderNumber?: number | undefined;
  source?: "follow_up" | "storefront" | "manual" | undefined;
}): Promise<{ feedback?: CustomerFeedback | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/customers/feedback", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { feedback?: CustomerFeedback; error?: string };
  if (!res.ok) return { error: json.error || "Could not save feedback." };
  return { feedback: json.feedback };
}

export async function importCustomersBatch(payload: {
  rows: Array<{
    name: string;
    phone: string;
    email: string;
    channel: string;
    tags: string[];
    notes: string;
  }>;
  updateExisting: boolean;
}): Promise<{
  imported?: number | undefined;
  updated?: number | undefined;
  skipped?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/customers/import", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    imported?: number;
    updated?: number;
    skipped?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not import contacts." };
  return json;
}

export async function mergeDuplicateCustomers(payload: {
  primaryId: string;
  secondaryIds: string[];
}): Promise<{
  ok?: boolean | undefined;
  mergedCount?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/customers/merge", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    mergedCount?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not merge duplicate profiles." };
  return json;
}

// ───────────────────────────── FOLLOW-UPS SYNC ─────────────────────────────

export interface HydratedFollowUpDraft extends FollowUpDraftItem {
  optedOut?: boolean | undefined;
  optOutReason?: string | undefined;
}

export interface FollowUpCustomerSummary {
  id: string;
  name: string;
  phone: string;
  channel: string;
  optedOut: boolean;
  optOutReason: string;
  orderCount: number;
  totalSpent: number;
  owesAmount: number;
  lastPurchaseAt: string | null;
  segments: HydratedCustomer["segments"];
  orders: HydratedCustomer["orders"];
}

export interface FollowUpsWorkspaceResponse {
  rules: FollowUpRule[];
  drafts: HydratedFollowUpDraft[];
  policy: FollowUpSchedulePolicy;
  ruleStats: FollowUpRuleAttribution[];
  starterTemplates: FollowUpTemplateSample[];
  whatsappTemplates: WhatsAppTemplateItem[];
  customers: FollowUpCustomerSummary[];
  optOutCount: number;
  shopName: string;
  quietHoursActiveNow: boolean;
  providerStatus: {
    whatsappCloudApi: boolean;
    whatsappDisplayPhone: string;
    instagramConnected: boolean;
    facebookConnected: boolean;
  };
}

export async function fetchFollowUpsWorkspace(): Promise<FollowUpsWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await withImpersonationFetch("/api/follow-ups/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as FollowUpsWorkspaceResponse & { error?: string };
  if (!res.ok) throw new Error(json.error || "Could not load follow-ups.");
  return json;
}

export async function saveFollowUpRule(payload: {
  id?: string | undefined;
  name: string;
  category: FollowUpRuleCategory;
  enabled: boolean;
  triggerLabel?: string | undefined;
  delayValue: number;
  delayUnit: "hours" | "days";
  targetSegment: "all" | "vip" | "repeat" | "lapsed" | "unpaid" | "recent_buyers";
  channel: "auto" | "WhatsApp" | "Instagram" | "Facebook";
  templateBody: string;
  attachPaystackLink: boolean;
  cooldownDays: number;
  maxSendsPerCustomer: number;
}): Promise<{ rule?: FollowUpRule | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/follow-ups/rules", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { rule?: FollowUpRule; error?: string };
  if (!res.ok) return { error: json.error || "Could not save rule." };
  return { rule: json.rule };
}

export async function deleteFollowUpRule(
  ruleId: string,
): Promise<{ ok: boolean; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Please sign in again." };
  const res = await withImpersonationFetch(`/api/follow-ups/rules/${encodeURIComponent(ruleId)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as { error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not delete rule." };
  return { ok: true };
}

export async function runFollowUpRule(ruleId: string): Promise<{
  createdCount?: number | undefined;
  skippedOptOut?: number | undefined;
  skippedFrequencyCap?: number | undefined;
  skippedAlreadyQueued?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/follow-ups/rules/${encodeURIComponent(ruleId)}/run`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const json = (await res.json()) as {
    createdCount?: number;
    skippedOptOut?: number;
    skippedFrequencyCap?: number;
    skippedAlreadyQueued?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not run rule." };
  return json;
}

export async function saveFollowUpPolicy(
  policy: FollowUpSchedulePolicy,
): Promise<{ policy?: FollowUpSchedulePolicy | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/follow-ups/policy", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(policy),
  });
  const json = (await res.json()) as { policy?: FollowUpSchedulePolicy; error?: string };
  if (!res.ok) return { error: json.error || "Could not save scheduling policy." };
  return { policy: json.policy };
}

export async function createFollowUpDraft(payload: {
  customerId?: string | undefined;
  customerIdentityId?: string | undefined;
  conversationId?: string | undefined;
  customerName: string;
  customerPhone?: string | undefined;
  channel?: "WhatsApp" | "Instagram" | "Facebook" | undefined;
  category?: FollowUpRuleCategory | undefined;
  ruleId?: string | undefined;
  ruleName?: string | undefined;
  orderNumber?: number | undefined;
  orderAmount?: number | undefined;
  attachPaystackLink?: boolean | undefined;
  message?: string | undefined;
  scheduledFor?: string | undefined;
  templateId?: string | undefined;
  templateName?: string | undefined;
  templateLanguage?: string | undefined;
  templateVariables?: Record<string, string> | undefined;
}): Promise<{ draft?: FollowUpDraftItem | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/follow-ups/drafts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { draft?: FollowUpDraftItem; error?: string };
  if (!res.ok) return { error: json.error || "Could not create follow-up draft." };
  return { draft: json.draft };
}

export async function loadStarterFollowUpSamples(): Promise<{
  ok?: boolean | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/follow-ups/drafts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ loadSamples: true }),
  });
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok) return { error: json.error || "Could not load sample drafts." };
  return { ok: true };
}

export async function updateFollowUpDraft(
  draftId: string,
  payload: {
    customerName?: string | undefined;
    customerPhone?: string | undefined;
    channel?: "WhatsApp" | "Instagram" | "Facebook" | undefined;
    category?: FollowUpRuleCategory | undefined;
    message?: string | undefined;
    attachPaystackLink?: boolean | undefined;
    status?: "draft" | "scheduled" | "dismissed" | undefined;
    scheduledFor?: string | null | undefined;
    templateId?: string | null | undefined;
    templateName?: string | null | undefined;
    templateLanguage?: string | null | undefined;
    templateVariables?: Record<string, string> | null | undefined;
  },
): Promise<{ draft?: FollowUpDraftItem | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/follow-ups/drafts/${encodeURIComponent(draftId)}`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const json = (await res.json()) as { draft?: FollowUpDraftItem; error?: string };
  if (!res.ok) return { error: json.error || "Could not update draft." };
  return { draft: json.draft };
}

export async function deleteFollowUpDraft(
  draftId: string,
): Promise<{ ok: boolean; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/follow-ups/drafts/${encodeURIComponent(draftId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const json = (await res.json()) as { error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not remove draft." };
  return { ok: true };
}

export async function sendFollowUpDraft(
  draftId: string,
  payload: {
    messageOverride?: string | undefined;
    bypassCap?: boolean | undefined;
    confirmLinkSent?: boolean | undefined;
    templateId?: string | undefined;
    templateName?: string | undefined;
    templateLanguage?: string | undefined;
    templateVariables?: Record<string, string> | undefined;
    idempotencyKey?: string | undefined;
  } = {},
): Promise<{
  ok?: boolean | undefined;
  sent?: boolean | undefined;
  requiresLinkOpen?: boolean | undefined;
  capBlocked?: boolean | undefined;
  providerUsed?: string | undefined;
  whatsappUrl?: string | null | undefined;
  paymentUrl?: string | null | undefined;
  finalMessage?: string | undefined;
  lastTemplateDispatchId?: string | undefined;
  lastDeliveryStatus?: WhatsAppDeliveryStatus | undefined;
  wabaMessageId?: string | undefined;
  code?: string | undefined;
  draft?: FollowUpDraftItem | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/follow-ups/drafts/${encodeURIComponent(draftId)}/send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const json = (await res.json()) as {
    ok?: boolean;
    sent?: boolean;
    requiresLinkOpen?: boolean;
    capBlocked?: boolean;
    providerUsed?: string;
    whatsappUrl?: string | null;
    paymentUrl?: string | null;
    finalMessage?: string;
    lastTemplateDispatchId?: string;
    lastDeliveryStatus?: WhatsAppDeliveryStatus;
    wabaMessageId?: string;
    code?: string;
    draft?: FollowUpDraftItem;
    error?: string;
  };
  if (!res.ok) return { ...json, ok: false };
  return json;
}

export async function bulkSendFollowUpDrafts(draftIds: string[]): Promise<{
  sentApiCount?: number | undefined;
  linkPendingCount?: number | undefined;
  skippedOptOut?: number | undefined;
  skippedCap?: number | undefined;
  whatsappLinks?: Array<{ id: string; customerName: string; whatsappUrl: string }> | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/follow-ups/drafts/bulk-send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ draftIds }),
  });
  const json = (await res.json()) as {
    sentApiCount?: number;
    linkPendingCount?: number;
    skippedOptOut?: number;
    skippedCap?: number;
    whatsappLinks?: Array<{ id: string; customerName: string; whatsappUrl: string }>;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not send selected follow-ups." };
  return json;
}

// ───────────────────────────── CATALOG & DELIVERY FEES API ─────────────────────────────

export interface CatalogWorkspaceResponse {
  products: CatalogProduct[];
  deliveryAreas: DeliveryAreaItem[];
  importLogs: CatalogImportLog[];
  currency: string;
  businessName: string;
  shopSlug: string;
  channels: {
    whatsappConnected: boolean;
    whatsappHasApi: boolean;
    whatsappPhone: string;
    instagramConnected: boolean;
    instagramHasApi: boolean;
    instagramHandle: string;
  };
}

export interface CatalogProductPayload {
  name: string;
  sku: string;
  category: string;
  description: string;
  price: number;
  compareAtPrice?: number | null | undefined;
  available: boolean;
  trackStock: boolean;
  stockCount: number | null;
  lowStockThreshold: number;
  variantOptions: CatalogVariantOption[];
  variants: CatalogVariant[];
  photos: CatalogMediaItem[];
  videos: CatalogMediaItem[];
  sourceChannel?: CatalogSourceChannel | undefined;
  quoteNotes: string;
}

export async function fetchCatalogWorkspace(): Promise<CatalogWorkspaceResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/catalog/workspace", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as CatalogWorkspaceResponse;
}

export async function createCatalogProduct(
  payload: CatalogProductPayload,
): Promise<{ product?: CatalogProduct | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/catalog/products", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { product?: CatalogProduct; error?: string };
  if (!res.ok) return { error: json.error || "Could not create product." };
  return { product: json.product };
}

export async function updateCatalogProduct(
  productId: string,
  payload: CatalogProductPayload,
): Promise<{ product?: CatalogProduct | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/catalog/products/${encodeURIComponent(productId)}`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const json = (await res.json()) as { product?: CatalogProduct; error?: string };
  if (!res.ok) return { error: json.error || "Could not update product." };
  return { product: json.product };
}

export async function patchCatalogProductQuick(
  productId: string,
  payload: {
    available?: boolean | undefined;
    stockCount?: number | null | undefined;
    stockDelta?: number | undefined;
  },
): Promise<{ product?: CatalogProduct | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/catalog/products/${encodeURIComponent(productId)}/quick`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const json = (await res.json()) as { product?: CatalogProduct; error?: string };
  if (!res.ok) return { error: json.error || "Could not update product." };
  return { product: json.product };
}

export async function deleteCatalogProduct(
  productId: string,
): Promise<{ ok: boolean; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { ok: false, error: "Please sign in again." };
  const res = await withImpersonationFetch(
    `/api/catalog/products/${encodeURIComponent(productId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const json = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok) return { ok: false, error: json.error || "Could not delete product." };
  return { ok: true };
}

export async function saveCatalogDeliveryAreas(
  deliveryAreas: DeliveryAreaItem[],
): Promise<{ deliveryAreas?: DeliveryAreaItem[] | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/catalog/delivery-areas", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ deliveryAreas }),
  });
  const json = (await res.json()) as { deliveryAreas?: DeliveryAreaItem[]; error?: string };
  if (!res.ok) return { error: json.error || "Could not save delivery fees." };
  return { deliveryAreas: json.deliveryAreas };
}

export async function uploadCatalogMedia(payload: {
  kind: "image" | "video";
  mimeType: string;
  base64Data: string;
  label?: string | undefined;
}): Promise<{ item?: CatalogMediaItem | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/catalog/media", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    id?: string;
    kind?: "image" | "video";
    url?: string;
    mimeType?: string;
    label?: string;
    sizeBytes?: number;
    error?: string;
  };
  if (!res.ok || !json.id || !json.url) {
    return { error: json.error || "Could not upload media." };
  }
  return {
    item: {
      id: json.id,
      kind: json.kind || payload.kind,
      url: json.url,
      mimeType: json.mimeType || payload.mimeType,
      label: json.label || payload.label || "",
      ...(typeof json.sizeBytes === "number" ? { sizeBytes: json.sizeBytes } : {}),
    },
  };
}

export async function importSocialCatalog(
  payload:
    | {
        mode: "meta_api";
        source: "whatsapp" | "instagram";
        updateExisting: boolean;
      }
    | {
        mode: "parsed";
        source: "whatsapp" | "instagram";
        updateExisting: boolean;
        items: ImportedCatalogDraft[];
      },
): Promise<{
  ok?: boolean | undefined;
  connectedApi?: boolean | undefined;
  reason?: string | undefined;
  importedCount?: number | undefined;
  updatedCount?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/catalog/import/social", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    connectedApi?: boolean;
    reason?: string;
    importedCount?: number;
    updatedCount?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Catalog import failed." };
  return json;
}

// ───────────────────────────── INSIGHTS & AI GROWTH ADVISOR API ─────────────────────────────

export async function fetchInsightsWorkspace(
  days: InsightsRangeDays,
): Promise<InsightsWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await withImpersonationFetch(`/api/insights/workspace?days=${days}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as InsightsWorkspaceResponse & { error?: string };
  if (!res.ok) throw new Error(json.error || "Could not load insights workspace.");
  return json;
}

export async function generateInsightsAiAdvisor(days: InsightsRangeDays): Promise<{
  aiBrief?: InsightsAiBrief | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/insights/ai-advisor", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ days }),
  });
  const json = (await res.json()) as { aiBrief?: InsightsAiBrief; error?: string };
  if (!res.ok || !json.aiBrief) {
    return { error: json.error || "Could not generate AI growth recommendations." };
  }
  return { aiBrief: json.aiBrief };
}

// ───────────────────────────── ENTERPRISE STOREFRONT APIS ─────────────────────────────

export interface StorefrontAnalyticsResponse {
  analytics: TenantStorefrontAnalytics;
  abandonedBags: AbandonedBagRecord[];
  topProducts: Array<{ productId: string; name: string; views: number }>;
  conversion: {
    viewToBagPct: number;
    bagToCheckoutPct: number;
    checkoutToPurchasePct: number;
  };
}

export async function fetchStorefrontAnalytics(): Promise<StorefrontAnalyticsResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch("/api/storefront/analytics", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as StorefrontAnalyticsResponse;
}

export async function updateAbandonedBagStatusClient(
  bagId: string,
  status: "recovered" | "dismissed",
): Promise<{ bag?: AbandonedBagRecord | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/storefront/abandoned-bag/status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ bagId, status }),
  });
  const json = (await res.json()) as { bag?: AbandonedBagRecord; error?: string };
  if (!res.ok) return { error: json.error || "Could not update abandoned bag status." };
  return { bag: json.bag };
}

export interface CouponValidationResult {
  valid: boolean;
  code: string;
  discountAmount: number;
  kind?: "percent" | "fixed" | undefined;
  value?: number | undefined;
  description?: string | undefined;
  reason?: string | undefined;
}

export async function validateStorefrontCoupon(
  slug: string,
  code: string,
  itemsSubtotal: number,
): Promise<CouponValidationResult> {
  const res = await withImpersonationFetch(
    `/api/storefront/${encodeURIComponent(slug)}/validate-coupon`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, itemsSubtotal }),
    },
  );
  const json = (await res.json()) as CouponValidationResult & { error?: string };
  if (!res.ok) {
    return {
      valid: false,
      code: code.trim().toUpperCase(),
      discountAmount: 0,
      reason: json.error || json.reason || "Could not validate promo code.",
    };
  }
  return json;
}

export type GuestTrackedStatusStage =
  "awaiting_payment" | "paid" | "out_for_delivery" | "delivered" | "cancelled";

export interface GuestTrackedOrder {
  orderNumber: number;
  reference?: string | undefined;
  customerName: string;
  itemsSummary: string;
  total: number;
  deliveryMethod: OrderDeliveryMethod;
  deliveryAddress: string;
  statusStage: GuestTrackedStatusStage;
  stageLabel: string;
  isPaid: boolean;
  paymentUrl?: string | undefined;
  invoicePath?: string | undefined;
  receiptPath?: string | undefined;
  whatsappUrl?: string | undefined;
  createdAt: string;
  updatedAt: string;
  timeline: Array<{ label: string; at: string; kind: string }>;
}

export async function trackGuestStorefrontOrder(
  slug: string,
  orderQuery: string,
  phone: string,
): Promise<{ order?: GuestTrackedOrder | undefined; error?: string | undefined }> {
  const res = await withImpersonationFetch(
    `/api/storefront/${encodeURIComponent(slug)}/track-order`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orderQuery, phone }),
    },
  );
  const json = (await res.json()) as { order?: GuestTrackedOrder; error?: string };
  if (!res.ok || !json.order) {
    return { error: json.error || "Could not find a matching order." };
  }
  return { order: json.order };
}

export async function captureAbandonedStorefrontBag(
  slug: string,
  payload: {
    customerName?: string | undefined;
    customerPhone: string;
    customerEmail?: string | undefined;
    itemsSummary: string;
    subtotal: number;
  },
): Promise<{ ok: boolean; bagId?: string | undefined }> {
  try {
    const res = await withImpersonationFetch(
      `/api/storefront/${encodeURIComponent(slug)}/abandoned-bag`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) return { ok: false };
    return (await res.json()) as { ok: boolean; bagId?: string };
  } catch {
    return { ok: false };
  }
}

export async function submitVerifiedStorefrontReview(
  slug: string,
  payload: {
    productId?: string | undefined;
    orderNumber: string;
    phone: string;
    rating: number;
    comment: string;
  },
): Promise<{ review?: PublicStorefrontReview | undefined; error?: string | undefined }> {
  const res = await withImpersonationFetch(`/api/storefront/${encodeURIComponent(slug)}/reviews`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { review?: PublicStorefrontReview; error?: string };
  if (!res.ok || !json.review) {
    return { error: json.error || "Could not submit review." };
  }
  return { review: json.review };
}

export function trackStorefrontFunnelEvent(
  slug: string,
  event: "store_view" | "product_view" | "add_to_bag" | "checkout_start",
  productId?: string,
): void {
  if (typeof window === "undefined" || !slug) return;
  try {
    void withImpersonationFetch(`/api/storefront/${encodeURIComponent(slug)}/track-event`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event, productId }),
      keepalive: true,
    });
  } catch {
    // Non-blocking telemetry
  }
}

export async function fetchSocialLeadsUnreadCount(): Promise<number> {
  const token = await getAccessToken();
  if (!token) return 0;
  try {
    const res = await withImpersonationFetch("/api/social-leads?countOnly=1", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return 0;
    const json = (await res.json()) as { pendingCount?: number };
    return typeof json.pendingCount === "number" ? json.pendingCount : 0;
  } catch {
    return 0;
  }
}

export async function fetchSocialLeadsWorkspace(
  forceSync = false,
): Promise<SocialLeadsWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error("Sign in to view Social Leads.");
  }
  const endpoint = forceSync ? "/api/social-leads?sync=1" : "/api/social-leads";
  const res = await withImpersonationFetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as SocialLeadsWorkspaceResponse & { error?: string };
  if (!res.ok) {
    throw new Error(json.error || "Could not load Social Leads.");
  }
  return json;
}

export async function fetchSocialLeadThread(leadId: string): Promise<SocialLeadThreadResponse> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error("Sign in to view comment threads.");
  }
  const res = await withImpersonationFetch(
    `/api/social-leads/thread?leadId=${encodeURIComponent(leadId)}`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const json = (await res.json()) as SocialLeadThreadResponse & { error?: string };
  if (!res.ok) {
    throw new Error(json.error || "Could not load comment thread.");
  }
  return json;
}

export async function ingestManualSocialComment(payload: {
  platform: SocialLeadPlatform;
  commenterHandle: string;
  commenterName?: string | undefined;
  commentText: string;
  postId?: string | undefined;
  postCaption?: string | undefined;
  postMediaUrl?: string | undefined;
  productId?: string | undefined;
}): Promise<{
  stored: boolean;
  lead?: SocialLeadRecord | undefined;
  suppressedReason?: string | undefined;
  suppressedLabel?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { stored: false, error: "Sign in to log comments." };
  const res = await withImpersonationFetch("/api/social-leads/ingest-comment", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    stored?: boolean;
    lead?: SocialLeadRecord;
    suppressedReason?: string;
    suppressedLabel?: string;
    error?: string;
  };
  if (!res.ok) return { stored: false, error: json.error || "Could not classify comment." };
  return {
    stored: Boolean(json.stored),
    lead: json.lead,
    suppressedReason: json.suppressedReason,
    suppressedLabel: json.suppressedLabel,
  };
}

export type SocialLeadReplyResult = {
  lead?: SocialLeadRecord | undefined;
  delivered?: boolean | undefined;
  provider?: string | undefined;
  messageId?: string | undefined;
  conversationId?: string | undefined;
  reason?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
  remedialAction?: string | undefined;
  reconnectUrl?: string | undefined;
  missingPermissions?: string[] | undefined;
  missingTasks?: string[] | undefined;
  canSaveManualFallback?: boolean | undefined;
};

type RawSocialLeadReplyJson = {
  lead?: SocialLeadRecord;
  delivered?: boolean;
  provider?: string;
  messageId?: string;
  conversationId?: string;
  reason?: string;
  error?: string;
  code?: string;
  remedialAction?: string;
  reconnectUrl?: string;
  missingPermissions?: string[];
  missingTasks?: string[];
  canSaveManualFallback?: boolean;
};

function parseSocialLeadReplyJson(
  ok: boolean,
  json: RawSocialLeadReplyJson,
  fallbackError: string,
): SocialLeadReplyResult {
  const metaFields: Partial<SocialLeadReplyResult> = {
    ...(json.provider ? { provider: json.provider } : {}),
    ...(json.messageId ? { messageId: json.messageId } : {}),
    ...(json.conversationId ? { conversationId: json.conversationId } : {}),
    ...(json.reason ? { reason: json.reason } : {}),
    ...(json.code ? { code: json.code } : {}),
    ...(json.remedialAction ? { remedialAction: json.remedialAction } : {}),
    ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    ...(Array.isArray(json.missingPermissions) && json.missingPermissions.length > 0
      ? { missingPermissions: json.missingPermissions }
      : {}),
    ...(Array.isArray(json.missingTasks) && json.missingTasks.length > 0
      ? { missingTasks: json.missingTasks }
      : {}),
    ...(json.canSaveManualFallback !== undefined
      ? { canSaveManualFallback: Boolean(json.canSaveManualFallback) }
      : {}),
  };

  if (!ok) {
    return {
      error: json.error || json.reason || fallbackError,
      delivered: Boolean(json.delivered),
      ...metaFields,
    };
  }

  return {
    ...(json.lead ? { lead: json.lead } : {}),
    delivered: Boolean(json.delivered),
    ...metaFields,
  };
}

export async function sendSocialLeadDm(payload: {
  leadId: string;
  message: string;
  productId?: string | null | undefined;
  manualConfirm?: boolean | undefined;
}): Promise<SocialLeadReplyResult> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to send DM replies." };
  const res = await withImpersonationFetch("/api/social-leads/reply-dm", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as RawSocialLeadReplyJson;
  return parseSocialLeadReplyJson(res.ok, json, "Could not send DM reply.");
}

export async function sendSocialLeadPublicReply(payload: {
  leadId: string;
  message: string;
  manualConfirm?: boolean | undefined;
}): Promise<SocialLeadReplyResult> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to post public replies." };
  const res = await withImpersonationFetch("/api/social-leads/reply-public", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as RawSocialLeadReplyJson;
  return parseSocialLeadReplyJson(res.ok, json, "Could not post public reply.");
}

export async function convertSocialLeadToCustomer(leadId: string): Promise<{
  lead?: SocialLeadRecord | undefined;
  customerId?: string | undefined;
  alreadyExisted?: boolean | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to save customers." };
  const res = await withImpersonationFetch("/api/social-leads/convert-customer", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ leadId }),
  });
  const json = (await res.json()) as {
    lead?: SocialLeadRecord;
    customerId?: string;
    alreadyExisted?: boolean;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not add lead to Customers." };
  return {
    lead: json.lead,
    customerId: json.customerId,
    alreadyExisted: json.alreadyExisted,
  };
}

export async function updateSocialLeadStatus(payload: {
  leadId: string;
  status?: SocialLeadStatus | undefined;
  productId?: string | null | undefined;
  applyProductToPost?: boolean | undefined;
}): Promise<{ lead?: SocialLeadRecord | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update leads." };
  const res = await withImpersonationFetch("/api/social-leads/status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { lead?: SocialLeadRecord; error?: string };
  if (!res.ok) return { error: json.error || "Could not update lead." };
  return { lead: json.lead };
}

export async function fetchSocialContentWorkspace(
  sync = false,
): Promise<SocialContentWorkspaceResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await withImpersonationFetch(`/api/social-content${sync ? "?sync=1" : ""}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return (await res.json()) as SocialContentWorkspaceResponse;
}

export async function uploadSocialMedia(payload: {
  kind: "image" | "video";
  mimeType: string;
  base64Data: string;
  label?: string | undefined;
}): Promise<{
  url?: string | undefined;
  mimeType?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Please sign in again." };
  const res = await withImpersonationFetch("/api/social-content/media", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let json: {
    url?: string;
    mimeType?: string;
    error?: string;
  } = {};
  try {
    json = (await res.json()) as typeof json;
  } catch {
    json = {};
  }
  if (!res.ok || !json.url) {
    return {
      error: json.error || `Could not upload media (HTTP ${res.status}).`,
    };
  }
  return { url: json.url, mimeType: json.mimeType };
}

export async function createOrPublishSocialContent(payload: {
  action: "save_draft" | "publish";
  caption: string;
  mediaType: SocialContentMediaType;
  mediaUrl?: string | undefined;
  mediaUrls?: string[] | undefined;
  targets: SocialPublishPlatform[];
  linkedProductId?: string | undefined;
  note?: string | undefined;
  tiktokOptions?: TikTokPostOptions | undefined;
}): Promise<{
  item?: SocialContentItem | undefined;
  workspace?: SocialContentWorkspaceResponse | undefined;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to manage social content." };
  const res = await withImpersonationFetch("/api/social-content", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let json: {
    item?: SocialContentItem;
    workspace?: SocialContentWorkspaceResponse;
    results?: Record<
      string,
      { error?: string; code?: string; missingPermissions?: string[]; reconnectUrl?: string }
    >;
    error?: string;
    code?: string;
    missingPermissions?: string[];
    reconnectUrl?: string;
  } = {};
  try {
    json = (await res.json()) as typeof json;
  } catch {
    json = {};
  }
  if (!res.ok) {
    const channelErrs = json.results
      ? Object.entries(json.results)
          .map(([k, v]) => (v?.error ? `${k}: ${v.error}` : ""))
          .filter(Boolean)
      : [];
    return {
      item: json.item,
      error:
        json.error ||
        (channelErrs.length > 0
          ? channelErrs.join(" · ")
          : `Could not save or publish post (HTTP ${res.status}).`),
      ...(json.code ? { code: json.code } : {}),
      ...(Array.isArray(json.missingPermissions)
        ? { missingPermissions: json.missingPermissions }
        : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    item: json.item,
    workspace: json.workspace,
    ...(json.code ? { code: json.code } : {}),
    ...(Array.isArray(json.missingPermissions)
      ? { missingPermissions: json.missingPermissions }
      : {}),
    ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
  };
}

export async function updateSocialContentItem(
  id: string,
  payload: {
    caption?: string | undefined;
    mediaType?: SocialContentMediaType | undefined;
    mediaUrl?: string | undefined;
    mediaUrls?: string[] | undefined;
    targets?: SocialPublishPlatform[] | undefined;
    linkedProductId?: string | null | undefined;
    note?: string | null | undefined;
    publishNow?: boolean | undefined;
    tiktokOptions?: TikTokPostOptions | undefined;
  },
): Promise<{
  item?: SocialContentItem | undefined;
  workspace?: SocialContentWorkspaceResponse | undefined;
  notices?: string[] | undefined;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update social content." };
  const res = await withImpersonationFetch(`/api/social-content/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  let json: {
    item?: SocialContentItem;
    workspace?: SocialContentWorkspaceResponse;
    notices?: string[];
    error?: string;
    code?: string;
    missingPermissions?: string[];
    reconnectUrl?: string;
  } = {};
  try {
    json = (await res.json()) as typeof json;
  } catch {
    json = {};
  }
  if (!res.ok) {
    return {
      error: json.error || `Could not update post (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(Array.isArray(json.missingPermissions)
        ? { missingPermissions: json.missingPermissions }
        : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    item: json.item,
    workspace: json.workspace,
    notices: json.notices,
    ...(json.code ? { code: json.code } : {}),
    ...(Array.isArray(json.missingPermissions)
      ? { missingPermissions: json.missingPermissions }
      : {}),
    ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
  };
}

export async function deleteSocialContentItem(
  id: string,
  deleteRemote = false,
): Promise<{
  deleted?: boolean | undefined;
  notices?: string[] | undefined;
  workspace?: SocialContentWorkspaceResponse | undefined;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to delete social content." };
  const res = await withImpersonationFetch(
    `/api/social-content/${encodeURIComponent(id)}${deleteRemote ? "?deleteRemote=1" : ""}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  let json: {
    deleted?: boolean;
    notices?: string[];
    workspace?: SocialContentWorkspaceResponse;
    error?: string;
    code?: string;
    missingPermissions?: string[];
    reconnectUrl?: string;
  } = {};
  try {
    json = (await res.json()) as typeof json;
  } catch {
    json = {};
  }
  if (!res.ok) {
    return {
      error: json.error || `Could not delete post (HTTP ${res.status}).`,
      ...(json.code ? { code: json.code } : {}),
      ...(Array.isArray(json.missingPermissions)
        ? { missingPermissions: json.missingPermissions }
        : {}),
      ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
    };
  }
  return {
    deleted: json.deleted,
    notices: json.notices,
    workspace: json.workspace,
    ...(json.code ? { code: json.code } : {}),
    ...(Array.isArray(json.missingPermissions)
      ? { missingPermissions: json.missingPermissions }
      : {}),
    ...(json.reconnectUrl ? { reconnectUrl: json.reconnectUrl } : {}),
  };
}

// ── Account Security, MFA Assurance, Recovery & Notifications ────────────────

export async function fetchMfaStatusSnapshot(): Promise<{
  snapshot?: MfaStatusSnapshot | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to view security status." };
  const res = await withImpersonationFetch("/api/security/mfa/status", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json().catch(() => ({}))) as MfaStatusSnapshot & { error?: string };
  if (!res.ok) return { error: json.error || "Could not load MFA security status." };
  return { snapshot: json };
}

export async function generateMfaRecoveryCodesClient(): Promise<{
  codes?: string[] | undefined;
  batchId?: string | undefined;
  generatedAt?: string | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to generate recovery codes." };
  const res = await withImpersonationFetch("/api/security/mfa/recovery-codes", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({}),
  });
  const json = (await res.json().catch(() => ({}))) as {
    codes?: string[];
    batchId?: string;
    generatedAt?: string;
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not generate recovery codes.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}

export async function redeemMfaRecoveryCodeClient(payload: {
  password: string;
  recoveryCode: string;
  unenrollLostFactors?: boolean | undefined;
}): Promise<{
  ok?: boolean | undefined;
  remainingCodes?: number | undefined;
  unenrolledFactors?: string[] | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in first to verify a recovery code." };
  const res = await withImpersonationFetch("/api/security/mfa/recover", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      password: payload.password,
      recoveryCode: payload.recoveryCode,
      unenrollLostFactors: payload.unenrollLostFactors ?? true,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    remainingCodes?: number;
    unenrolledFactors?: string[];
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not verify backup recovery code." };
  return json;
}

export async function revokeSecuritySessionsClient(scope: "global" | "others"): Promise<{
  ok?: boolean | undefined;
  revokedImpersonations?: number | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to manage active sessions." };
  const res = await withImpersonationFetch("/api/security/sessions/revoke", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ scope }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    revokedImpersonations?: number;
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not revoke active sessions.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}

export async function markSecurityNotificationsReadClient(notificationIds?: string[]): Promise<{
  ok?: boolean | undefined;
  markedCount?: number | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update security alerts." };
  const res = await withImpersonationFetch("/api/security/notifications/read", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ notificationIds }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    markedCount?: number;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not mark notifications read." };
  return json;
}

export async function recordSecurityEventClient(
  kind: "mfa_enabled" | "mfa_disabled" | "password_changed",
): Promise<{
  ok?: boolean | undefined;
  error?: string | undefined;
  mfaDetail?: MfaChallengeDetail | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to record security event." };
  const res = await withImpersonationFetch("/api/security/events", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ kind }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  };
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    return {
      error: json.error || "Could not verify security action.",
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return json;
}
