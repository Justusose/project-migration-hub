import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type {
  BillingWorkspaceState,
  BusinessProfileSettings,
  DeliveryAreaItem,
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
  RegionPreferences,
  StorefrontSnapshot,
  TenantChannelsPublicStatus,
  TenantInboxWorkspacePublic,
  TenantSettingsWorkspace,
  ThreadStatusLabel,
  WhatsAppTemplateItem,
} from "@/lib/storefront-types";
import type { HydratedPipelineOrder } from "@/lib/orders-pipeline";
import type {
  HydratedPaymentRow,
  PaymentsWorkspaceSummary,
  PaystackBankOption,
  PaystackSettlementItem,
  PublicOrderDocument,
} from "@/lib/payments-ledger";

export interface MineStorefrontResponse {
  storefront: StorefrontSnapshot | null;
  pendingOrders: PendingStorefrontOrder[];
  pendingInquiries: PendingStorefrontInquiry[];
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
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export async function fetchMyStorefrontState(): Promise<MineStorefrontResponse | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetch("/api/storefront/mine", {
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

  const res = await fetch("/api/storefront/sync", {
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

  const res = await fetch("/api/ai/generate-section", {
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
  message: string;
  orderNumber?: number | undefined;
  itemsSummary?: string | undefined;
  amount?: number | undefined;
  attachPaystackLink?: boolean | undefined;
}): Promise<{ data?: SendWhatsAppResponse | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to send messages." };

  const res = await fetch("/api/whatsapp/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as SendWhatsAppResponse & { error?: string };
  if (!res.ok) return { error: json.error || "Could not prepare WhatsApp message." };
  return { data: json };
}

export async function fetchMyChannels(): Promise<TenantChannelsPublicStatus | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetch("/api/channels", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { channels?: TenantChannelsPublicStatus };
  return json.channels ?? null;
}

export async function connectTenantChannel(
  channel: "whatsapp" | "instagram" | "facebook",
  payload: Record<string, string>,
): Promise<{ channels?: TenantChannelsPublicStatus | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to connect channels." };
  const res = await fetch(`/api/channels/${channel}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    channels?: TenantChannelsPublicStatus;
    error?: string;
  };
  if (!res.ok) return { error: json.error || `Could not connect ${channel}.` };
  return { channels: json.channels };
}

export async function disconnectTenantChannel(
  channel: "whatsapp" | "instagram" | "facebook",
): Promise<{ channels?: TenantChannelsPublicStatus | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to disconnect channels." };
  const res = await fetch(`/api/channels/${channel}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    channels?: TenantChannelsPublicStatus;
    error?: string;
  };
  if (!res.ok) return { error: json.error || `Could not disconnect ${channel}.` };
  return { channels: json.channels };
}

export async function sendChannelReply(payload: {
  channel: "Instagram" | "Facebook";
  customerName: string;
  message: string;
}): Promise<{ delivered: boolean; reason?: string | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { delivered: false, error: "Sign in to reply." };
  const res = await fetch("/api/channels/reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { delivered?: boolean; reason?: string; error?: string };
  if (!res.ok) return { delivered: false, error: json.error || "Could not send reply." };
  return { delivered: Boolean(json.delivered), reason: json.reason };
}

export async function fetchInboxWorkspace(): Promise<{
  workspace: TenantInboxWorkspacePublic;
  channels: TenantChannelsPublicStatus;
} | null> {
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetch("/api/inbox/workspace", {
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
}): Promise<{ threadMeta?: InboxThreadMeta | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update thread." };
  const res = await fetch("/api/inbox/thread-meta", {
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
  const res = await fetch("/api/inbox/quick-replies", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ quickReplies }),
  });
  const json = (await res.json()) as { quickReplies?: InboxQuickReply[]; error?: string };
  if (!res.ok) return { error: json.error || "Could not save quick replies." };
  return { quickReplies: json.quickReplies };
}

export async function saveStaffTeam(
  staff: InboxStaffMember[],
): Promise<{ staff?: InboxStaffMember[] | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to update team." };
  const res = await fetch("/api/inbox/team", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ staff }),
  });
  const json = (await res.json()) as { staff?: InboxStaffMember[]; error?: string };
  if (!res.ok) return { error: json.error || "Could not update team." };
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
  const res = await fetch("/api/inbox/suggest-reply", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { suggestion?: InboxSuggestedReply; error?: string };
  if (!res.ok) return { error: json.error || "Could not generate suggested reply." };
  return { suggestion: json.suggestion };
}

export async function resolveSuggestedReply(
  conversationId: string,
  action: "approve" | "dismiss",
): Promise<boolean> {
  const token = await getAccessToken();
  if (!token) return false;
  const res = await fetch("/api/inbox/suggest-reply/resolve", {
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
  const res = await fetch("/api/inbox/media", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { token?: string; url?: string; error?: string };
  if (!res.ok) return { error: json.error || "Could not upload media." };
  return { token: json.token, url: json.url };
}

export async function fetchAuthenticatedMediaBlobUrl(url: string): Promise<string | null> {
  if (!url.startsWith("/api/inbox/media/")) return url;
  const token = await getAccessToken();
  if (!token) return null;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const blob = await res.blob();
  return URL.createObjectURL(blob);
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
  const res = await fetch("/api/settings/workspace", {
    headers: { Authorization: `Bearer ${token}` },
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
  const res = await fetch("/api/settings/section", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { settings?: TenantSettingsWorkspace; error?: string };
  if (!res.ok) return { error: json.error || "Could not save settings." };
  return { settings: json.settings };
}

export async function runChannelsHealthCheck(): Promise<{
  channels?: TenantChannelsPublicStatus | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to check channel health." };
  const res = await fetch("/api/channels/health", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as { channels?: TenantChannelsPublicStatus; error?: string };
  if (!res.ok) return { error: json.error || "Could not run health check." };
  return { channels: json.channels };
}

export async function startMetaOAuth(
  channel: "whatsapp" | "instagram" | "facebook" | "all",
): Promise<{
  configured: boolean;
  url?: string | undefined;
  callbackUrl?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { configured: false, error: "Sign in to connect channels." };
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const params = new URLSearchParams({ channel, origin });
  const res = await fetch(`/api/oauth/meta/start?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return (await res.json()) as {
    configured: boolean;
    url?: string;
    callbackUrl?: string;
    error?: string;
  };
}

export async function syncWhatsAppTemplates(): Promise<{
  templates?: WhatsAppTemplateItem[] | undefined;
  syncedFromMeta?: boolean | undefined;
  message?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to sync templates." };
  const res = await fetch("/api/settings/templates/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = (await res.json()) as {
    templates?: WhatsAppTemplateItem[];
    syncedFromMeta?: boolean;
    message?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not sync templates." };
  return json;
}

export async function startBillingCheckout(
  payload:
    | { kind: "plan"; planId: "starter" | "growth" | "business" }
    | { kind: "topup"; packId: "pack_500" | "pack_2000" | "pack_5000" },
): Promise<{
  requiresPayment?: boolean | undefined;
  paymentUrl?: string | undefined;
  reference?: string | undefined;
  billing?: BillingWorkspaceState | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to manage billing." };
  const res = await fetch("/api/settings/billing/checkout", {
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
  const res = await fetch("/api/settings/billing/verify", {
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
  const res = await fetch("/api/settings/export", {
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
  a.download = `oja-business-export-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { ok: true };
}

export async function deleteMyAccount(
  confirmation: string,
): Promise<{ deleted?: boolean | undefined; error?: string | undefined }> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to delete account." };
  const res = await fetch("/api/settings/account/delete", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ confirmation }),
  });
  const json = (await res.json()) as { deleted?: boolean; error?: string };
  if (!res.ok) return { error: json.error || "Could not delete account." };
  return json;
}

export async function appendMessageToCustomerInbox(params: {
  customerName: string;
  body: string;
  sender: "you" | "customer";
  channel?: string | undefined;
  mode?: "you" | "oja" | undefined;
}): Promise<boolean> {
  const cleanName = params.customerName.trim();
  if (!cleanName || !params.body.trim()) return false;

  const { data: existingConvo } = await supabase
    .from("conversations")
    .select("id,mode")
    .ilike("customer_name", cleanName)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  let convoId = existingConvo?.id ?? "";
  const nextMode =
    params.mode ?? (params.sender === "customer" ? "you" : (existingConvo?.mode ?? "you"));

  if (convoId) {
    await supabase
      .from("conversations")
      .update({ mode: nextMode, updated_at: new Date().toISOString() })
      .eq("id", convoId);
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
    if (convoErr || !created) return false;
    convoId = created.id;
  }

  const { error: msgErr } = await supabase.from("messages").insert({
    conversation_id: convoId,
    sender: params.sender,
    body: params.body,
  });

  return !msgErr;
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
        if (ord.status === "paid" && existing.status === "awaiting") {
          await supabase.from("orders").update({ status: "paid" }).eq("id", existing.id);
        }
      } else {
        nextOrderNum = Math.max(nextOrderNum + 1, ord.orderNumber);
        const { error: ordErr } = await supabase.from("orders").insert({
          order_number: nextOrderNum,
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

  for (const inq of pendingInquiries) {
    const ok = await appendMessageToCustomerInbox({
      customerName: inq.customerName,
      body: inq.body,
      sender: "customer",
      channel: inq.channel,
      mode: "you",
    });
    if (!ok) continue;

    if (inq.customerPhone) {
      await ensureClientCustomer(inq.customerName, inq.customerPhone, inq.channel);
    }
    ackedInquiryIds.push(inq.id);
  }

  if (ackedOrderIds.length > 0 || ackedInquiryIds.length > 0) {
    await fetch("/api/storefront/ack-pending", {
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
          qc.invalidateQueries({ queryKey: ["dashboard"] });
          qc.invalidateQueries({ queryKey: ["storefrontMine"] });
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
  const res = await fetch("/api/orders/workspace", {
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
  const res = await fetch("/api/orders/create", {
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
  const res = await fetch("/api/orders/pipeline", {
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
  summary: PaymentsWorkspaceSummary;
  settingsPayments: PaymentsSetupConfig;
  subaccountConfigured: boolean;
  paystackConfigured: boolean;
  businessName: string;
}

export async function fetchPaymentsWorkspace(): Promise<PaymentsWorkspaceResponse> {
  const token = await getAccessToken();
  if (!token) throw new Error("Please sign in again.");
  const res = await fetch("/api/payments/workspace", {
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
  const res = await fetch("/api/payments/link", {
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

export async function fetchPublicOrderDocument(token: string): Promise<PublicOrderDocument> {
  const res = await fetch(`/api/documents/${encodeURIComponent(token)}`);
  const json = (await res.json()) as PublicOrderDocument & { error?: string };
  if (!res.ok) {
    throw new Error(json.error || "Invoice or receipt link is invalid or unavailable.");
  }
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
  const res = await fetch("/api/payments/verify-order", {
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
  message: string;
}): Promise<{
  ok?: boolean | undefined;
  sentViaCloudApi?: boolean | undefined;
  cloudApiConfigured?: boolean | undefined;
  cloudApiError?: string | undefined;
  whatsappUrl?: string | null | undefined;
  record?: PaymentRecord | null | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to send WhatsApp messages." };
  const res = await fetch("/api/payments/send-nudge", {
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
    record?: PaymentRecord | null;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not send message." };
  return json;
}

export async function fetchPaystackBanks(): Promise<{
  banks: PaystackBankOption[];
  source: string;
}> {
  const token = await getAccessToken();
  if (!token) return { banks: [], source: "none" };
  const res = await fetch("/api/payments/banks", {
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
}): Promise<{
  payments?: PaymentsSetupConfig | undefined;
  subaccountCode?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to connect your subaccount." };
  const res = await fetch("/api/payments/subaccount", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    payments?: PaymentsSetupConfig;
    subaccountCode?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not connect subaccount." };
  return json;
}

export async function issuePaymentRefund(payload: {
  key: string;
  refundType: "partial" | "full";
  amount: number;
  reason: string;
}): Promise<{
  record?: PaymentRecord | undefined;
  paystackSynced?: boolean | undefined;
  refundReference?: string | undefined;
  error?: string | undefined;
}> {
  const token = await getAccessToken();
  if (!token) return { error: "Sign in to issue refunds." };
  const res = await fetch("/api/payments/refund", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    record?: PaymentRecord;
    paystackSynced?: boolean;
    refundReference?: string;
    error?: string;
  };
  if (!res.ok) return { error: json.error || "Could not record refund." };
  return json;
}
