import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type {
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  StorefrontSnapshot,
} from "@/lib/storefront-types";

export interface MineStorefrontResponse {
  storefront: StorefrontSnapshot | null;
  pendingOrders: PendingStorefrontOrder[];
  pendingInquiries: PendingStorefrontInquiry[];
  envStatus: {
    geminiConfigured: boolean;
    paystackConfigured: boolean;
    whatsappConfigured: boolean;
    storagePersistent?: boolean;
  };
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

  if (pendingOrders.length > 0) {
    const { data: existingOrders } = await supabase
      .from("orders")
      .select("order_number,customer_name,items");
    const { data: existingCustomers } = await supabase.from("customers").select("name,phone");

    const knownCustomerNames = new Set(
      (existingCustomers ?? []).map((c) => c.name.trim().toLowerCase()),
    );
    let nextOrderNum = (existingOrders ?? []).reduce(
      (max, o) => Math.max(max, o.order_number),
      1000,
    );

    for (const ord of pendingOrders) {
      const alreadyExists = (existingOrders ?? []).some(
        (e) =>
          e.order_number === ord.orderNumber &&
          e.customer_name.trim().toLowerCase() === ord.customerName.trim().toLowerCase(),
      );

      if (!alreadyExists) {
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

      if (!knownCustomerNames.has(ord.customerName.trim().toLowerCase())) {
        await supabase.from("customers").insert({
          name: ord.customerName,
          phone: ord.customerPhone,
          channel: "Website",
          notes: ord.deliveryAddress ? `Delivery: ${ord.deliveryAddress}` : "",
          tags: ["Website shopper"],
        });
        knownCustomerNames.add(ord.customerName.trim().toLowerCase());
      }

      ackedOrderIds.push(ord.id);
    }
  }

  for (const inq of pendingInquiries) {
    const { data: convo, error: convoErr } = await supabase
      .from("conversations")
      .insert({
        customer_name: inq.customerName,
        channel: inq.channel,
        mode: "you",
      })
      .select("id")
      .single();

    if (convoErr || !convo) continue;

    await supabase.from("messages").insert({
      conversation_id: convo.id,
      sender: "customer",
      body: inq.body,
    });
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
    reconcilePendingStorefrontItems()
      .then((count) => {
        if (!active || count <= 0) return;
        qc.invalidateQueries({ queryKey: ["orders"] });
        qc.invalidateQueries({ queryKey: ["customers"] });
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["messages"] });
        qc.invalidateQueries({ queryKey: ["dashboard"] });
        qc.invalidateQueries({ queryKey: ["storefrontMine"] });
      })
      .catch(() => {
        // Ignore transient sync errors; will retry on next navigation
      });
    return () => {
      active = false;
    };
  }, [qc]);
}
