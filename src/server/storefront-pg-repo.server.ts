import crypto from "node:crypto";
import { aggregateInventoryLines, type InventoryLine } from "../lib/checkout-inventory";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildCustomerIdentityKey,
  normalizeCustomerAssetId,
  normalizeCustomerProvider,
  normalizeProviderScopedId,
  parseCustomerIdentityKey,
  type CustomerIdentityProvider,
  type CustomerIdentityRecord,
} from "../lib/customer-identity";
import type {
  AbandonedBagRecord,
  InboxQuickReply,
  InboxStaffMember,
  InboxSuggestedReply,
  InboxThreadMeta,
  OrderPipelineRecord,
  PaymentRecord,
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  StorefrontAnalyticsDailyBucket,
  StorefrontAnalyticsEventType,
  StorefrontSnapshot,
  TenantInboxWorkspacePublic,
  TenantOrdersWorkspace,
  TenantPaymentsWorkspace,
  TenantSettingsWorkspace,
  TenantStorefrontAnalytics,
} from "../lib/storefront-types";
import type {
  TenantCustomersWorkspace,
  TenantFollowUpsWorkspace,
} from "../lib/customers-followups";
import type { TenantCatalogWorkspace } from "../lib/catalog";
import type { TenantInsightsWorkspace } from "../lib/insights";
import type { SocialLeadRecord, TenantSocialLeadsWorkspace } from "../lib/social-leads";
import type { TenantSocialContentWorkspace } from "../lib/social-content";
import type {
  StoredCatalogMediaMeta,
  StoredInboxMediaMeta,
  TenantFacebookChannel,
  TenantInstagramChannel,
  TenantSocialChannels,
  TenantTikTokChannel,
  TenantWhatsAppChannel,
} from "./storefront-store.server";
import {
  batchUpsertRows,
  callPgRpc,
  casSaveRow,
  casUpdateRow,
  decryptDbSecret,
  encryptDbSecret,
  inspectDbSecret,
  isPgUniqueViolation,
  isUuid,
  OptimisticLockError,
  requireOrCheckPgTable,
  withOptimisticRetry,
} from "./postgres-db.server";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function phoneTailDigits(phone: string): string {
  const d = (phone || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

/**
 * Resolves a Supabase service client if the target table is provisioned.
 * Also guards UUID syntax for `user_id uuid` columns when running in fallback-allowed mode.
 */
async function pgForTenantTable(table: string, userId?: string): Promise<SupabaseClient | null> {
  if (userId !== undefined && !isUuid(userId)) {
    return null;
  }
  return requireOrCheckPgTable(table);
}

// ── Storefronts & Coupons ────────────────────────────────────────────────────

function mapStorefrontRow(row: Record<string, unknown>): StorefrontSnapshot {
  const snap = asRecord(row["snapshot"]) as unknown as StorefrontSnapshot;
  return {
    ...snap,
    slug: String(row["slug"] ?? snap.slug ?? ""),
    userId: String(row["user_id"] ?? snap.userId ?? ""),
    businessName: String(row["business_name"] ?? snap.businessName ?? ""),
    whatsappPhone: String(row["whatsapp_phone"] ?? snap.whatsappPhone ?? ""),
    published: Boolean(row["published"] ?? snap.published ?? false),
    ...(row["custom_domain"] ? { customDomain: String(row["custom_domain"]) } : {}),
    updatedAt: String(row["updated_at"] ?? snap.updatedAt ?? new Date().toISOString()),
  };
}

export function buildStorefrontRow(saved: StorefrontSnapshot): Record<string, unknown> {
  const s = saved as unknown as Record<string, unknown>;
  return {
    slug: saved.slug.trim().toLowerCase(),
    user_id: saved.userId,
    business_name: saved.businessName || "",
    tagline: typeof s["tagline"] === "string" ? s["tagline"] : "",
    description: typeof s["description"] === "string" ? s["description"] : "",
    whatsapp_phone: saved.whatsappPhone || "",
    city: typeof s["city"] === "string" ? s["city"] : "",
    category: typeof s["category"] === "string" ? s["category"] : "",
    currency: typeof s["currency"] === "string" ? s["currency"] : "NGN",
    custom_domain: saved.customDomain ? saved.customDomain.trim().toLowerCase() : null,
    published: Boolean(saved.published),
    logo_url: typeof s["logoUrl"] === "string" ? s["logoUrl"] : null,
    banner_url: typeof s["bannerUrl"] === "string" ? s["bannerUrl"] : null,
    delivery_fee:
      typeof s["deliveryFee"] === "number" && Number.isFinite(s["deliveryFee"])
        ? Math.max(0, Math.round(s["deliveryFee"]))
        : 0,
    free_delivery_over:
      typeof s["freeDeliveryOver"] === "number" && Number.isFinite(s["freeDeliveryOver"])
        ? Math.max(0, Math.round(s["freeDeliveryOver"]))
        : null,
    paystack_enabled: Boolean(s["paystackEnabled"]),
    bank_transfer_enabled: Boolean(s["bankTransferEnabled"]),
    theme: saved.theme ?? {},
    trust: saved.trust ?? {},
    pixels: saved.pixels ?? {},
    snapshot: saved,
    updated_at: saved.updatedAt || new Date().toISOString(),
  };
}

export async function pgGetStorefrontBySlug(
  slug: string,
): Promise<{ handled: boolean; value: StorefrontSnapshot | null }> {
  const client = await pgForTenantTable("tenant_storefronts");
  if (!client) return { handled: false, value: null };
  const clean = slug.trim().toLowerCase();
  const { data, error } = await client
    .from("tenant_storefronts")
    .select("*")
    .eq("slug", clean)
    .maybeSingle();
  if (error) throw new Error(`Failed to load storefront: ${error.message}`);
  if (!data) return { handled: true, value: null };
  return { handled: true, value: mapStorefrontRow(data as Record<string, unknown>) };
}

export async function pgGetStorefrontByUserId(
  userId: string,
): Promise<{ handled: boolean; value: StorefrontSnapshot | null }> {
  const client = await pgForTenantTable("tenant_storefronts", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_storefronts")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load merchant storefront: ${error.message}`);
  return { handled: true, value: data ? mapStorefrontRow(data as Record<string, unknown>) : null };
}

export async function pgFindStorefrontSlugByCustomDomain(
  cleanHost: string,
): Promise<{ handled: boolean; value: string | null }> {
  const client = await pgForTenantTable("tenant_storefronts");
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_storefronts")
    .select("slug")
    .eq("published", true)
    .ilike("custom_domain", cleanHost)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Failed to resolve storefront domain: ${error.message}`);
  return { handled: true, value: data?.slug ? String(data.slug) : null };
}

export async function pgFindStorefrontByPhoneTail(
  tail: string,
): Promise<{ handled: boolean; value: StorefrontSnapshot | null }> {
  const client = await pgForTenantTable("tenant_storefronts");
  if (!client) return { handled: false, value: null };
  const { data, error } = await client.from("tenant_storefronts").select("*").limit(2000);
  if (error) throw new Error(`Failed to query storefront phone: ${error.message}`);
  const rows = (data ?? []) as Record<string, unknown>[];
  const matched = rows.find((r) => {
    const digits = String(r["whatsapp_phone"] ?? "").replace(/\D/g, "");
    return digits.length >= 10 && digits.slice(-10) === tail;
  });
  return { handled: true, value: matched ? mapStorefrontRow(matched) : null };
}

export async function pgUpsertStorefront(
  snapshot: StorefrontSnapshot,
  mergeFn: (
    existingSlugOwner: StorefrontSnapshot | null,
    existingUserStorefront: StorefrontSnapshot | null,
  ) => StorefrontSnapshot,
): Promise<
  | { handled: false }
  | {
      handled: true;
      result: { ok: true; snapshot: StorefrontSnapshot } | { ok: false; conflict: string };
    }
> {
  const client = await pgForTenantTable("tenant_storefronts", snapshot.userId);
  if (!client) return { handled: false };
  const cleanSlug = snapshot.slug.trim().toLowerCase();

  const result = await withOptimisticRetry(async () => {
    const [slugRes, userRes] = await Promise.all([
      client.from("tenant_storefronts").select("*").eq("slug", cleanSlug).maybeSingle(),
      client.from("tenant_storefronts").select("*").eq("user_id", snapshot.userId).maybeSingle(),
    ]);
    if (slugRes.error) throw new Error(slugRes.error.message);
    if (userRes.error) throw new Error(userRes.error.message);

    const slugRow = slugRes.data as Record<string, unknown> | null;
    const userRow = userRes.data as Record<string, unknown> | null;

    if (slugRow && String(slugRow["user_id"]) !== snapshot.userId) {
      return {
        ok: false as const,
        conflict: `The shop link "${snapshot.slug}" is already taken.`,
      };
    }

    const existingSlugOwner = slugRow ? mapStorefrontRow(slugRow) : null;
    const existingUserSf = userRow ? mapStorefrontRow(userRow) : null;
    const saved = mergeFn(existingSlugOwner, existingUserSf);
    const dbRow = buildStorefrontRow({ ...saved, slug: cleanSlug });

    try {
      if (userRow) {
        const expectedVersion = Number(userRow["version"] ?? 1);
        const oldSlug = String(userRow["slug"]);
        await casUpdateRow({
          client,
          table: "tenant_storefronts",
          match: { user_id: snapshot.userId, slug: oldSlug },
          expectedVersion,
          patch: dbRow,
          recordKey: `storefront:${snapshot.userId}`,
        });
      } else {
        await casSaveRow({
          client,
          table: "tenant_storefronts",
          match: { user_id: snapshot.userId },
          expectedVersion: null,
          row: dbRow,
          recordKey: `storefront:${snapshot.userId}`,
        });
      }
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        // Re-check whether another merchant claimed the slug simultaneously
        const check = await client
          .from("tenant_storefronts")
          .select("user_id")
          .eq("slug", cleanSlug)
          .maybeSingle();
        if (check.data && String(check.data.user_id) !== snapshot.userId) {
          return {
            ok: false as const,
            conflict: `The shop link "${snapshot.slug}" is already taken.`,
          };
        }
        throw new OptimisticLockError("tenant_storefronts", cleanSlug, 0);
      }
      throw err;
    }

    // Sync normalized storefront_coupons child table if available
    if (
      Array.isArray(saved.coupons) &&
      (await pgForTenantTable("storefront_coupons", snapshot.userId))
    ) {
      const couponRows = saved.coupons.map((c) => {
        const cr = c as unknown as Record<string, unknown>;
        return {
          id: c.id,
          storefront_slug: cleanSlug,
          user_id: snapshot.userId,
          code: c.code.trim().toUpperCase(),
          discount_type: cr["type"] === "fixed" ? "fixed" : "percent",
          discount_value: Math.max(0, Math.round(Number(cr["value"] ?? 0))),
          min_order_amount: Math.max(0, Math.round(Number(cr["minOrderAmount"] ?? 0))),
          max_uses: typeof cr["maxUses"] === "number" ? cr["maxUses"] : null,
          used_count: Math.max(0, Math.round(Number(c.usedCount ?? 0))),
          active: cr["active"] !== false,
          expires_at:
            typeof cr["expiresAt"] === "string" && cr["expiresAt"] ? cr["expiresAt"] : null,
          payload: c,
          updated_at: saved.updatedAt,
        };
      });
      await batchUpsertRows({
        client,
        table: "storefront_coupons",
        rows: couponRows,
        onConflict: "id",
      });
    }

    return { ok: true as const, snapshot: { ...saved, slug: cleanSlug } };
  });

  return { handled: true, result };
}

export async function pgUpdateStorefrontPhone(
  userId: string,
  cleanPhone: string,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_storefronts", userId);
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("tenant_storefronts")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) return;
    const row = data as Record<string, unknown>;
    if (String(row["whatsapp_phone"] ?? "") === cleanPhone) return;
    const snap = mapStorefrontRow(row);
    const nowIso = new Date().toISOString();
    const updatedSnap: StorefrontSnapshot = {
      ...snap,
      whatsappPhone: cleanPhone,
      updatedAt: nowIso,
    };
    await casUpdateRow({
      client,
      table: "tenant_storefronts",
      match: { user_id: userId },
      expectedVersion: Number(row["version"] ?? 1),
      patch: { whatsapp_phone: cleanPhone, snapshot: updatedSnap, updated_at: nowIso },
      recordKey: `storefront:${userId}`,
    });
  });
  return true;
}

export async function pgIncrementStorefrontCouponUsage(
  cleanSlug: string,
  cleanCode: string,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_storefronts");
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("tenant_storefronts")
      .select("*")
      .eq("slug", cleanSlug)
      .maybeSingle();
    if (error || !data) return;
    const row = data as Record<string, unknown>;
    const snap = mapStorefrontRow(row);
    if (!Array.isArray(snap.coupons)) return;
    let changed = false;
    const nextCoupons = snap.coupons.map((c) => {
      if (c.code.trim().toUpperCase() === cleanCode) {
        changed = true;
        return { ...c, usedCount: c.usedCount + 1 };
      }
      return c;
    });
    if (!changed) return;
    const nowIso = new Date().toISOString();
    await casUpdateRow({
      client,
      table: "tenant_storefronts",
      match: { slug: cleanSlug },
      expectedVersion: Number(row["version"] ?? 1),
      patch: { snapshot: { ...snap, coupons: nextCoupons, updatedAt: nowIso }, updated_at: nowIso },
      recordKey: `storefront:${cleanSlug}`,
    });
    const couponsClient = await pgForTenantTable("storefront_coupons");
    if (couponsClient) {
      const target = nextCoupons.find((c) => c.code.trim().toUpperCase() === cleanCode);
      if (target) {
        await couponsClient
          .from("storefront_coupons")
          .update({ used_count: target.usedCount, payload: target, updated_at: nowIso })
          .eq("id", target.id);
      }
    }
  });
  return true;
}

// ── Normalized Channel Configs & External Contacts ───────────────────────────

function rowToChannels(
  userId: string,
  rows: Record<string, unknown>[],
  extContacts?: Record<string, string>,
): TenantSocialChannels | null {
  if (rows.length === 0 && (!extContacts || Object.keys(extContacts).length === 0)) {
    return null;
  }
  const out: TenantSocialChannels = { userId };
  if (extContacts && Object.keys(extContacts).length > 0) {
    out.externalContacts = extContacts;
  }
  for (const r of rows) {
    const platform = String(r["platform"] ?? "");
    if (r["meta_user_id"] && !out.metaUserId) {
      out.metaUserId = String(r["meta_user_id"]);
    }
    const meta = asRecord(r["metadata"]);
    const accessTokenInfo = inspectDbSecret(r["encrypted_access_token"] as string | null);
    const accessToken = accessTokenInfo.value;
    const refreshToken = decryptDbSecret(r["encrypted_refresh_token"] as string | null);
    const appSecret = decryptDbSecret(r["encrypted_app_secret"] as string | null);
    const baseCommon = {
      connected: Boolean(r["connected"]),
      ...(r["connection_mode"]
        ? { connectionMode: String(r["connection_mode"]) as "oauth" | "easy" | "manual" }
        : {}),
      ...(r["app_id"] ? { appId: String(r["app_id"]) } : {}),
      ...(r["config_id"] ? { configId: String(r["config_id"]) } : {}),
      ...(accessToken ? { accessToken } : {}),
      ...(accessTokenInfo.status === "decrypt_failed" ? { tokenDecryptFailed: true } : {}),
      ...(r["verify_token"] ? { verifyToken: String(r["verify_token"]) } : {}),
      ...(appSecret ? { appSecret } : {}),
      ...(r["last_health_check"]
        ? { lastHealthCheck: r["last_health_check"] as TenantFacebookChannel["lastHealthCheck"] }
        : {}),
      ...(r["capabilities_snapshot"]
        ? {
            capabilitiesSnapshot: r[
              "capabilities_snapshot"
            ] as TenantFacebookChannel["capabilitiesSnapshot"],
          }
        : {}),
      updatedAt: String(r["updated_at"] ?? new Date().toISOString()),
    };

    if (platform === "whatsapp") {
      out.whatsapp = {
        ...(meta as Partial<TenantWhatsAppChannel>),
        ...baseCommon,
        phoneNumberId: String(r["account_id"] ?? ""),
        displayPhone: String(r["account_name"] ?? ""),
        ...(r["waba_id"] ? { wabaId: String(r["waba_id"]) } : {}),
        ...(r["business_id"] ? { businessId: String(r["business_id"]) } : {}),
        ...(r["token_type"]
          ? { tokenType: String(r["token_type"]) as TenantWhatsAppChannel["tokenType"] }
          : {}),
        coexistenceMode: Boolean(r["coexistence_mode"]),
      };
    } else if (platform === "instagram") {
      out.instagram = {
        ...(meta as Partial<TenantInstagramChannel>),
        ...baseCommon,
        accountId: String(r["account_id"] ?? ""),
        handle: String(r["handle"] ?? r["account_name"] ?? ""),
        ...(r["auth_provider"]
          ? { authProvider: String(r["auth_provider"]) as "meta" | "instagram_login" }
          : {}),
        ...(r["linked_page_id"] ? { linkedPageId: String(r["linked_page_id"]) } : {}),
        ...(r["linked_page_name"] ? { linkedPageName: String(r["linked_page_name"]) } : {}),
        ...(r["token_type"]
          ? { tokenType: String(r["token_type"]) as TenantInstagramChannel["tokenType"] }
          : {}),
        ...(r["token_ref"] ? { tokenRef: String(r["token_ref"]) } : {}),
        ...(Array.isArray(r["granted_scopes"])
          ? { grantedScopes: (r["granted_scopes"] as unknown[]).map(String) }
          : {}),
        ...(r["token_expires_at"] ? { tokenExpiresAt: String(r["token_expires_at"]) } : {}),
        ...(r["last_token_refresh_at"]
          ? { lastTokenRefreshAt: String(r["last_token_refresh_at"]) }
          : {}),
        ...(Array.isArray(r["connection_history"]) &&
        (r["connection_history"] as unknown[]).length > 0
          ? {
              connectionHistory: r[
                "connection_history"
              ] as TenantInstagramChannel["connectionHistory"],
            }
          : {}),
      };
    } else if (platform === "facebook") {
      out.facebook = {
        ...(meta as Partial<TenantFacebookChannel>),
        ...baseCommon,
        pageId: String(r["account_id"] ?? ""),
        pageName: String(r["account_name"] ?? ""),
        ...(r["business_id"] ? { businessId: String(r["business_id"]) } : {}),
        ...(r["token_type"]
          ? { tokenType: String(r["token_type"]) as TenantFacebookChannel["tokenType"] }
          : {}),
      };
    } else if (platform === "tiktok" || platform === "tiktok_business") {
      const tt: TenantTikTokChannel = {
        ...(meta as Partial<TenantTikTokChannel>),
        ...baseCommon,
        openId: String(r["account_id"] ?? ""),
        displayName: String(r["account_name"] ?? ""),
        ...(r["handle"] ? { username: String(r["handle"]) } : {}),
        ...(Array.isArray(r["granted_scopes"])
          ? { scopes: (r["granted_scopes"] as unknown[]).map(String) }
          : {}),
        ...(refreshToken ? { refreshToken } : {}),
        ...(r["token_expires_at"] ? { tokenExpiresAt: String(r["token_expires_at"]) } : {}),
      };
      if (platform === "tiktok_business") out.tiktokBusiness = tt;
      else out.tiktok = tt;
    }
  }
  return out;
}

function normalizeChannelConfigRow(
  row: Record<string, unknown>,
  fallbackNow: string,
): Record<string, unknown> {
  return {
    id: row["id"] ?? "",
    user_id: row["user_id"] ?? "",
    platform: row["platform"] ?? "",
    meta_user_id: row["meta_user_id"] ?? null,
    connected: Boolean(row["connected"]),
    connection_mode: row["connection_mode"] ?? null,
    auth_provider: row["auth_provider"] ?? null,
    account_id: typeof row["account_id"] === "string" ? row["account_id"] : "",
    account_name: typeof row["account_name"] === "string" ? row["account_name"] : "",
    handle: typeof row["handle"] === "string" ? row["handle"] : "",
    linked_page_id: row["linked_page_id"] ?? null,
    linked_page_name: row["linked_page_name"] ?? null,
    waba_id: row["waba_id"] ?? null,
    business_id: row["business_id"] ?? null,
    app_id: row["app_id"] ?? null,
    config_id: row["config_id"] ?? null,
    token_type: row["token_type"] ?? null,
    token_ref: row["token_ref"] ?? null,
    coexistence_mode: Boolean(row["coexistence_mode"]),
    encrypted_access_token: row["encrypted_access_token"] ?? null,
    encrypted_refresh_token: row["encrypted_refresh_token"] ?? null,
    encrypted_app_secret: row["encrypted_app_secret"] ?? null,
    verify_token: row["verify_token"] ?? null,
    granted_scopes: Array.isArray(row["granted_scopes"]) ? row["granted_scopes"] : [],
    token_expires_at: row["token_expires_at"] ?? null,
    last_token_refresh_at: row["last_token_refresh_at"] ?? null,
    last_health_check: row["last_health_check"] ?? null,
    capabilities_snapshot: row["capabilities_snapshot"] ?? null,
    connection_history: Array.isArray(row["connection_history"]) ? row["connection_history"] : [],
    metadata:
      row["metadata"] && typeof row["metadata"] === "object" && !Array.isArray(row["metadata"])
        ? row["metadata"]
        : {},
    updated_at: typeof row["updated_at"] === "string" && row["updated_at"] ? row["updated_at"] : fallbackNow,
  };
}

export function buildChannelConfigRows(ch: TenantSocialChannels): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const metaUserId = ch.metaUserId || null;
  const fallbackNow = new Date().toISOString();

  if (ch.whatsapp) {
    const w = ch.whatsapp;
    rows.push(
      normalizeChannelConfigRow(
        {
          id: `${ch.userId}:whatsapp`,
          user_id: ch.userId,
          platform: "whatsapp",
          meta_user_id: metaUserId,
          connected: Boolean(w.connected),
          connection_mode: w.connectionMode ?? null,
          account_id: w.phoneNumberId || "",
          account_name: w.displayPhone || "",
          handle: "",
          waba_id: w.wabaId ?? null,
          business_id: w.businessId ?? null,
          app_id: w.appId ?? null,
          config_id: w.configId ?? null,
          token_type: w.tokenType ?? null,
          coexistence_mode: Boolean(w.coexistenceMode),
          encrypted_access_token: encryptDbSecret(w.accessToken),
          encrypted_app_secret: encryptDbSecret(w.appSecret),
          verify_token: w.verifyToken ?? null,
          granted_scopes: w.capabilitiesSnapshot?.grantedScopes ?? [],
          last_health_check: w.lastHealthCheck ?? null,
          capabilities_snapshot: w.capabilitiesSnapshot ?? null,
          metadata: {},
          updated_at: w.updatedAt || fallbackNow,
        },
        fallbackNow,
      ),
    );
  }
  if (ch.instagram) {
    const ig = ch.instagram;
    rows.push(
      normalizeChannelConfigRow(
        {
          id: `${ch.userId}:instagram`,
          user_id: ch.userId,
          platform: "instagram",
          meta_user_id: metaUserId,
          connected: Boolean(ig.connected),
          connection_mode: ig.connectionMode ?? null,
          auth_provider: ig.authProvider ?? null,
          account_id: ig.accountId || "",
          account_name: ig.handle || "",
          handle: ig.handle || "",
          linked_page_id: ig.linkedPageId ?? null,
          linked_page_name: ig.linkedPageName ?? null,
          app_id: ig.appId ?? null,
          config_id: ig.configId ?? null,
          token_type: ig.tokenType ?? null,
          token_ref: ig.tokenRef ?? null,
          encrypted_access_token: encryptDbSecret(ig.accessToken),
          encrypted_app_secret: encryptDbSecret(ig.appSecret),
          verify_token: ig.verifyToken ?? null,
          granted_scopes: ig.grantedScopes ?? [],
          token_expires_at: ig.tokenExpiresAt ?? null,
          last_token_refresh_at: ig.lastTokenRefreshAt ?? null,
          last_health_check: ig.lastHealthCheck ?? null,
          capabilities_snapshot: ig.capabilitiesSnapshot ?? null,
          connection_history: ig.connectionHistory ?? [],
          metadata: {},
          updated_at: ig.updatedAt || fallbackNow,
        },
        fallbackNow,
      ),
    );
  }
  if (ch.facebook) {
    const fb = ch.facebook;
    rows.push(
      normalizeChannelConfigRow(
        {
          id: `${ch.userId}:facebook`,
          user_id: ch.userId,
          platform: "facebook",
          meta_user_id: metaUserId,
          connected: Boolean(fb.connected),
          connection_mode: fb.connectionMode ?? null,
          account_id: fb.pageId || "",
          account_name: fb.pageName || "",
          handle: "",
          business_id: fb.businessId ?? null,
          app_id: fb.appId ?? null,
          config_id: fb.configId ?? null,
          token_type: fb.tokenType ?? null,
          encrypted_access_token: encryptDbSecret(fb.accessToken),
          encrypted_app_secret: encryptDbSecret(fb.appSecret),
          verify_token: fb.verifyToken ?? null,
          granted_scopes: fb.capabilitiesSnapshot?.grantedScopes ?? [],
          last_health_check: fb.lastHealthCheck ?? null,
          capabilities_snapshot: fb.capabilitiesSnapshot ?? null,
          metadata: {},
          updated_at: fb.updatedAt || fallbackNow,
        },
        fallbackNow,
      ),
    );
  }
  const pushTikTok = (platform: "tiktok" | "tiktok_business", tt?: TenantTikTokChannel) => {
    if (!tt) return;
    const { accessToken, refreshToken, ...safeRest } = tt;
    rows.push(
      normalizeChannelConfigRow(
        {
          id: `${ch.userId}:${platform}`,
          user_id: ch.userId,
          platform,
          meta_user_id: metaUserId,
          connected: Boolean(tt.connected),
          connection_mode: tt.connectionMode ?? null,
          account_id: tt.openId || "",
          account_name: tt.displayName || "",
          handle: tt.username || "",
          encrypted_access_token: encryptDbSecret(accessToken),
          encrypted_refresh_token: encryptDbSecret(refreshToken),
          granted_scopes: tt.scopes ?? [],
          token_expires_at: tt.tokenExpiresAt ?? null,
          last_health_check: tt.lastHealthCheck ?? null,
          metadata: safeRest,
          updated_at: tt.updatedAt || fallbackNow,
        },
        fallbackNow,
      ),
    );
  };
  pushTikTok("tiktok", ch.tiktok);
  pushTikTok("tiktok_business", ch.tiktokBusiness);
  return rows;
}

export async function pgGetTenantChannels(
  userId: string,
): Promise<{ handled: boolean; value: TenantSocialChannels | null }> {
  const client = await pgForTenantTable("tenant_channel_configs", userId);
  if (!client) return { handled: false, value: null };
  const [chRes, extClient] = await Promise.all([
    client.from("tenant_channel_configs").select("*").eq("user_id", userId),
    pgForTenantTable("tenant_external_contacts", userId),
  ]);
  if (chRes.error) throw new Error(`Failed to load tenant channels: ${chRes.error.message}`);
  let extContacts: Record<string, string> | undefined;
  if (extClient) {
    const extRes = await extClient
      .from("tenant_external_contacts")
      .select("contact_key,external_id")
      .eq("user_id", userId);
    if (!extRes.error && extRes.data && extRes.data.length > 0) {
      extContacts = {};
      for (const e of extRes.data) {
        extContacts[String(e.contact_key)] = String(e.external_id);
      }
    }
  }
  return {
    handled: true,
    value: rowToChannels(userId, (chRes.data ?? []) as Record<string, unknown>[], extContacts),
  };
}

export class ChannelAssetConflictError extends Error {
  readonly code = "channel_asset_conflict";
  readonly platform?: "whatsapp" | "instagram" | "facebook" | "tiktok" | "tiktok_business" | undefined;
  readonly accountId?: string | undefined;
  readonly accountLabel?: string | undefined;
  readonly ownerUserId?: string | undefined;

  constructor(params: {
    message: string;
    platform?: "whatsapp" | "instagram" | "facebook" | "tiktok" | "tiktok_business";
    accountId?: string;
    accountLabel?: string;
    ownerUserId?: string;
  }) {
    super(params.message);
    this.name = "ChannelAssetConflictError";
    this.platform = params.platform;
    this.accountId = params.accountId;
    this.accountLabel = params.accountLabel;
    this.ownerUserId = params.ownerUserId;
  }
}

export async function pgSaveTenantChannels(
  userId: string,
  next: TenantSocialChannels,
  previous?: TenantSocialChannels | null,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_channel_configs", userId);
  if (!client) return false;
  // Remove explicitly removed platform keys first so stale slots never collide during upsert
  const removed: string[] = [];
  if (previous?.whatsapp && !next.whatsapp) removed.push("whatsapp");
  if (previous?.instagram && !next.instagram) removed.push("instagram");
  if (previous?.facebook && !next.facebook) removed.push("facebook");
  if (previous?.tiktok && !next.tiktok) removed.push("tiktok");
  if (previous?.tiktokBusiness && !next.tiktokBusiness) removed.push("tiktok_business");
  if (removed.length > 0) {
    const { error: delErr } = await client
      .from("tenant_channel_configs")
      .delete()
      .eq("user_id", userId)
      .in("platform", removed);
    if (delErr) {
      throw new Error(`Failed to remove disconnected channel configs: ${delErr.message}`);
    }
  }
  const rows = buildChannelConfigRows({ ...next, userId });
  if (rows.length > 0) {
    const res = await batchUpsertRows({
      client,
      table: "tenant_channel_configs",
      rows,
      onConflict: "user_id,platform",
    });
    if (res.errors.length > 0) {
      const firstErr = res.errors[0] ?? "";
      const lowerErr = firstErr.toLowerCase();
      if (
        firstErr.includes("23505") ||
        lowerErr.includes("duplicate key") ||
        lowerErr.includes("tenant_channel_configs_active_account_uidx")
      ) {
        for (const row of rows) {
          const accId = typeof row["account_id"] === "string" ? row["account_id"].trim() : "";
          const plat = String(row["platform"] ?? "") as
            | "whatsapp"
            | "instagram"
            | "facebook"
            | "tiktok"
            | "tiktok_business";
          if (!row["connected"] || !accId || !plat) continue;
          const conflict = await pgFindActiveChannelRow({
            platform: plat,
            accountId: accId,
            excludeUserId: userId,
          }).catch(() => null);
          if (conflict?.handled && conflict.row) {
            const label = String(row["handle"] || row["account_name"] || accId).trim();
            throw new ChannelAssetConflictError({
              message: `Channel asset conflict (23505): ${plat} account ${label} is already connected to another Selliboo workspace.`,
              platform: plat,
              accountId: accId,
              accountLabel: label,
              ownerUserId: String(conflict.row["user_id"] ?? ""),
            });
          }
        }
        throw new ChannelAssetConflictError({
          message: `Channel asset conflict (23505): ${firstErr}`,
        });
      }
      throw new Error(`Failed to save tenant channel configs: ${firstErr}`);
    }
  }
  if (next.externalContacts && Object.keys(next.externalContacts).length > 0) {
    const extClient = await pgForTenantTable("tenant_external_contacts", userId);
    if (extClient) {
      const nowIso = new Date().toISOString();
      const extRows = Object.entries(next.externalContacts).map(([k, v]) => ({
        id: `${userId}:${k}`,
        user_id: userId,
        contact_key: k,
        external_id: v,
        updated_at: nowIso,
      }));
      await batchUpsertRows({
        client: extClient,
        table: "tenant_external_contacts",
        rows: extRows,
        onConflict: "user_id,contact_key",
      });
    }
  }
  if (next.customerIdentities && Object.keys(next.customerIdentities).length > 0) {
    for (const ident of Object.values(next.customerIdentities)) {
      if (ident?.providerScopedId?.trim()) {
        await pgSaveCustomerIdentity(ident);
      }
    }
  }
  return true;
}

function isMissingColumnSchemaError(message?: string | null, code?: string | null): boolean {
  if (code === "42703" || code === "PGRST204") return true;
  const m = (message ?? "").toLowerCase();
  return m.includes("column") && (m.includes("does not exist") || m.includes("schema cache"));
}

export function deriveImmutableCustomerIdentityId(
  merchantId: string,
  provider: CustomerIdentityProvider,
  assetId: string,
  providerScopedId: string,
): string {
  const safeAsset = normalizeCustomerAssetId(assetId);
  const safeScoped = normalizeProviderScopedId(provider, providerScopedId);
  const hash = crypto
    .createHash("sha256")
    .update(`${merchantId.trim()}\u001f${provider}\u001f${safeAsset}\u001f${safeScoped}`)
    .digest("hex")
    .slice(0, 24);
  return `cid_${hash}`;
}

function rowToCustomerIdentity(
  userId: string,
  row: Record<string, unknown>,
): CustomerIdentityRecord | null {
  const contactKey = String(row["contact_key"] ?? "").trim();
  const parsedV2 = parseCustomerIdentityKey(contactKey);
  const rawExternal = String(row["provider_scoped_id"] ?? row["external_id"] ?? "").trim();
  const provider: CustomerIdentityProvider = parsedV2
    ? parsedV2.provider
    : row["provider"]
      ? normalizeCustomerProvider(String(row["provider"]))
      : normalizeCustomerProvider(contactKey.split(":")[0] ?? "whatsapp");
  const assetId = normalizeCustomerAssetId(
    parsedV2?.assetId ?? (typeof row["asset_id"] === "string" ? row["asset_id"] : undefined),
  );
  const providerScopedId = normalizeProviderScopedId(
    provider,
    parsedV2?.providerScopedId ?? rawExternal,
  );
  if (!providerScopedId) return null;

  const legacyDisplayFromKey =
    !parsedV2 && contactKey.includes(":")
      ? contactKey.slice(contactKey.indexOf(":") + 1).trim()
      : "";
  const displayName = String(row["display_name"] ?? "").trim() || legacyDisplayFromKey;
  const handle =
    typeof row["handle"] === "string" && row["handle"].trim() ? row["handle"].trim() : undefined;
  const phone =
    typeof row["phone"] === "string" && row["phone"].trim() ? row["phone"].trim() : undefined;
  const conversationId =
    typeof row["conversation_id"] === "string" && row["conversation_id"].trim()
      ? row["conversation_id"].trim()
      : undefined;
  const updatedAt = String(row["updated_at"] ?? new Date().toISOString());
  const firstSeenAt = String(row["first_seen_at"] ?? updatedAt);
  const lastSeenAt = String(row["last_seen_at"] ?? updatedAt);
  const identityKey = buildCustomerIdentityKey(provider, assetId, providerScopedId);
  const rowId = String(row["id"] ?? "").trim();

  return {
    id: rowId.startsWith("cid_")
      ? rowId
      : deriveImmutableCustomerIdentityId(userId, provider, assetId, providerScopedId),
    merchantId: userId,
    provider,
    assetId,
    providerScopedId,
    identityKey,
    displayName,
    ...(handle ? { handle } : {}),
    ...(phone ? { phone } : {}),
    ...(conversationId ? { conversationId } : {}),
    firstSeenAt,
    lastSeenAt,
    updatedAt,
  };
}

export async function pgSaveCustomerIdentity(
  record: CustomerIdentityRecord,
): Promise<{ handled: boolean; record: CustomerIdentityRecord }> {
  const client = await pgForTenantTable("tenant_external_contacts", record.merchantId);
  if (!client) return { handled: false, record };

  const existingRes = await client
    .from("tenant_external_contacts")
    .select("*")
    .eq("user_id", record.merchantId)
    .eq("contact_key", record.identityKey)
    .maybeSingle();

  if (
    existingRes.error &&
    !isMissingColumnSchemaError(existingRes.error.message, existingRes.error.code)
  ) {
    throw new Error(existingRes.error.message);
  }

  const existing = existingRes.data
    ? rowToCustomerIdentity(record.merchantId, existingRes.data as Record<string, unknown>)
    : null;

  const merged: CustomerIdentityRecord = {
    id: existing?.id ?? record.id,
    merchantId: record.merchantId,
    provider: record.provider,
    assetId: record.assetId,
    providerScopedId: record.providerScopedId,
    identityKey: record.identityKey,
    displayName: record.displayName.trim() || existing?.displayName || "",
    ...(record.handle?.trim() || existing?.handle
      ? { handle: record.handle?.trim() || existing?.handle }
      : {}),
    ...(record.phone?.trim() || existing?.phone
      ? { phone: record.phone?.trim() || existing?.phone }
      : {}),
    ...(record.conversationId?.trim() || existing?.conversationId
      ? { conversationId: record.conversationId?.trim() || existing?.conversationId }
      : {}),
    firstSeenAt: existing?.firstSeenAt ?? record.firstSeenAt,
    lastSeenAt: record.lastSeenAt,
    updatedAt: record.updatedAt,
  };

  const fullRow = {
    id: merged.id,
    user_id: merged.merchantId,
    provider: merged.provider,
    asset_id: merged.assetId,
    provider_scoped_id: merged.providerScopedId,
    contact_key: merged.identityKey,
    external_id: merged.providerScopedId,
    display_name: merged.displayName,
    handle: merged.handle ?? null,
    phone: merged.phone ?? null,
    conversation_id: merged.conversationId ?? null,
    first_seen_at: merged.firstSeenAt,
    last_seen_at: merged.lastSeenAt,
    updated_at: merged.updatedAt,
  };

  const { error } = await client
    .from("tenant_external_contacts")
    .upsert(fullRow, { onConflict: "user_id,contact_key" });

  if (error) {
    if (isMissingColumnSchemaError(error.message, error.code)) {
      const legacyUpsert = await client.from("tenant_external_contacts").upsert(
        {
          id: merged.id,
          user_id: merged.merchantId,
          contact_key: merged.identityKey,
          external_id: merged.providerScopedId,
          updated_at: merged.updatedAt,
        },
        { onConflict: "user_id,contact_key" },
      );
      if (legacyUpsert.error) throw new Error(legacyUpsert.error.message);
      return { handled: true, record: merged };
    }
    throw new Error(error.message);
  }

  return { handled: true, record: merged };
}

export async function pgListCustomerIdentities(
  userId: string,
  provider?: CustomerIdentityProvider,
): Promise<{
  handled: boolean;
  identities: CustomerIdentityRecord[];
  legacyMap: Record<string, string>;
}> {
  const client = await pgForTenantTable("tenant_external_contacts", userId);
  if (!client) return { handled: false, identities: [], legacyMap: {} };

  const { data, error } = await client
    .from("tenant_external_contacts")
    .select("*")
    .eq("user_id", userId);
  if (error) throw new Error(error.message);

  const identities: CustomerIdentityRecord[] = [];
  const legacyMap: Record<string, string> = {};
  for (const raw of (data ?? []) as Record<string, unknown>[]) {
    const ck = String(raw["contact_key"] ?? "");
    const ext = String(raw["external_id"] ?? "").trim();
    if (ck && !ck.startsWith("v2:") && ext) {
      legacyMap[ck] = ext;
    }
    const rec = rowToCustomerIdentity(userId, raw);
    if (!rec) continue;
    if (provider && rec.provider !== provider) continue;
    identities.push(rec);
  }
  return { handled: true, identities, legacyMap };
}

export async function pgGetCustomerIdentityById(
  userId: string,
  identityId: string,
): Promise<{ handled: boolean; record: CustomerIdentityRecord | null }> {
  const client = await pgForTenantTable("tenant_external_contacts", userId);
  if (!client) return { handled: false, record: null };
  const { data, error } = await client
    .from("tenant_external_contacts")
    .select("*")
    .eq("user_id", userId)
    .eq("id", identityId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, record: null };
  return {
    handled: true,
    record: rowToCustomerIdentity(userId, data as Record<string, unknown>),
  };
}

export async function pgBindConversationToIdentity(
  userId: string,
  identityId: string,
  conversationId: string,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_external_contacts", userId);
  if (!client) return false;
  const { error } = await client
    .from("tenant_external_contacts")
    .update({
      conversation_id: conversationId,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("id", identityId);
  if (error && !isMissingColumnSchemaError(error.message, error.code)) {
    throw new Error(error.message);
  }
  return true;
}

export async function pgGetThreadMetaByConversation(
  userId: string,
  conversationId: string,
): Promise<{ handled: boolean; value: InboxThreadMeta | null }> {
  const client = await pgForTenantTable("tenant_inbox_threads", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_inbox_threads")
    .select("*")
    .eq("user_id", userId)
    .eq("conversation_id", conversationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  const row = data as Record<string, unknown>;
  const payload = (row["payload"] as InboxThreadMeta | undefined) ?? {
    conversationId,
    internalNote: "",
  };
  return {
    handled: true,
    value: {
      ...payload,
      conversationId,
      ...(typeof row["customer_identity_id"] === "string" && row["customer_identity_id"]
        ? { customerIdentityId: row["customer_identity_id"] }
        : {}),
      ...(typeof row["provider"] === "string" && row["provider"]
        ? { provider: normalizeCustomerProvider(row["provider"]) }
        : {}),
      ...(typeof row["asset_id"] === "string" && row["asset_id"]
        ? { assetId: row["asset_id"] }
        : {}),
      ...(typeof row["provider_scoped_id"] === "string" && row["provider_scoped_id"]
        ? { externalCustomerId: row["provider_scoped_id"] }
        : {}),
    },
  };
}

export async function pgFindConversationIdByIdentity(
  userId: string,
  identityId: string,
): Promise<{ handled: boolean; conversationId: string | null }> {
  const extRes = await pgGetCustomerIdentityById(userId, identityId);
  if (!extRes.handled) return { handled: false, conversationId: null };
  if (extRes.record?.conversationId) {
    return { handled: true, conversationId: extRes.record.conversationId };
  }
  const client = await pgForTenantTable("tenant_inbox_threads", userId);
  if (!client) return { handled: true, conversationId: null };
  const { data, error } = await client
    .from("tenant_inbox_threads")
    .select("conversation_id")
    .eq("user_id", userId)
    .eq("customer_identity_id", identityId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error && !isMissingColumnSchemaError(error.message, error.code)) {
    throw new Error(error.message);
  }
  if (data?.conversation_id) {
    return { handled: true, conversationId: String(data.conversation_id) };
  }
  return { handled: true, conversationId: null };
}

export async function pgSaveExternalContact(
  userId: string,
  contactKey: string,
  externalId: string,
): Promise<boolean> {
  const parsed = parseCustomerIdentityKey(contactKey);
  if (parsed) {
    const nowIso = new Date().toISOString();
    const res = await pgSaveCustomerIdentity({
      id: deriveImmutableCustomerIdentityId(
        userId,
        parsed.provider,
        parsed.assetId,
        parsed.providerScopedId,
      ),
      merchantId: userId,
      provider: parsed.provider,
      assetId: parsed.assetId,
      providerScopedId: parsed.providerScopedId,
      identityKey: contactKey,
      displayName: "",
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      updatedAt: nowIso,
    });
    return res.handled;
  }
  const client = await pgForTenantTable("tenant_external_contacts", userId);
  if (!client) return false;
  const { error } = await client.from("tenant_external_contacts").upsert(
    {
      id: `${userId}:${contactKey}`,
      user_id: userId,
      contact_key: contactKey,
      external_id: externalId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,contact_key" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgGetExternalContact(
  userId: string,
  contactKey: string,
): Promise<{ handled: boolean; value: string | null }> {
  const client = await pgForTenantTable("tenant_external_contacts", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_external_contacts")
    .select("external_id")
    .eq("user_id", userId)
    .eq("contact_key", contactKey)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return { handled: true, value: data?.external_id ? String(data.external_id) : null };
}

export async function pgFindActiveChannelRow(params: {
  platform: "whatsapp" | "instagram" | "facebook" | "tiktok" | "tiktok_business";
  accountId?: string;
  wabaId?: string;
  excludeUserId?: string;
}): Promise<{ handled: boolean; row: Record<string, unknown> | null }> {
  const client = await pgForTenantTable("tenant_channel_configs");
  if (!client) return { handled: false, row: null };
  let q = client
    .from("tenant_channel_configs")
    .select("*")
    .eq("platform", params.platform)
    .eq("connected", true);
  if (params.accountId) q = q.eq("account_id", params.accountId);
  if (params.wabaId) q = q.eq("waba_id", params.wabaId);
  if (params.excludeUserId && isUuid(params.excludeUserId)) {
    q = q.neq("user_id", params.excludeUserId);
  }
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return { handled: true, row: (data as Record<string, unknown> | null) ?? null };
}

// ── Pending Orders, Inquiries & Atomic Checkout Bundle ───────────────────────

export async function pgAddPendingOrder(order: PendingStorefrontOrder): Promise<boolean> {
  const client = await pgForTenantTable("storefront_pending_orders", order.userId);
  if (!client) return false;
  const o = order as unknown as Record<string, unknown>;
  const { error } = await client.from("storefront_pending_orders").upsert(
    {
      id: order.id,
      user_id: order.userId,
      storefront_slug: order.slug ? order.slug.trim().toLowerCase() : null,
      order_number: order.orderNumber,
      payment_reference:
        typeof o["paymentReference"] === "string" && o["paymentReference"].trim()
          ? o["paymentReference"].trim()
          : null,
      customer_name: order.customerName || "",
      customer_phone: order.customerPhone || "",
      customer_email: typeof o["customerEmail"] === "string" ? o["customerEmail"] : "",
      total: Math.max(0, Math.round(Number(order.total ?? 0))),
      payment_method: typeof o["paymentMethod"] === "string" ? o["paymentMethod"] : "transfer",
      payment_status: typeof o["paymentStatus"] === "string" ? o["paymentStatus"] : "pending",
      status: typeof o["status"] === "string" ? o["status"] : "awaiting",
      acked: Boolean(o["acked"] ?? o["syncedToSupabase"]),
      payload: order,
      created_at: order.createdAt || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(`Failed to persist pending order: ${error.message}`);
  return true;
}

export async function pgAddPendingInquiry(inquiry: PendingStorefrontInquiry): Promise<boolean> {
  const client = await pgForTenantTable("storefront_pending_inquiries", inquiry.userId);
  if (!client) return false;
  const iq = inquiry as unknown as Record<string, unknown>;
  const { error } = await client.from("storefront_pending_inquiries").upsert(
    {
      id: inquiry.id,
      user_id: inquiry.userId,
      storefront_slug: typeof iq["slug"] === "string" ? iq["slug"].trim().toLowerCase() : null,
      channel: typeof iq["channel"] === "string" ? iq["channel"] : "Storefront",
      customer_name: inquiry.customerName || "",
      customer_phone: inquiry.customerPhone || "",
      message: inquiry.body || "",
      acked: Boolean(iq["acked"] ?? iq["syncedToSupabase"]),
      payload: inquiry,
      created_at: inquiry.createdAt || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(`Failed to persist pending inquiry: ${error.message}`);
  return true;
}

export async function pgRecordCheckoutBundleTx(params: {
  pendingOrder: PendingStorefrontOrder;
  paymentRecord: PaymentRecord;
  inquiry: PendingStorefrontInquiry;
  appliedCouponCode?: string | undefined;
  stockDecrements?: InventoryLine[] | undefined;
}): Promise<boolean> {
  const client = await pgForTenantTable("storefront_pending_orders", params.pendingOrder.userId);
  if (!client) return false;
  const dayKey = new Date().toISOString().slice(0, 10);
  const rpcRes = await callPgRpc(client, "selliboo_tx_record_checkout_bundle", {
    p_user_id: params.pendingOrder.userId,
    p_pending_order: {
      ...params.pendingOrder,
      inventoryLines: aggregateInventoryLines(params.stockDecrements || []),
    },
    p_payment_tx: params.paymentRecord,
    p_inquiry: params.inquiry,
    p_storefront_slug: params.pendingOrder.slug || null,
    p_coupon_code: params.appliedCouponCode || null,
    p_day_key: dayKey,
    p_revenue: Math.max(0, Math.round(params.pendingOrder.total)),
    p_phone_tail: phoneTailDigits(params.pendingOrder.customerPhone),
  });
  if (rpcRes.ok) return true;
  if (!rpcRes.missing) {
    throw new Error(`Checkout transaction failed: ${rpcRes.error}`);
  }
  throw new Error("Atomic checkout is unavailable. Please try again later.");
}

export async function pgAbortCheckout(userId: string, orderId: string): Promise<void> {
  const client = await pgForTenantTable("inventory_reservations", userId);
  if (!client) throw new Error("Atomic inventory checkout requires database storage.");
  const result = await callPgRpc(client, "selliboo_abort_checkout", {
    p_user_id: userId,
    p_order_id: orderId,
  });
  if (!result.ok) throw new Error(`Could not cancel checkout: ${result.error}`);
}

export async function pgGetPendingOrderByReference(
  reference: string,
): Promise<{ handled: boolean; value: PendingStorefrontOrder | null }> {
  const client = await pgForTenantTable("storefront_pending_orders");
  if (!client) return { handled: false, value: null };
  const cleanRef = reference.trim();
  const { data, error } = await client
    .from("storefront_pending_orders")
    .select("payload")
    .ilike("payment_reference", cleanRef)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.payload) {
    return { handled: true, value: data.payload as PendingStorefrontOrder };
  }
  // Fallback lookup inside tenant_payment_transactions
  const payClient = await pgForTenantTable("tenant_payment_transactions");
  if (payClient) {
    const payRes = await payClient
      .from("tenant_payment_transactions")
      .select("user_id,payload")
      .ilike("reference", cleanRef)
      .limit(1)
      .maybeSingle();
    if (!payRes.error && payRes.data?.payload) {
      const uid = String(payRes.data.user_id);
      const rec = payRes.data.payload as PaymentRecord;
      const sfRes = await pgGetStorefrontByUserId(uid);
      return {
        handled: true,
        value: {
          id: rec.orderId || (rec.key.startsWith("ref:") ? rec.key.slice(4) : rec.key),
          slug: sfRes.value?.slug || "",
          userId: uid,
          orderNumber: rec.orderNumber ?? 0,
          customerName: rec.customerName || "Customer",
          customerPhone: rec.customerPhone || "",
          ...(rec.customerEmail ? { customerEmail: rec.customerEmail } : {}),
          deliveryAddress: "",
          itemsSummary: rec.itemsSummary || "Order payment",
          total: rec.orderAmount,
          status: rec.status === "confirmed" || rec.status === "overpaid" ? "paid" : "awaiting",
          channel: rec.channel || "Website · Paystack",
          paymentReference: rec.reference || cleanRef,
          ...(rec.paymentUrl ? { paymentUrl: rec.paymentUrl } : {}),
          createdAt: rec.createdAt,
          syncedToSupabase: false,
        },
      };
    }
  }
  return { handled: true, value: null };
}

export async function pgFindPaymentKeyByReference(
  userId: string,
  reference: string,
): Promise<{ handled: boolean; value: string | null }> {
  const client = await pgForTenantTable("tenant_payment_transactions", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_payment_transactions")
    .select("tx_key,payload")
    .eq("user_id", userId)
    .ilike("reference", reference.trim())
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  const rec = data.payload as PaymentRecord | undefined;
  return { handled: true, value: rec?.orderId ? `ord:${rec.orderId}` : String(data.tx_key) };
}

export async function pgGetPendingOrderByNumber(
  userId: string,
  orderNumber: number,
): Promise<{ handled: boolean; value: PendingStorefrontOrder | null }> {
  const client = await pgForTenantTable("storefront_pending_orders", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("storefront_pending_orders")
    .select("payload,status,payment_reference,created_at")
    .eq("user_id", userId)
    .eq("order_number", orderNumber)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{
    payload?: PendingStorefrontOrder | null;
    status?: string | null;
    payment_reference?: string | null;
    created_at?: string | null;
  }>;
  if (rows.length === 0) return { handled: true, value: null };
  const rank = (p: PendingStorefrontOrder, row: (typeof rows)[number]): number => {
    let score = 0;
    if (p.status === "paid" || row.status === "paid") score += 100;
    if (p.paymentReference?.trim() || row.payment_reference?.trim()) score += 20;
    if (p.paymentUrl?.trim()) score += 10;
    return score;
  };
  let best: PendingStorefrontOrder | null = null;
  let bestScore = -1;
  let bestTime = -1;
  for (const row of rows) {
    if (!row.payload) continue;
    const p = row.payload;
    const s = rank(p, row);
    const t = new Date(p.createdAt || row.created_at || 0).getTime();
    if (!best || s > bestScore || (s === bestScore && t >= bestTime)) {
      best = p;
      bestScore = s;
      bestTime = t;
    }
  }
  return { handled: true, value: best };
}

export async function pgGetNextOrderNumber(
  userId: string,
): Promise<{ handled: boolean; value: number }> {
  const client = await pgForTenantTable("storefront_pending_orders", userId);
  if (!client) return { handled: false, value: 1001 };
  const { data, error } = await client
    .from("storefront_pending_orders")
    .select("order_number")
    .eq("user_id", userId)
    .order("order_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const currentMax =
    typeof data?.order_number === "number" && Number.isFinite(data.order_number)
      ? Math.max(1000, data.order_number)
      : 1000;
  return { handled: true, value: currentMax + 1 };
}

export async function pgGetPendingItemsForUser(
  userId: string,
  includeSynced = false,
): Promise<{
  handled: boolean;
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
}> {
  const client = await pgForTenantTable("storefront_pending_orders", userId);
  if (!client) return { handled: false, orders: [], inquiries: [] };
  let oq = client
    .from("storefront_pending_orders")
    .select("acked,payload")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  let iq = client
    .from("storefront_pending_inquiries")
    .select("acked,payload")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (!includeSynced) {
    oq = oq.eq("acked", false);
    iq = iq.eq("acked", false);
  }
  const [ordRes, inqRes] = await Promise.all([oq, iq]);
  if (ordRes.error) throw new Error(ordRes.error.message);
  if (inqRes.error) throw new Error(inqRes.error.message);
  return {
    handled: true,
    orders: (ordRes.data ?? []).map((r) => ({
      ...(r.payload as PendingStorefrontOrder),
      syncedToSupabase: Boolean(r.acked),
    })),
    inquiries: (inqRes.data ?? []).map((r) => ({
      ...(r.payload as PendingStorefrontInquiry),
      syncedToSupabase: Boolean(r.acked),
    })),
  };
}

export async function pgAckPendingItemsForUser(
  userId: string,
  orderIds: string[],
  inquiryIds: string[],
): Promise<boolean> {
  const client = await pgForTenantTable("storefront_pending_orders", userId);
  if (!client) return false;
  if (orderIds.length > 0) {
    const { data: rows, error } = await client
      .from("storefront_pending_orders")
      .select("id,payload")
      .eq("user_id", userId)
      .in("id", orderIds);
    if (error) throw new Error(error.message);
    for (const row of rows ?? []) {
      const payload = { ...(row.payload as PendingStorefrontOrder), syncedToSupabase: true };
      const { error: uErr } = await client
        .from("storefront_pending_orders")
        .update({ acked: true, payload })
        .eq("user_id", userId)
        .eq("id", String(row.id));
      if (uErr) throw new Error(uErr.message);
    }
  }
  if (inquiryIds.length > 0) {
    const { data: rows, error } = await client
      .from("storefront_pending_inquiries")
      .select("id,payload")
      .eq("user_id", userId)
      .in("id", inquiryIds);
    if (error) throw new Error(error.message);
    for (const row of rows ?? []) {
      const payload = { ...(row.payload as PendingStorefrontInquiry), syncedToSupabase: true };
      const { error: uErr } = await client
        .from("storefront_pending_inquiries")
        .update({ acked: true, payload })
        .eq("user_id", userId)
        .eq("id", String(row.id));
      if (uErr) throw new Error(uErr.message);
    }
  }
  return true;
}

export async function pgMarkPendingOrderPaid(order: PendingStorefrontOrder): Promise<boolean> {
  const client = await pgForTenantTable("storefront_pending_orders", order.userId);
  if (!client) return false;
  const { error } = await client
    .from("storefront_pending_orders")
    .update({ status: order.status, acked: Boolean(order.syncedToSupabase), payload: order })
    .eq("user_id", order.userId)
    .eq("id", order.id);
  if (error) throw new Error(error.message);
  return true;
}

// ── Tenant Settings Workspace (versioned CAS) ────────────────────────────────

export async function pgGetSettingsWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantSettingsWorkspace | null; version: number | null }> {
  const client = await pgForTenantTable("tenant_settings", userId);
  if (!client) return { handled: false, value: null, version: null };
  const { data, error } = await client
    .from("tenant_settings")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load tenant settings: ${error.message}`);
  if (!data) return { handled: true, value: null, version: null };
  const row = data as Record<string, unknown>;
  return {
    handled: true,
    value: asRecord(row["payload"]) as unknown as TenantSettingsWorkspace,
    version: Number(row["version"] ?? 1),
  };
}

export async function pgUpdateSettingsWorkspace(
  userId: string,
  mergeDefault: (raw?: Partial<TenantSettingsWorkspace>) => TenantSettingsWorkspace,
  updater: (current: TenantSettingsWorkspace) => TenantSettingsWorkspace,
): Promise<{ handled: false } | { handled: true; value: TenantSettingsWorkspace }> {
  const client = await pgForTenantTable("tenant_settings", userId);
  if (!client) return { handled: false };
  const saved = await withOptimisticRetry(async () => {
    const cur = await pgGetSettingsWorkspace(userId);
    const current = mergeDefault(cur.value ?? undefined);
    const next: TenantSettingsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    const billing = asRecord((next as unknown as Record<string, unknown>)["billing"]);
    const credits =
      typeof billing["creditsBalance"] === "number"
        ? Math.max(0, Math.round(billing["creditsBalance"]))
        : typeof billing["aiCreditsRemaining"] === "number"
          ? Math.max(0, Math.round(billing["aiCreditsRemaining"]))
          : 250;
    const planId = typeof billing["plan"] === "string" ? billing["plan"] : "free";
    await casSaveRow({
      client,
      table: "tenant_settings",
      match: { user_id: userId },
      expectedVersion: cur.version,
      row: {
        user_id: userId,
        plan_id: planId,
        credits_balance: credits,
        business_profile: (next as unknown as Record<string, unknown>)["business"] ?? {},
        notifications: (next as unknown as Record<string, unknown>)["notifications"] ?? {},
        billing,
        payout: (next as unknown as Record<string, unknown>)["payout"] ?? {},
        payload: next,
        updated_at: next.updatedAt,
      },
      recordKey: `tenant_settings:${userId}`,
    });
    return next;
  });
  return { handled: true, value: saved };
}

// ── Normalized Orders, Payments & Customer Profiles ──────────────────────────

export async function pgGetOrdersWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantOrdersWorkspace }> {
  const client = await pgForTenantTable("tenant_order_records", userId);
  if (!client) {
    return { handled: false, value: { records: {}, updatedAt: new Date().toISOString() } };
  }
  const { data, error } = await client
    .from("tenant_order_records")
    .select("order_key,payload,updated_at")
    .eq("user_id", userId);
  if (error) throw new Error(`Failed to load orders workspace: ${error.message}`);
  const records: Record<string, OrderPipelineRecord> = {};
  let latest = "";
  for (const r of data ?? []) {
    records[String(r.order_key)] = r.payload as OrderPipelineRecord;
    const ts = String(r.updated_at ?? "");
    if (ts > latest) latest = ts;
  }
  return { handled: true, value: { records, updatedAt: latest || new Date().toISOString() } };
}

export async function pgSyncOrdersWorkspace(
  userId: string,
  next: TenantOrdersWorkspace,
  prevKeys: string[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_order_records", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows = Object.entries(next.records).map(([key, rec]) => {
    const r = rec as unknown as Record<string, unknown>;
    return {
      id: `${userId}:${key}`,
      user_id: userId,
      order_key: key,
      order_number: typeof r["orderNumber"] === "number" ? r["orderNumber"] : null,
      customer_name: typeof r["customerName"] === "string" ? r["customerName"] : "",
      customer_phone: typeof r["customerPhone"] === "string" ? r["customerPhone"] : "",
      channel: typeof r["channel"] === "string" ? r["channel"] : "Manual",
      status: typeof r["status"] === "string" ? r["status"] : "awaiting",
      payment_status: typeof r["paymentStatus"] === "string" ? r["paymentStatus"] : "pending",
      payment_reference:
        typeof r["paymentReference"] === "string" && r["paymentReference"]
          ? r["paymentReference"]
          : null,
      total: typeof r["total"] === "number" ? Math.round(r["total"]) : 0,
      payload: rec,
      updated_at: nowIso,
    };
  });
  const res = await batchUpsertRows({
    client,
    table: "tenant_order_records",
    rows,
    onConflict: "user_id,order_key",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const deleted = prevKeys.filter((k) => !(k in next.records));
  if (deleted.length > 0) {
    await client
      .from("tenant_order_records")
      .delete()
      .eq("user_id", userId)
      .in("order_key", deleted);
  }
  return true;
}

export async function pgGetPaymentsWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantPaymentsWorkspace }> {
  const client = await pgForTenantTable("tenant_payment_transactions", userId);
  if (!client) {
    return { handled: false, value: { transactions: {}, updatedAt: new Date().toISOString() } };
  }
  const { data, error } = await client
    .from("tenant_payment_transactions")
    .select("tx_key,payload,updated_at")
    .eq("user_id", userId);
  if (error) throw new Error(`Failed to load payments workspace: ${error.message}`);
  const transactions: Record<string, PaymentRecord> = {};
  let latest = "";
  for (const r of data ?? []) {
    transactions[String(r.tx_key)] = r.payload as PaymentRecord;
    const ts = String(r.updated_at ?? "");
    if (ts > latest) latest = ts;
  }
  return { handled: true, value: { transactions, updatedAt: latest || new Date().toISOString() } };
}

export async function pgSyncPaymentsWorkspace(
  userId: string,
  next: TenantPaymentsWorkspace,
  prevKeys: string[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_payment_transactions", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows = Object.entries(next.transactions).map(([key, tx]) => {
    const t = tx as unknown as Record<string, unknown>;
    return {
      id: `${userId}:${key}`,
      user_id: userId,
      tx_key: key,
      reference: typeof t["reference"] === "string" && t["reference"] ? t["reference"] : null,
      order_number: typeof t["orderNumber"] === "number" ? t["orderNumber"] : null,
      customer_name: typeof t["customerName"] === "string" ? t["customerName"] : "",
      customer_phone: typeof t["customerPhone"] === "string" ? t["customerPhone"] : "",
      provider: typeof t["provider"] === "string" ? t["provider"] : "paystack",
      status: typeof t["status"] === "string" ? t["status"] : "pending",
      settlement_status:
        typeof t["settlementStatus"] === "string" ? t["settlementStatus"] : "pending",
      amount_gross: typeof t["amount"] === "number" ? Math.round(t["amount"]) : 0,
      platform_fee: typeof t["platformFee"] === "number" ? Math.round(t["platformFee"]) : 0,
      merchant_net: typeof t["merchantNet"] === "number" ? Math.round(t["merchantNet"]) : 0,
      currency: typeof t["currency"] === "string" ? t["currency"] : "NGN",
      document_key:
        typeof t["documentKey"] === "string" && t["documentKey"] ? t["documentKey"] : null,
      payload: tx,
      updated_at: nowIso,
    };
  });
  const res = await batchUpsertRows({
    client,
    table: "tenant_payment_transactions",
    rows,
    onConflict: "user_id,tx_key",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const deleted = prevKeys.filter((k) => !(k in next.transactions));
  if (deleted.length > 0) {
    await client
      .from("tenant_payment_transactions")
      .delete()
      .eq("user_id", userId)
      .in("tx_key", deleted);
  }
  return true;
}

export async function pgGetCustomersWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantCustomersWorkspace }> {
  const client = await pgForTenantTable("tenant_customer_profiles", userId);
  if (!client) {
    return { handled: false, value: { profiles: {}, updatedAt: new Date().toISOString() } };
  }
  const { data, error } = await client
    .from("tenant_customer_profiles")
    .select("profile_key,payload,updated_at")
    .eq("user_id", userId);
  if (error) throw new Error(`Failed to load customers workspace: ${error.message}`);
  const profiles: TenantCustomersWorkspace["profiles"] = {};
  let latest = "";
  for (const r of data ?? []) {
    profiles[String(r.profile_key)] = r.payload as TenantCustomersWorkspace["profiles"][string];
    const ts = String(r.updated_at ?? "");
    if (ts > latest) latest = ts;
  }
  return { handled: true, value: { profiles, updatedAt: latest || new Date().toISOString() } };
}

export async function pgSyncCustomersWorkspace(
  userId: string,
  next: TenantCustomersWorkspace,
  prevKeys: string[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_customer_profiles", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows = Object.entries(next.profiles).map(([key, prof]) => {
    const p = prof as unknown as Record<string, unknown>;
    return {
      id: `${userId}:${key}`,
      user_id: userId,
      profile_key: key,
      display_name: typeof p["name"] === "string" ? p["name"] : "",
      phone: typeof p["phone"] === "string" ? p["phone"] : "",
      email: typeof p["email"] === "string" ? p["email"] : "",
      channel: typeof p["channel"] === "string" ? p["channel"] : "Manual",
      tags: Array.isArray(p["tags"]) ? p["tags"] : [],
      payload: prof,
      updated_at: nowIso,
    };
  });
  const res = await batchUpsertRows({
    client,
    table: "tenant_customer_profiles",
    rows,
    onConflict: "user_id,profile_key",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const deleted = prevKeys.filter((k) => !(k in next.profiles));
  if (deleted.length > 0) {
    await client
      .from("tenant_customer_profiles")
      .delete()
      .eq("user_id", userId)
      .in("profile_key", deleted);
  }
  return true;
}

// ── Normalized Catalog Workspace ─────────────────────────────────────────────

export async function pgGetCatalogWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantCatalogWorkspace }> {
  const client = await pgForTenantTable("tenant_catalog_products", userId);
  if (!client) {
    return {
      handled: false,
      value: { products: {}, importLogs: [], updatedAt: new Date().toISOString() },
    };
  }
  const [prodRes, metaClient] = await Promise.all([
    client
      .from("tenant_catalog_products")
      .select("product_id,payload,updated_at,version")
      .eq("user_id", userId),
    pgForTenantTable("tenant_catalog_meta", userId),
  ]);
  if (prodRes.error) throw new Error(`Failed to load catalog: ${prodRes.error.message}`);
  const products: TenantCatalogWorkspace["products"] = {};
  let latest = "";
  for (const r of prodRes.data ?? []) {
    products[String(r.product_id)] = {
      ...(r.payload as TenantCatalogWorkspace["products"][string]),
      inventoryVersion: Number(r.version),
    };
    const ts = String(r.updated_at ?? "");
    if (ts > latest) latest = ts;
  }
  let importLogs: TenantCatalogWorkspace["importLogs"] = [];
  if (metaClient) {
    const mRes = await metaClient
      .from("tenant_catalog_meta")
      .select("import_logs,updated_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (!mRes.error && mRes.data && Array.isArray(mRes.data.import_logs)) {
      importLogs = mRes.data.import_logs as TenantCatalogWorkspace["importLogs"];
      const ts = String(mRes.data.updated_at ?? "");
      if (ts > latest) latest = ts;
    }
  }
  return {
    handled: true,
    value: { products, importLogs, updatedAt: latest || new Date().toISOString() },
  };
}

export async function pgSyncCatalogWorkspace(
  userId: string,
  next: TenantCatalogWorkspace,
  prevKeys: string[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_catalog_products", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows = Object.entries(next.products).map(([key, prod]) => {
    const p = prod as unknown as Record<string, unknown>;
    return {
      id: `${userId}:${key}`,
      user_id: userId,
      product_id: key,
      sku: typeof p["sku"] === "string" && p["sku"] ? p["sku"] : null,
      name: typeof p["name"] === "string" ? p["name"] : "",
      category: typeof p["category"] === "string" ? p["category"] : "",
      price: typeof p["price"] === "number" ? Math.max(0, Math.round(p["price"])) : 0,
      stock_qty: typeof p["stockCount"] === "number" ? Math.round(p["stockCount"]) : null,
      visible: p["visible"] !== false,
      payload: prod,
      updated_at: nowIso,
    };
  });
  const res = await batchUpsertRows({
    client,
    table: "tenant_catalog_products",
    rows,
    onConflict: "user_id,product_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const deleted = prevKeys.filter((k) => !(k in next.products));
  if (deleted.length > 0) {
    await client
      .from("tenant_catalog_products")
      .delete()
      .eq("user_id", userId)
      .in("product_id", deleted);
  }
  const metaClient = await pgForTenantTable("tenant_catalog_meta", userId);
  if (metaClient) {
    await metaClient
      .from("tenant_catalog_meta")
      .upsert(
        { user_id: userId, import_logs: next.importLogs ?? [], updated_at: nowIso },
        { onConflict: "user_id" },
      );
  }
  return true;
}

// ── Normalized Follow-ups Workspace ──────────────────────────────────────────

export async function pgGetFollowUpsWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: Partial<TenantFollowUpsWorkspace> | null }> {
  const client = await pgForTenantTable("tenant_followup_policies", userId);
  if (!client) return { handled: false, value: null };
  const [polRes, rulesRes, draftsRes] = await Promise.all([
    client.from("tenant_followup_policies").select("*").eq("user_id", userId).maybeSingle(),
    client.from("tenant_followup_rules").select("payload").eq("user_id", userId),
    client.from("tenant_followup_drafts").select("payload").eq("user_id", userId),
  ]);
  if (polRes.error) throw new Error(polRes.error.message);
  if (!polRes.data && (!rulesRes.data || rulesRes.data.length === 0)) {
    return { handled: true, value: null };
  }
  return {
    handled: true,
    value: {
      rules: (rulesRes.data ?? []).map(
        (r) => r.payload as TenantFollowUpsWorkspace["rules"][number],
      ),
      drafts: (draftsRes.data ?? []).map(
        (r) => r.payload as TenantFollowUpsWorkspace["drafts"][number],
      ),
      policy: polRes.data?.policy as TenantFollowUpsWorkspace["policy"],
      samplesSeeded: Boolean(polRes.data?.samples_seeded),
      updatedAt: String(polRes.data?.updated_at ?? new Date().toISOString()),
    },
  };
}

export async function pgSyncFollowUpsWorkspace(
  userId: string,
  next: TenantFollowUpsWorkspace,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_followup_policies", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  await client.from("tenant_followup_policies").upsert(
    {
      user_id: userId,
      samples_seeded: Boolean(next.samplesSeeded),
      policy: next.policy,
      updated_at: nowIso,
    },
    { onConflict: "user_id" },
  );
  const ruleRows = next.rules.map((r) => {
    const rr = r as unknown as Record<string, unknown>;
    const rid = String(rr["id"] ?? "");
    return {
      id: `${userId}:${rid}`,
      user_id: userId,
      rule_id: rid,
      name: String(rr["name"] ?? ""),
      enabled: Boolean(rr["enabled"]),
      payload: r,
      updated_at: nowIso,
    };
  });
  await batchUpsertRows({
    client,
    table: "tenant_followup_rules",
    rows: ruleRows,
    onConflict: "user_id,rule_id",
  });
  const draftRows = next.drafts.map((d) => {
    const dr = d as unknown as Record<string, unknown>;
    const did = String(dr["id"] ?? "");
    return {
      id: `${userId}:${did}`,
      user_id: userId,
      draft_id: did,
      status: String(dr["status"] ?? "draft"),
      scheduled_for:
        typeof dr["scheduledFor"] === "string" && dr["scheduledFor"] ? dr["scheduledFor"] : null,
      payload: d,
      updated_at: nowIso,
    };
  });
  await batchUpsertRows({
    client,
    table: "tenant_followup_drafts",
    rows: draftRows,
    onConflict: "user_id,draft_id",
  });
  return true;
}

// ── Normalized Inbox Workspace ───────────────────────────────────────────────

export async function pgGetInboxWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantInboxWorkspacePublic }> {
  const client = await pgForTenantTable("tenant_inbox_threads", userId);
  if (!client) {
    return {
      handled: false,
      value: { threadMeta: {}, quickReplies: [], staff: [], pendingSuggestions: {} },
    };
  }
  const [threadsRes, qrRes, staffRes, sugRes] = await Promise.all([
    client.from("tenant_inbox_threads").select("conversation_id,payload").eq("user_id", userId),
    client.from("tenant_inbox_quick_replies").select("payload").eq("user_id", userId),
    client.from("tenant_inbox_staff").select("payload").eq("user_id", userId),
    client
      .from("tenant_inbox_suggested_replies")
      .select("conversation_id,payload")
      .eq("user_id", userId),
  ]);
  if (threadsRes.error) throw new Error(threadsRes.error.message);
  const threadMeta: Record<string, InboxThreadMeta> = {};
  for (const r of threadsRes.data ?? []) {
    threadMeta[String(r.conversation_id)] = r.payload as InboxThreadMeta;
  }
  const pendingSuggestions: Record<string, InboxSuggestedReply> = {};
  for (const r of sugRes.data ?? []) {
    pendingSuggestions[String(r.conversation_id)] = r.payload as InboxSuggestedReply;
  }
  return {
    handled: true,
    value: {
      threadMeta,
      quickReplies: (qrRes.data ?? []).map((r) => r.payload as InboxQuickReply),
      staff: (staffRes.data ?? []).map((r) => r.payload as InboxStaffMember),
      pendingSuggestions,
    },
  };
}

export async function pgUpdateThreadMeta(
  userId: string,
  conversationId: string,
  patch: Partial<InboxThreadMeta>,
): Promise<{ handled: false } | { handled: true; value: InboxThreadMeta }> {
  const client = await pgForTenantTable("tenant_inbox_threads", userId);
  if (!client) return { handled: false };
  const saved = await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("tenant_inbox_threads")
      .select("payload,version")
      .eq("user_id", userId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const cur = (data?.payload as InboxThreadMeta | undefined) ?? {
      conversationId,
      internalNote: "",
    };
    const nowIso = new Date().toISOString();
    const next: InboxThreadMeta = {
      ...cur,
      ...patch,
      conversationId,
      updatedAt: nowIso,
    };
    const baseRow: Record<string, unknown> = {
      id: `${userId}:${conversationId}`,
      user_id: userId,
      conversation_id: conversationId,
      assigned_staff_id: next.assignedToId ?? null,
      internal_note: next.internalNote || "",
      payload: next,
      updated_at: nowIso,
    };
    const extendedRow: Record<string, unknown> = {
      ...baseRow,
      customer_identity_id: next.customerIdentityId ?? null,
      provider: next.provider ?? null,
      asset_id: next.assetId ?? null,
      provider_scoped_id: next.externalCustomerId ?? null,
    };
    try {
      await casSaveRow({
        client,
        table: "tenant_inbox_threads",
        match: { user_id: userId, conversation_id: conversationId },
        expectedVersion: data ? Number(data.version ?? 1) : null,
        row: extendedRow,
        recordKey: `inbox_thread:${userId}:${conversationId}`,
      });
    } catch (err) {
      if (err instanceof Error && isMissingColumnSchemaError(err.message)) {
        await casSaveRow({
          client,
          table: "tenant_inbox_threads",
          match: { user_id: userId, conversation_id: conversationId },
          expectedVersion: data ? Number(data.version ?? 1) : null,
          row: baseRow,
          recordKey: `inbox_thread:${userId}:${conversationId}`,
        });
      } else {
        throw err;
      }
    }
    return next;
  });
  return { handled: true, value: saved };
}

export async function pgSaveQuickReplies(
  userId: string,
  quickReplies: InboxQuickReply[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_inbox_quick_replies", userId);
  if (!client) return false;
  const nowIso = new Date().toISOString();
  const rows = quickReplies.map((q) => {
    const qr = q as unknown as Record<string, unknown>;
    const rid = String(qr["id"] ?? "");
    return {
      id: `${userId}:${rid}`,
      user_id: userId,
      reply_id: rid,
      shortcut: String(qr["shortcut"] ?? ""),
      title: String(qr["title"] ?? ""),
      body: String(qr["body"] ?? qr["text"] ?? ""),
      payload: q,
      updated_at: nowIso,
    };
  });
  const keepIds = rows.map((r) => r.reply_id);
  const res = await batchUpsertRows({
    client,
    table: "tenant_inbox_quick_replies",
    rows,
    onConflict: "user_id,reply_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const existing = await client
    .from("tenant_inbox_quick_replies")
    .select("reply_id")
    .eq("user_id", userId);
  const toDelete = (existing.data ?? [])
    .map((r) => String(r.reply_id))
    .filter((id) => !keepIds.includes(id));
  if (toDelete.length > 0) {
    await client
      .from("tenant_inbox_quick_replies")
      .delete()
      .eq("user_id", userId)
      .in("reply_id", toDelete);
  }
  return true;
}

export async function pgSaveInboxStaff(
  userId: string,
  staff: InboxStaffMember[],
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_inbox_staff", userId);
  if (!client) return false;
  const nowIso = new Date().toISOString();
  const rows = staff.map((s) => {
    const sr = s as unknown as Record<string, unknown>;
    const sid = String(sr["id"] ?? "");
    return {
      id: `${userId}:${sid}`,
      user_id: userId,
      staff_id: sid,
      name: String(sr["name"] ?? ""),
      role: String(sr["role"] ?? "agent"),
      payload: s,
      updated_at: nowIso,
    };
  });
  const keepIds = rows.map((r) => r.staff_id);
  const res = await batchUpsertRows({
    client,
    table: "tenant_inbox_staff",
    rows,
    onConflict: "user_id,staff_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  const existing = await client.from("tenant_inbox_staff").select("staff_id").eq("user_id", userId);
  const toDelete = (existing.data ?? [])
    .map((r) => String(r.staff_id))
    .filter((id) => !keepIds.includes(id));
  if (toDelete.length > 0) {
    await client.from("tenant_inbox_staff").delete().eq("user_id", userId).in("staff_id", toDelete);
  }
  return true;
}

export async function pgSaveSuggestedReply(
  userId: string,
  conversationId: string,
  suggestion: InboxSuggestedReply | null,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_inbox_suggested_replies", userId);
  if (!client) return false;
  if (!suggestion) {
    await client
      .from("tenant_inbox_suggested_replies")
      .delete()
      .eq("user_id", userId)
      .eq("conversation_id", conversationId);
    return true;
  }
  const { error } = await client.from("tenant_inbox_suggested_replies").upsert(
    {
      id: `${userId}:${conversationId}`,
      user_id: userId,
      conversation_id: conversationId,
      payload: suggestion,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id,conversation_id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

// ── Normalized Social Leads, Content & Insights ──────────────────────────────

export async function pgGetSocialLeadsWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantSocialLeadsWorkspace }> {
  const client = await pgForTenantTable("tenant_social_leads", userId);
  if (!client) {
    return {
      handled: false,
      value: { leads: [], suppressedNoiseCount: 0, updatedAt: new Date().toISOString() },
    };
  }
  const [leadsRes, metaRes] = await Promise.all([
    client
      .from("tenant_social_leads")
      .select("payload,updated_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(500),
    client
      .from("tenant_social_leads_meta")
      .select("suppressed_noise_count,updated_at")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  if (leadsRes.error) throw new Error(leadsRes.error.message);
  return {
    handled: true,
    value: {
      leads: (leadsRes.data ?? []).map((r) => r.payload as SocialLeadRecord),
      suppressedNoiseCount: Number(metaRes.data?.suppressed_noise_count ?? 0),
      updatedAt: String(
        metaRes.data?.updated_at ?? leadsRes.data?.[0]?.updated_at ?? new Date().toISOString(),
      ),
    },
  };
}

export async function pgAppendSocialLead(
  userId: string,
  lead: SocialLeadRecord,
): Promise<{ handled: false } | { handled: true; saved: SocialLeadRecord; inserted: boolean }> {
  const client = await pgForTenantTable("tenant_social_leads", userId);
  if (!client) return { handled: false };
  const nowIso = new Date().toISOString();
  const lr = lead as unknown as Record<string, unknown>;
  const { error } = await client.from("tenant_social_leads").insert({
    id: `${userId}:${lead.id}`,
    user_id: userId,
    lead_id: lead.id,
    platform: lead.platform,
    comment_id: lead.commentId,
    post_id: String(lr["postId"] ?? ""),
    author_name: String(lr["authorName"] ?? lr["commenterName"] ?? ""),
    status: String(lr["status"] ?? "new"),
    payload: lead,
    created_at: String(lr["createdAt"] ?? nowIso),
    updated_at: nowIso,
  });
  if (error) {
    if (isPgUniqueViolation(error)) {
      const existing = await client
        .from("tenant_social_leads")
        .select("payload")
        .eq("user_id", userId)
        .eq("platform", lead.platform)
        .eq("comment_id", lead.commentId)
        .maybeSingle();
      return {
        handled: true,
        saved: (existing.data?.payload as SocialLeadRecord | undefined) ?? lead,
        inserted: false,
      };
    }
    throw new Error(`Failed to insert social lead: ${error.message}`);
  }
  return { handled: true, saved: lead, inserted: true };
}

export async function pgSyncSocialLeadsWorkspace(
  userId: string,
  next: TenantSocialLeadsWorkspace,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_social_leads", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows = next.leads.slice(0, 500).map((lead) => {
    const lr = lead as unknown as Record<string, unknown>;
    return {
      id: `${userId}:${lead.id}`,
      user_id: userId,
      lead_id: lead.id,
      platform: lead.platform,
      comment_id: lead.commentId,
      post_id: String(lr["postId"] ?? ""),
      author_name: String(lr["authorName"] ?? lr["commenterName"] ?? ""),
      status: String(lr["status"] ?? "new"),
      payload: lead,
      created_at: String(lr["createdAt"] ?? nowIso),
      updated_at: nowIso,
    };
  });
  const res = await batchUpsertRows({
    client,
    table: "tenant_social_leads",
    rows,
    onConflict: "user_id,platform,comment_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  await client.from("tenant_social_leads_meta").upsert(
    {
      user_id: userId,
      suppressed_noise_count: Math.max(0, Math.floor(next.suppressedNoiseCount)),
      updated_at: nowIso,
    },
    { onConflict: "user_id" },
  );
  return true;
}

export async function pgIncrementSuppressedNoise(userId: string, amount: number): Promise<boolean> {
  const client = await pgForTenantTable("tenant_social_leads_meta", userId);
  if (!client) return false;
  const delta = Math.max(0, Math.floor(amount));
  await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("tenant_social_leads_meta")
      .select("suppressed_noise_count,version")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const cur = Number(data?.suppressed_noise_count ?? 0);
    await casSaveRow({
      client,
      table: "tenant_social_leads_meta",
      match: { user_id: userId },
      expectedVersion: data ? Number(data.version ?? 1) : null,
      row: {
        user_id: userId,
        suppressed_noise_count: cur + delta,
        updated_at: new Date().toISOString(),
      },
      recordKey: `social_leads_meta:${userId}`,
    });
  });
  return true;
}

export async function pgGetSocialContentWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantSocialContentWorkspace }> {
  const client = await pgForTenantTable("tenant_social_content_posts", userId);
  if (!client) {
    return {
      handled: false,
      value: { posts: [], syncedPosts: [], updatedAt: new Date().toISOString() },
    };
  }
  const [postsRes, metaRes] = await Promise.all([
    client
      .from("tenant_social_content_posts")
      .select("kind,payload,updated_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(500),
    client
      .from("tenant_social_content_meta")
      .select("last_synced_at,updated_at")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  if (postsRes.error) throw new Error(postsRes.error.message);
  const posts: TenantSocialContentWorkspace["posts"] = [];
  const syncedPosts: TenantSocialContentWorkspace["syncedPosts"] = [];
  for (const r of postsRes.data ?? []) {
    if (r.kind === "synced") {
      syncedPosts.push(r.payload as TenantSocialContentWorkspace["syncedPosts"][number]);
    } else {
      posts.push(r.payload as TenantSocialContentWorkspace["posts"][number]);
    }
  }
  return {
    handled: true,
    value: {
      posts: posts.slice(0, 250),
      syncedPosts: syncedPosts.slice(0, 250),
      ...(metaRes.data?.last_synced_at
        ? { lastSyncedAt: String(metaRes.data.last_synced_at) }
        : {}),
      updatedAt: String(metaRes.data?.updated_at ?? new Date().toISOString()),
    },
  };
}

export async function pgSyncSocialContentWorkspace(
  userId: string,
  next: TenantSocialContentWorkspace,
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_social_content_posts", userId);
  if (!client) return false;
  const nowIso = next.updatedAt || new Date().toISOString();
  const rows: Record<string, unknown>[] = [];
  for (const p of next.posts.slice(0, 250)) {
    const pr = p as unknown as Record<string, unknown>;
    const pid = String(pr["id"] ?? "");
    rows.push({
      id: `${userId}:authored:${pid}`,
      user_id: userId,
      post_id: pid,
      kind: "authored",
      status: String(pr["status"] ?? "draft"),
      payload: p,
      created_at: String(pr["createdAt"] ?? nowIso),
      updated_at: nowIso,
    });
  }
  for (const p of next.syncedPosts.slice(0, 250)) {
    const pr = p as unknown as Record<string, unknown>;
    const pid = String(pr["id"] ?? "");
    rows.push({
      id: `${userId}:synced:${pid}`,
      user_id: userId,
      post_id: pid,
      kind: "synced",
      status: "published",
      payload: p,
      created_at: String(pr["createdAt"] ?? pr["timestamp"] ?? nowIso),
      updated_at: nowIso,
    });
  }
  const res = await batchUpsertRows({
    client,
    table: "tenant_social_content_posts",
    rows,
    onConflict: "user_id,kind,post_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  await client.from("tenant_social_content_meta").upsert(
    {
      user_id: userId,
      last_synced_at: next.lastSyncedAt ?? null,
      updated_at: nowIso,
    },
    { onConflict: "user_id" },
  );
  return true;
}

export async function pgGetInsightsWorkspace(
  userId: string,
): Promise<{ handled: boolean; value: TenantInsightsWorkspace }> {
  const client = await pgForTenantTable("tenant_insights_snapshots", userId);
  if (!client) return { handled: false, value: { updatedAt: new Date().toISOString() } };
  const { data, error } = await client
    .from("tenant_insights_snapshots")
    .select("last_ai_brief,updated_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return {
    handled: true,
    value: {
      ...(data?.last_ai_brief
        ? { lastAiBrief: data.last_ai_brief as TenantInsightsWorkspace["lastAiBrief"] }
        : {}),
      updatedAt: String(data?.updated_at ?? new Date().toISOString()),
    },
  };
}

export async function pgUpdateInsightsWorkspace(
  userId: string,
  updater: (current: TenantInsightsWorkspace) => TenantInsightsWorkspace,
): Promise<{ handled: false } | { handled: true; value: TenantInsightsWorkspace }> {
  const client = await pgForTenantTable("tenant_insights_snapshots", userId);
  if (!client) return { handled: false };
  const saved = await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("tenant_insights_snapshots")
      .select("last_ai_brief,updated_at,version")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const current: TenantInsightsWorkspace = {
      ...(data?.last_ai_brief
        ? { lastAiBrief: data.last_ai_brief as TenantInsightsWorkspace["lastAiBrief"] }
        : {}),
      updatedAt: String(data?.updated_at ?? new Date().toISOString()),
    };
    const next: TenantInsightsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    await casSaveRow({
      client,
      table: "tenant_insights_snapshots",
      match: { user_id: userId },
      expectedVersion: data ? Number(data.version ?? 1) : null,
      row: {
        user_id: userId,
        last_ai_brief: next.lastAiBrief ?? null,
        updated_at: next.updatedAt,
      },
      recordKey: `insights:${userId}`,
    });
    return next;
  });
  return { handled: true, value: saved };
}

// ── Storefront Analytics (atomic RPC + daily buckets) ────────────────────────

export async function pgRecordAnalyticsEvent(params: {
  userId: string;
  event: StorefrontAnalyticsEventType;
  productId?: string | undefined;
  revenue?: number | undefined;
}): Promise<boolean> {
  const client = await pgForTenantTable("storefront_analytics_totals", params.userId);
  if (!client) return false;
  const dayKey = new Date().toISOString().slice(0, 10);
  const rpcRes = await callPgRpc(client, "selliboo_tx_increment_analytics", {
    p_user_id: params.userId,
    p_event: params.event,
    p_day_key: dayKey,
    p_product_id: params.productId ?? null,
    p_revenue: Math.max(0, Math.round(params.revenue ?? 0)),
  });
  if (rpcRes.ok) return true;
  // Fallback to CAS update on totals + daily if RPC not yet installed
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("storefront_analytics_totals")
      .select("*")
      .eq("user_id", params.userId)
      .maybeSingle();
    const row = (data as Record<string, unknown> | null) ?? null;
    const pvc = { ...(asRecord(row?.["product_view_counts"]) as Record<string, number>) };
    if (params.event === "product_view" && params.productId) {
      pvc[params.productId] = (Number(pvc[params.productId]) || 0) + 1;
    }
    const nowIso = new Date().toISOString();
    const amount = params.event === "purchase" ? Math.max(0, Math.round(params.revenue ?? 0)) : 0;
    await casSaveRow({
      client,
      table: "storefront_analytics_totals",
      match: { user_id: params.userId },
      expectedVersion: row ? Number(row["version"] ?? 1) : null,
      row: {
        user_id: params.userId,
        store_views: Number(row?.["store_views"] ?? 0) + (params.event === "store_view" ? 1 : 0),
        product_views:
          Number(row?.["product_views"] ?? 0) + (params.event === "product_view" ? 1 : 0),
        add_to_bags: Number(row?.["add_to_bags"] ?? 0) + (params.event === "add_to_bag" ? 1 : 0),
        checkout_starts:
          Number(row?.["checkout_starts"] ?? 0) + (params.event === "checkout_start" ? 1 : 0),
        purchases: Number(row?.["purchases"] ?? 0) + (params.event === "purchase" ? 1 : 0),
        revenue: Number(row?.["revenue"] ?? 0) + amount,
        product_view_counts: pvc,
        updated_at: nowIso,
      },
      recordKey: `analytics_totals:${params.userId}`,
    });
  });
  return true;
}

export async function pgGetStorefrontAnalytics(
  userId: string,
): Promise<{ handled: boolean; value: TenantStorefrontAnalytics | null }> {
  const client = await pgForTenantTable("storefront_analytics_totals", userId);
  if (!client) return { handled: false, value: null };
  const [totRes, dailyRes] = await Promise.all([
    client.from("storefront_analytics_totals").select("*").eq("user_id", userId).maybeSingle(),
    client
      .from("storefront_analytics_daily")
      .select("*")
      .eq("user_id", userId)
      .order("day_key", { ascending: false })
      .limit(60),
  ]);
  if (totRes.error) throw new Error(totRes.error.message);
  const daily: Record<string, StorefrontAnalyticsDailyBucket> = {};
  for (const r of dailyRes.data ?? []) {
    const dk = String(r.day_key).slice(0, 10);
    daily[dk] = {
      date: dk,
      storeViews: Number(r.store_views ?? 0),
      productViews: Number(r.product_views ?? 0),
      addToBags: Number(r.add_to_bags ?? 0),
      checkoutStarts: Number(r.checkout_starts ?? 0),
      purchases: Number(r.purchases ?? 0),
      revenue: Number(r.revenue ?? 0),
    };
  }
  const t = totRes.data as Record<string, unknown> | null;
  return {
    handled: true,
    value: {
      storeViews: Number(t?.["store_views"] ?? 0),
      productViews: Number(t?.["product_views"] ?? 0),
      addToBags: Number(t?.["add_to_bags"] ?? 0),
      checkoutStarts: Number(t?.["checkout_starts"] ?? 0),
      purchases: Number(t?.["purchases"] ?? 0),
      revenue: Number(t?.["revenue"] ?? 0),
      productViewCounts: asRecord(t?.["product_view_counts"]) as Record<string, number>,
      daily,
      updatedAt: String(t?.["updated_at"] ?? new Date().toISOString()),
    },
  };
}

// ── Abandoned Bags ───────────────────────────────────────────────────────────

export async function pgUpsertAbandonedBag(
  bag: AbandonedBagRecord,
): Promise<{ handled: false } | { handled: true; value: AbandonedBagRecord }> {
  const client = await pgForTenantTable("storefront_abandoned_bags", bag.userId);
  if (!client) return { handled: false };
  const tail = phoneTailDigits(bag.customerPhone);
  const nowIso = new Date().toISOString();
  const saved = await withOptimisticRetry(async () => {
    let existing: Record<string, unknown> | null = null;
    const byId = await client
      .from("storefront_abandoned_bags")
      .select("*")
      .eq("id", bag.id)
      .maybeSingle();
    if (byId.data) {
      existing = byId.data as Record<string, unknown>;
    } else if (tail.length >= 10) {
      const byPhone = await client
        .from("storefront_abandoned_bags")
        .select("*")
        .eq("user_id", bag.userId)
        .eq("status", "open")
        .eq("phone_tail", tail)
        .limit(1)
        .maybeSingle();
      if (byPhone.data) existing = byPhone.data as Record<string, unknown>;
    }
    const prevBag = existing ? (existing["payload"] as AbandonedBagRecord) : null;
    const merged: AbandonedBagRecord = prevBag
      ? { ...prevBag, ...bag, id: prevBag.id, createdAt: prevBag.createdAt, updatedAt: nowIso }
      : { ...bag, updatedAt: nowIso };
    const bSlug = (merged as unknown as Record<string, unknown>)["slug"];
    await casSaveRow({
      client,
      table: "storefront_abandoned_bags",
      match: { id: merged.id },
      expectedVersion: existing ? Number(existing["version"] ?? 1) : null,
      row: {
        id: merged.id,
        user_id: merged.userId,
        storefront_slug: typeof bSlug === "string" && bSlug ? bSlug.trim().toLowerCase() : null,
        customer_phone: merged.customerPhone || "",
        phone_tail: tail,
        status: merged.status || "open",
        recovery_draft_id: merged.recoveryDraftId ?? null,
        total: Math.max(0, Math.round(Number(merged.subtotal ?? 0))),
        payload: merged,
        created_at: merged.createdAt || nowIso,
        updated_at: nowIso,
      },
      recordKey: `abandoned_bag:${merged.id}`,
    });
    return merged;
  });
  return { handled: true, value: saved };
}

export async function pgGetAbandonedBags(
  userId: string,
): Promise<{ handled: boolean; value: AbandonedBagRecord[] }> {
  const client = await pgForTenantTable("storefront_abandoned_bags", userId);
  if (!client) return { handled: false, value: [] };
  const { data, error } = await client
    .from("storefront_abandoned_bags")
    .select("payload")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(120);
  if (error) throw new Error(error.message);
  return { handled: true, value: (data ?? []).map((r) => r.payload as AbandonedBagRecord) };
}

export async function pgUpdateAbandonedBagStatus(
  userId: string,
  bagId: string,
  status: "open" | "recovered" | "dismissed",
  recoveryDraftId?: string,
): Promise<{ handled: false } | { handled: true; value: AbandonedBagRecord | null }> {
  const client = await pgForTenantTable("storefront_abandoned_bags", userId);
  if (!client) return { handled: false };
  const updated = await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from("storefront_abandoned_bags")
      .select("payload,version")
      .eq("user_id", userId)
      .eq("id", bagId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const nowIso = new Date().toISOString();
    const next: AbandonedBagRecord = {
      ...(data.payload as AbandonedBagRecord),
      status,
      ...(recoveryDraftId ? { recoveryDraftId } : {}),
      updatedAt: nowIso,
    };
    await casUpdateRow({
      client,
      table: "storefront_abandoned_bags",
      match: { user_id: userId, id: bagId },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        status,
        recovery_draft_id: recoveryDraftId ?? next.recoveryDraftId ?? null,
        payload: next,
        updated_at: nowIso,
      },
      recordKey: `abandoned_bag:${bagId}`,
    });
    return next;
  });
  return { handled: true, value: updated };
}

export async function pgMarkMatchingAbandonedBagRecovered(
  userId: string,
  phoneTail: string,
): Promise<boolean> {
  const client = await pgForTenantTable("storefront_abandoned_bags", userId);
  if (!client) return false;
  const nowIso = new Date().toISOString();
  const { data } = await client
    .from("storefront_abandoned_bags")
    .select("id,payload,version")
    .eq("user_id", userId)
    .eq("status", "open")
    .eq("phone_tail", phoneTail);
  for (const r of data ?? []) {
    const next: AbandonedBagRecord = {
      ...(r.payload as AbandonedBagRecord),
      status: "recovered",
      updatedAt: nowIso,
    };
    await client
      .from("storefront_abandoned_bags")
      .update({ status: "recovered", payload: next, updated_at: nowIso })
      .eq("id", r.id)
      .eq("user_id", userId);
  }
  return true;
}

// ── Media Asset Metadata Index (binary files remain in Supabase Storage) ─────

export async function pgSaveMediaAssetMeta(
  meta: (StoredInboxMediaMeta | StoredCatalogMediaMeta) & { scope: "inbox" | "catalog" },
): Promise<boolean> {
  const client = await pgForTenantTable("tenant_media_assets", meta.userId);
  if (!client) return false;
  const kind =
    "kind" in meta && (meta.kind === "image" || meta.kind === "video") ? meta.kind : "file";
  const { error } = await client.from("tenant_media_assets").upsert(
    {
      id: meta.id,
      user_id: meta.userId,
      scope: meta.scope,
      kind,
      mime_type: meta.mimeType,
      size_bytes: meta.sizeBytes,
      storage_bucket: "oja-storefronts",
      storage_key: meta.storageKey,
      created_at: meta.createdAt,
      updated_at: meta.createdAt,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(`Failed to save media asset metadata: ${error.message}`);
  return true;
}

export async function pgGetMediaAssetMeta(
  mediaId: string,
  scope: "inbox" | "catalog",
): Promise<{
  handled: boolean;
  value: (StoredInboxMediaMeta & { kind?: "image" | "video" | "file" }) | null;
}> {
  const client = await pgForTenantTable("tenant_media_assets");
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("tenant_media_assets")
    .select("*")
    .eq("id", mediaId)
    .eq("scope", scope)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  return {
    handled: true,
    value: {
      id: String(data.id),
      userId: String(data.user_id),
      mimeType: String(data.mime_type),
      sizeBytes: Number(data.size_bytes),
      storageKey: String(data.storage_key),
      createdAt: String(data.created_at),
      kind: (data.kind as "image" | "video" | "file") || "file",
    },
  };
}

// ── Atomic Full Tenant Data Deletion RPC ─────────────────────────────────────

export async function pgDeleteAllTenantDataTx(userId: string): Promise<boolean> {
  const client = await pgForTenantTable("tenant_storefronts", userId);
  if (!client) return false;
  const rpcRes = await callPgRpc(client, "selliboo_tx_delete_tenant_data", { p_user_id: userId });
  if (rpcRes.ok) return true;
  if (!rpcRes.missing) throw new Error(`Tenant deletion transaction failed: ${rpcRes.error}`);
  // Sequential table-by-table fallback when RPC is not installed yet
  const tables = [
    "storefront_coupons",
    "storefront_pending_orders",
    "storefront_pending_inquiries",
    "storefront_abandoned_bags",
    "storefront_analytics_daily",
    "storefront_analytics_totals",
    "tenant_media_assets",
    "tenant_channel_configs",
    "tenant_external_contacts",
    "tenant_settings",
    "tenant_order_records",
    "tenant_payment_transactions",
    "tenant_customer_profiles",
    "tenant_followup_rules",
    "tenant_followup_drafts",
    "tenant_followup_policies",
    "tenant_catalog_products",
    "tenant_catalog_meta",
    "tenant_inbox_threads",
    "tenant_inbox_quick_replies",
    "tenant_inbox_staff",
    "tenant_inbox_suggested_replies",
    "tenant_social_leads",
    "tenant_social_leads_meta",
    "tenant_social_content_posts",
    "tenant_social_content_meta",
    "tenant_insights_snapshots",
    "tenant_storefronts",
    "tenant_workspaces",
  ];
  await Promise.all(
    tables.map((t) =>
      client
        .from(t)
        .delete()
        .eq("user_id", userId)
        .then(
          () => undefined,
          () => undefined,
        ),
    ),
  );
  return true;
}
