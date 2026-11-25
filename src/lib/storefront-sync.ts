import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type {
  InboxQuickReply,
  InboxStaffMember,
  InboxSuggestedReply,
  InboxThreadMeta,
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  StorefrontSnapshot,
  TenantChannelsPublicStatus,
  TenantInboxWorkspacePublic,
  ThreadStatusLabel,
} from "@/lib/storefront-types";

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
