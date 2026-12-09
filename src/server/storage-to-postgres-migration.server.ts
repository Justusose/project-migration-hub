import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { StorefrontSnapshot } from "../lib/storefront-types";
import {
  batchUpsertRows,
  getPgAdminClient,
  getResolvedSupabaseHost,
  isPgTableReady,
  isStrictPostgresRequired,
  isUuid,
  probeTableList,
  resetPgProbeCache,
} from "./postgres-db.server";
import {
  ALL_ENTERPRISE_POSTGRES_TABLE_NAMES,
  CORE_SHARED_POSTGRES_TABLE_NAMES,
  ENTERPRISE_POSTGRES_TABLE_NAMES,
  META_POSTGRES_TABLE_NAMES,
  STOREFRONT_POSTGRES_TABLE_NAMES,
  WEBHOOK_POSTGRES_TABLE_NAMES,
} from "./postgres-schema.server";
import {
  buildChannelConfigRows,
  buildStorefrontRow,
  deriveImmutableCustomerIdentityId,
} from "./storefront-pg-repo.server";
import { pgSyncMetaStateDiff, type MetaFullStateSnapshotForPg } from "./meta-pg-repo.server";
import type { TenantSocialChannels } from "./storefront-store.server";

const STORAGE_BUCKET = "oja-storefronts";

function resolveLocalDataDir(): string {
  const vitestWorker =
    process.env["VITEST"] === "true"
      ? `${process.pid}-${process.env["VITEST_WORKER_ID"] || process.env["VITEST_POOL_ID"] || "0"}`
      : "";
  if (vitestWorker) return path.resolve(os.tmpdir(), `oja-vitest-${vitestWorker}`);
  if (process.env["VERCEL"]) return path.resolve(os.tmpdir(), "oja-data");
  return path.resolve(process.cwd(), ".oja-data");
}

async function readLegacyJsonBlob<T>(objectName: string): Promise<Partial<T> | null> {
  const client = getPgAdminClient();
  if (client) {
    try {
      const { data, error } = await client.storage.from(STORAGE_BUCKET).download(objectName);
      if (!error && data) {
        const text = await data.text();
        return JSON.parse(text) as Partial<T>;
      }
    } catch {
      // Fall through to local file if Storage blob does not exist
    }
  }
  const dir = resolveLocalDataDir();
  const target = path.resolve(dir, objectName);
  if (!target.startsWith(dir + path.sep)) return null;
  try {
    const raw = await readFile(target, "utf8");
    return JSON.parse(raw) as Partial<T>;
  } catch {
    return null;
  }
}

export interface FullDatabaseReadinessReport {
  postgresConfigured: boolean;
  supabaseHost: string;
  strictMode: boolean;
  readyCount: number;
  totalCount: number;
  allReady: boolean;
  domains: {
    core: { ready: number; total: number };
    enterprise: { ready: number; total: number };
    storefront: { ready: number; total: number };
    meta: { ready: number; total: number };
    webhooks: { ready: number; total: number };
  };
  tables: Record<string, boolean>;
  tableErrors: Record<string, string>;
}

export async function getFullEnterpriseDatabaseReadiness(): Promise<FullDatabaseReadinessReport> {
  const probe = await probeTableList(ALL_ENTERPRISE_POSTGRES_TABLE_NAMES, true);
  const countDomain = (names: readonly string[]) => ({
    ready: names.filter((n) => probe.tables[n]).length,
    total: names.length,
  });
  const domains = {
    core: countDomain(CORE_SHARED_POSTGRES_TABLE_NAMES),
    enterprise: countDomain(ENTERPRISE_POSTGRES_TABLE_NAMES),
    storefront: countDomain(STOREFRONT_POSTGRES_TABLE_NAMES),
    meta: countDomain(META_POSTGRES_TABLE_NAMES),
    webhooks: countDomain(WEBHOOK_POSTGRES_TABLE_NAMES),
  };
  const readyCount = ALL_ENTERPRISE_POSTGRES_TABLE_NAMES.filter((n) => probe.tables[n]).length;
  const totalCount = ALL_ENTERPRISE_POSTGRES_TABLE_NAMES.length;
  return {
    postgresConfigured: probe.postgresConfigured,
    supabaseHost: probe.supabaseHost,
    strictMode: isStrictPostgresRequired(),
    readyCount,
    totalCount,
    allReady: readyCount === totalCount,
    domains,
    tables: probe.tables,
    tableErrors: probe.tableErrors,
  };
}

export interface StorageToPostgresMigrationResult {
  available: boolean;
  dryRun: boolean;
  syncedRows: number;
  skippedNonUuidRows: number;
  tableCounts: Record<string, number>;
  missingTables: string[];
  errors: string[];
  skippedReason?: string | undefined;
  sourcesFound: {
    storefrontsJson: boolean;
    metaPlatformJson: boolean;
    enterpriseControlJson: boolean;
  };
}

function emptyMetaSnapshot(): MetaFullStateSnapshotForPg {
  return {
    assets: {},
    discoverySessions: {},
    tokenVault: {},
    grants: {},
    subscriptions: {},
    webhookAlerts: {},
    linkedIdentities: {},
    contactIdentities: {},
    humanAgentReplies: {},
    scheduledPosts: {},
    pageMentions: {},
    leadForms: {},
    paidLeads: {},
    utilityTemplates: {},
    notificationRules: {},
    consents: {},
    insightSnapshots: {},
    adAccounts: {},
    adCampaigns: {},
    adSets: {},
    ads: {},
    adActions: {},
    partnershipGrants: {},
    conversionConfigs: {},
    conversionOutbox: {},
    deletionRequests: [],
    approvalRegistry: {},
    rateLimitSnapshot: {
      callCountPct: 0,
      totalCpuTimePct: 0,
      totalTimePct: 0,
      adAccountUtilPct: 0,
      updatedAt: new Date(0).toISOString(),
    },
  };
}

/**
 * Idempotent, non-destructive Storage-to-PostgreSQL migration backfill.
 * Reads legacy JSON blobs (`storefronts.json`, `meta-platform-control.json`,
 * `enterprise-control.json`) from Supabase Storage (or local fallback) and upserts
 * every operational record into its normalized PostgreSQL table in batches.
 * Never deletes the legacy Storage blobs so rollback remains possible until verified.
 */
export async function migrateLegacyStorageToPostgres(options?: {
  dryRun?: boolean | undefined;
  /** Receives every normalized row the backfill derives, for verification. */
  collect?: Array<{ table: string; rows: Record<string, unknown>[]; onConflict: string }>;
  overrides?: {
    storefronts?: Record<string, unknown> | null;
    meta?: Partial<MetaFullStateSnapshotForPg> | null;
    enterprise?: Record<string, unknown> | null;
  };
}): Promise<StorageToPostgresMigrationResult> {
  const dryRun = Boolean(options?.dryRun);
  const client = getPgAdminClient();
  const host = getResolvedSupabaseHost();

  const tableCounts: Record<string, number> = {};
  const missingTables: string[] = [];
  const errors: string[] = [];
  let syncedRows = 0;
  let skippedNonUuidRows = 0;

  const sfBlob =
    options?.overrides && "storefronts" in options.overrides
      ? options.overrides.storefronts
      : await readLegacyJsonBlob<Record<string, unknown>>("storefronts.json");
  const metaBlob =
    options?.overrides && "meta" in options.overrides
      ? options.overrides.meta
      : await readLegacyJsonBlob<MetaFullStateSnapshotForPg>("meta-platform-control.json");
  const entBlob =
    options?.overrides && "enterprise" in options.overrides
      ? options.overrides.enterprise
      : await readLegacyJsonBlob<Record<string, unknown>>("enterprise-control.json");

  const sourcesFound = {
    storefrontsJson: Boolean(sfBlob),
    metaPlatformJson: Boolean(metaBlob),
    enterpriseControlJson: Boolean(entBlob),
  };

  if (!client) {
    return {
      available: false,
      dryRun,
      syncedRows: 0,
      skippedNonUuidRows: 0,
      tableCounts,
      missingTables: [...ALL_ENTERPRISE_POSTGRES_TABLE_NAMES],
      errors: [],
      skippedReason: `SUPABASE_SERVICE_ROLE_KEY is not configured for ${host}.`,
      sourcesFound,
    };
  }

  resetPgProbeCache();

  const tryUpsert = async (
    table: string,
    rows: Record<string, unknown>[],
    onConflict: string,
  ): Promise<void> => {
    if (rows.length === 0) return;
    options?.collect?.push({ table, rows, onConflict });
    if (dryRun) {
      tableCounts[table] = (tableCounts[table] ?? 0) + rows.length;
      syncedRows += rows.length;
      return;
    }
    const ready = await isPgTableReady(table);
    if (!ready) {
      if (!missingTables.includes(table)) missingTables.push(table);
      return;
    }
    const res = await batchUpsertRows({ client, table, rows, onConflict });
    if (res.synced > 0) {
      tableCounts[table] = (tableCounts[table] ?? 0) + res.synced;
      syncedRows += res.synced;
    }
    errors.push(...res.errors);
  };

  // Verify at least one normalized domain table exists when executing live
  if (!dryRun) {
    const coreCheck = await Promise.all([
      isPgTableReady("tenant_storefronts", true),
      isPgTableReady("tenant_workspaces", true),
      isPgTableReady("platform_settings", true),
      isPgTableReady("meta_asset_registry", true),
    ]);
    if (!coreCheck.some(Boolean)) {
      return {
        available: false,
        dryRun,
        syncedRows: 0,
        skippedNonUuidRows: 0,
        tableCounts,
        missingTables: [
          "tenant_storefronts",
          "tenant_workspaces",
          "platform_settings",
          "meta_asset_registry",
        ],
        errors: [],
        skippedReason: `Normalized PostgreSQL tables have not been applied yet on ${host}. Copy and run the Enterprise PostgreSQL Schema SQL in Supabase SQL Editor first.`,
        sourcesFound,
      };
    }
  }

  const nowIso = new Date().toISOString();

  // ── 1. Migrate storefronts.json ────────────────────────────────────────────
  if (sfBlob && typeof sfBlob === "object") {
    const storefrontsMap = (sfBlob["storefronts"] ?? {}) as Record<string, StorefrontSnapshot>;
    // Legacy records may point at a slug the merchant later renamed. Re-point them at the
    // merchant's current storefront (or none) so the slug foreign key never rejects history.
    const knownSlugs = new Set<string>();
    const currentSlugByUser = new Map<string, string>();
    for (const sf of Object.values(storefrontsMap)) {
      if (!sf?.slug) continue;
      const clean = sf.slug.trim().toLowerCase();
      knownSlugs.add(clean);
      if (sf.userId) currentSlugByUser.set(sf.userId, clean);
    }
    const resolveLegacySlug = (raw: unknown, uid: string): string | null => {
      const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (clean && knownSlugs.has(clean)) return clean;
      return currentSlugByUser.get(uid) ?? null;
    };
    const sfRows: Record<string, unknown>[] = [];
    const couponRows: Record<string, unknown>[] = [];
    for (const sf of Object.values(storefrontsMap)) {
      if (!sf || !isUuid(sf.userId)) {
        skippedNonUuidRows += 1;
        continue;
      }
      sfRows.push(buildStorefrontRow(sf));
      for (const c of sf.coupons ?? []) {
        const cr = c as unknown as Record<string, unknown>;
        couponRows.push({
          id: c.id,
          storefront_slug: sf.slug.trim().toLowerCase(),
          user_id: sf.userId,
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
          updated_at: sf.updatedAt || nowIso,
        });
      }
    }
    await tryUpsert("tenant_storefronts", sfRows, "slug");
    await tryUpsert("storefront_coupons", couponRows, "id");

    // Channels & external contacts
    const channelsMap = (sfBlob["channels"] ?? {}) as Record<string, TenantSocialChannels>;
    const chRows: Record<string, unknown>[] = [];
    const extRows: Record<string, unknown>[] = [];
    for (const [uid, ch] of Object.entries(channelsMap)) {
      if (!isUuid(uid)) {
        skippedNonUuidRows += 1;
        continue;
      }
      chRows.push(...buildChannelConfigRows({ ...ch, userId: uid }));
      const seenExtKeys = new Set<string>();
      for (const ident of Object.values(ch.customerIdentities ?? {})) {
        if (!ident?.providerScopedId?.trim()) continue;
        seenExtKeys.add(ident.identityKey);
        extRows.push({
          id: ident.id,
          user_id: uid,
          provider: ident.provider,
          asset_id: ident.assetId || "default",
          provider_scoped_id: ident.providerScopedId,
          contact_key: ident.identityKey,
          external_id: ident.providerScopedId,
          display_name: ident.displayName || "",
          handle: ident.handle ?? null,
          phone: ident.phone ?? null,
          conversation_id: ident.conversationId ?? null,
          first_seen_at: ident.firstSeenAt || nowIso,
          last_seen_at: ident.lastSeenAt || nowIso,
          updated_at: ident.updatedAt || nowIso,
        });
      }
      for (const [k, v] of Object.entries(ch.externalContacts ?? {})) {
        const cleanExt = String(v ?? "").trim();
        if (!cleanExt) continue;
        const colonIdx = k.indexOf(":");
        const rawProv = colonIdx > 0 ? k.slice(0, colonIdx).toLowerCase() : "whatsapp";
        const provider = rawProv.includes("insta")
          ? "instagram"
          : rawProv.includes("face") || rawProv.includes("messenger")
            ? "facebook"
            : rawProv.includes("tiktok")
              ? "tiktok"
              : "whatsapp";
        const displayName =
          !k.startsWith("v2:") && colonIdx > 0 ? k.slice(colonIdx + 1).trim() : "";
        const identityKey = `v2:${provider}:default:${encodeURIComponent(cleanExt)}`;
        if (seenExtKeys.has(identityKey)) continue;
        seenExtKeys.add(identityKey);
        extRows.push({
          id: deriveImmutableCustomerIdentityId(uid, provider, "default", cleanExt),
          user_id: uid,
          provider,
          asset_id: "default",
          provider_scoped_id: cleanExt,
          contact_key: identityKey,
          external_id: cleanExt,
          display_name: displayName,
          updated_at: nowIso,
        });
      }
    }
    await tryUpsert("tenant_channel_configs", chRows, "user_id,platform");
    await tryUpsert("tenant_external_contacts", extRows, "user_id,contact_key");

    // Pending orders & inquiries
    const pendingOrders = Array.isArray(sfBlob["orders"])
      ? (sfBlob["orders"] as Record<string, unknown>[])
      : [];
    const poRows: Record<string, unknown>[] = [];
    for (const o of pendingOrders) {
      const uid = String(o["userId"] ?? "");
      if (!isUuid(uid)) {
        skippedNonUuidRows += 1;
        continue;
      }
      poRows.push({
        id: String(o["id"]),
        user_id: uid,
        storefront_slug: resolveLegacySlug(o["slug"], uid),
        order_number: Number(o["orderNumber"] ?? 0),
        payment_reference:
          typeof o["paymentReference"] === "string" && o["paymentReference"].trim()
            ? o["paymentReference"].trim()
            : null,
        customer_name: String(o["customerName"] ?? ""),
        customer_phone: String(o["customerPhone"] ?? ""),
        customer_email: String(o["customerEmail"] ?? ""),
        total: Math.max(0, Math.round(Number(o["total"] ?? 0))),
        payment_method: String(o["paymentMethod"] ?? "transfer"),
        payment_status: String(o["paymentStatus"] ?? "pending"),
        status: String(o["status"] ?? "awaiting"),
        acked: Boolean(o["acked"] ?? o["syncedToSupabase"]),
        payload: o,
        created_at: String(o["createdAt"] ?? nowIso),
        updated_at: nowIso,
      });
    }
    await tryUpsert("storefront_pending_orders", poRows, "id");

    const pendingInquiries = Array.isArray(sfBlob["inquiries"])
      ? (sfBlob["inquiries"] as Record<string, unknown>[])
      : [];
    const piRows: Record<string, unknown>[] = [];
    for (const iq of pendingInquiries) {
      const uid = String(iq["userId"] ?? "");
      if (!isUuid(uid)) {
        skippedNonUuidRows += 1;
        continue;
      }
      piRows.push({
        id: String(iq["id"]),
        user_id: uid,
        storefront_slug: resolveLegacySlug(iq["slug"], uid),
        channel: String(iq["channel"] ?? "Storefront"),
        customer_name: String(iq["customerName"] ?? ""),
        customer_phone: String(iq["customerPhone"] ?? ""),
        message: String(iq["message"] ?? ""),
        acked: Boolean(iq["acked"] ?? iq["syncedToSupabase"]),
        payload: iq,
        created_at: String(iq["createdAt"] ?? nowIso),
        updated_at: nowIso,
      });
    }
    await tryUpsert("storefront_pending_inquiries", piRows, "id");

    // Settings
    const settingsMap = (sfBlob["settingsWorkspaces"] ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    const setRows: Record<string, unknown>[] = [];
    for (const [uid, val] of Object.entries(settingsMap)) {
      if (!isUuid(uid)) {
        skippedNonUuidRows += 1;
        continue;
      }
      const billing = (val["billing"] ?? {}) as Record<string, unknown>;
      setRows.push({
        user_id: uid,
        plan_id: typeof billing["plan"] === "string" ? billing["plan"] : "free",
        credits_balance:
          typeof billing["creditsBalance"] === "number"
            ? Math.max(0, Math.round(billing["creditsBalance"]))
            : 250,
        business_profile: val["business"] ?? {},
        notifications: val["notifications"] ?? {},
        billing,
        payout: val["payout"] ?? {},
        payload: val,
        updated_at: String(val["updatedAt"] ?? nowIso),
      });
    }
    await tryUpsert("tenant_settings", setRows, "user_id");

    // Orders pipeline records
    const ordersWs = (sfBlob["ordersWorkspaces"] ?? {}) as Record<
      string,
      { records?: Record<string, Record<string, unknown>> }
    >;
    const ordRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(ordersWs)) {
      if (!isUuid(uid)) continue;
      for (const [key, r] of Object.entries(ws?.records ?? {})) {
        ordRows.push({
          id: `${uid}:${key}`,
          user_id: uid,
          order_key: key,
          order_number: typeof r["orderNumber"] === "number" ? r["orderNumber"] : null,
          customer_name: String(r["customerName"] ?? ""),
          customer_phone: String(r["customerPhone"] ?? ""),
          channel: String(r["channel"] ?? "Manual"),
          status: String(r["status"] ?? "awaiting"),
          payment_status: String(r["paymentStatus"] ?? "pending"),
          payment_reference:
            typeof r["paymentReference"] === "string" && r["paymentReference"]
              ? r["paymentReference"]
              : null,
          total: typeof r["total"] === "number" ? Math.round(r["total"]) : 0,
          payload: r,
          updated_at: nowIso,
        });
      }
    }
    await tryUpsert("tenant_order_records", ordRows, "user_id,order_key");

    // Payment transactions
    const payWs = (sfBlob["paymentWorkspaces"] ?? {}) as Record<
      string,
      { transactions?: Record<string, Record<string, unknown>> }
    >;
    const payRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(payWs)) {
      if (!isUuid(uid)) continue;
      for (const [key, t] of Object.entries(ws?.transactions ?? {})) {
        payRows.push({
          id: `${uid}:${key}`,
          user_id: uid,
          tx_key: key,
          reference: typeof t["reference"] === "string" && t["reference"] ? t["reference"] : null,
          order_number: typeof t["orderNumber"] === "number" ? t["orderNumber"] : null,
          customer_name: String(t["customerName"] ?? ""),
          customer_phone: String(t["customerPhone"] ?? ""),
          provider: String(t["provider"] ?? "paystack"),
          status: String(t["status"] ?? "pending"),
          settlement_status: String(t["settlementStatus"] ?? "pending"),
          amount_gross: typeof t["amount"] === "number" ? Math.round(t["amount"]) : 0,
          platform_fee: typeof t["platformFee"] === "number" ? Math.round(t["platformFee"]) : 0,
          merchant_net: typeof t["merchantNet"] === "number" ? Math.round(t["merchantNet"]) : 0,
          currency: String(t["currency"] ?? "NGN"),
          document_key:
            typeof t["documentKey"] === "string" && t["documentKey"] ? t["documentKey"] : null,
          payload: t,
          updated_at: nowIso,
        });
      }
    }
    await tryUpsert("tenant_payment_transactions", payRows, "user_id,tx_key");

    // Customer profiles
    const custWs = (sfBlob["customerWorkspaces"] ?? {}) as Record<
      string,
      { profiles?: Record<string, Record<string, unknown>> }
    >;
    const custRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(custWs)) {
      if (!isUuid(uid)) continue;
      for (const [key, p] of Object.entries(ws?.profiles ?? {})) {
        custRows.push({
          id: `${uid}:${key}`,
          user_id: uid,
          profile_key: key,
          display_name: String(p["name"] ?? ""),
          phone: String(p["phone"] ?? ""),
          email: String(p["email"] ?? ""),
          channel: String(p["channel"] ?? "Manual"),
          tags: Array.isArray(p["tags"]) ? p["tags"] : [],
          payload: p,
          updated_at: nowIso,
        });
      }
    }
    await tryUpsert("tenant_customer_profiles", custRows, "user_id,profile_key");

    // Catalog products & import logs
    const catWs = (sfBlob["catalogWorkspaces"] ?? {}) as Record<
      string,
      { products?: Record<string, Record<string, unknown>>; importLogs?: unknown[] }
    >;
    const catRows: Record<string, unknown>[] = [];
    const catMetaRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(catWs)) {
      if (!isUuid(uid)) continue;
      for (const [key, p] of Object.entries(ws?.products ?? {})) {
        catRows.push({
          id: `${uid}:${key}`,
          user_id: uid,
          product_id: key,
          sku: typeof p["sku"] === "string" && p["sku"] ? p["sku"] : null,
          name: String(p["name"] ?? ""),
          category: String(p["category"] ?? ""),
          price: typeof p["price"] === "number" ? Math.max(0, Math.round(p["price"])) : 0,
          stock_qty: typeof p["stock"] === "number" ? Math.round(p["stock"]) : null,
          visible: p["visible"] !== false,
          payload: p,
          updated_at: nowIso,
        });
      }
      catMetaRows.push({ user_id: uid, import_logs: ws?.importLogs ?? [], updated_at: nowIso });
    }
    // Never overwrite catalog rows already in PostgreSQL: they carry live stock and a
    // version guard, so the legacy snapshot only fills in products that are missing.
    let newCatRows = catRows;
    if (catRows.length > 0 && (await isPgTableReady("tenant_catalog_products"))) {
      const { data: existing } = await client
        .from("tenant_catalog_products")
        .select("id")
        .in(
          "id",
          catRows.map((r) => String(r["id"])),
        );
      const have = new Set((existing ?? []).map((r) => String((r as { id: unknown }).id)));
      newCatRows = catRows.filter((r) => !have.has(String(r["id"])));
    }
    await tryUpsert("tenant_catalog_products", newCatRows, "user_id,product_id");
    await tryUpsert("tenant_catalog_meta", catMetaRows, "user_id");

    // Social leads
    const leadsWs = (sfBlob["socialLeadsWorkspaces"] ?? {}) as Record<
      string,
      { leads?: Record<string, unknown>[]; suppressedNoiseCount?: number }
    >;
    const leadRows: Record<string, unknown>[] = [];
    const leadMetaRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(leadsWs)) {
      if (!isUuid(uid)) continue;
      for (const l of ws?.leads ?? []) {
        const lid = String(l["id"] ?? "");
        leadRows.push({
          id: `${uid}:${lid}`,
          user_id: uid,
          lead_id: lid,
          platform: String(l["platform"] ?? "instagram"),
          comment_id: String(l["commentId"] ?? lid),
          post_id: String(l["postId"] ?? ""),
          author_name: String(l["authorName"] ?? l["commenterName"] ?? ""),
          status: String(l["status"] ?? "new"),
          payload: l,
          created_at: String(l["createdAt"] ?? nowIso),
          updated_at: nowIso,
        });
      }
      leadMetaRows.push({
        user_id: uid,
        suppressed_noise_count: Math.max(0, Math.floor(Number(ws?.suppressedNoiseCount ?? 0))),
        updated_at: nowIso,
      });
    }
    await tryUpsert("tenant_social_leads", leadRows, "user_id,platform,comment_id");
    await tryUpsert("tenant_social_leads_meta", leadMetaRows, "user_id");

    // Media asset metadata index
    const mediaRows: Record<string, unknown>[] = [];
    for (const m of Object.values(
      (sfBlob["mediaIndex"] ?? {}) as Record<string, Record<string, unknown>>,
    )) {
      const uid = String(m["userId"] ?? "");
      if (!isUuid(uid)) continue;
      mediaRows.push({
        id: String(m["id"]),
        user_id: uid,
        scope: "inbox",
        kind: "file",
        mime_type: String(m["mimeType"] ?? "application/octet-stream"),
        size_bytes: Math.max(0, Number(m["sizeBytes"] ?? 0)),
        storage_bucket: STORAGE_BUCKET,
        storage_key: String(m["storageKey"]),
        created_at: String(m["createdAt"] ?? nowIso),
        updated_at: nowIso,
      });
    }
    for (const m of Object.values(
      (sfBlob["catalogMediaIndex"] ?? {}) as Record<string, Record<string, unknown>>,
    )) {
      const uid = String(m["userId"] ?? "");
      if (!isUuid(uid)) continue;
      mediaRows.push({
        id: String(m["id"]),
        user_id: uid,
        scope: "catalog",
        kind: m["kind"] === "video" ? "video" : "image",
        mime_type: String(m["mimeType"] ?? "image/jpeg"),
        size_bytes: Math.max(0, Number(m["sizeBytes"] ?? 0)),
        storage_bucket: STORAGE_BUCKET,
        storage_key: String(m["storageKey"]),
        created_at: String(m["createdAt"] ?? nowIso),
        updated_at: nowIso,
      });
    }
    await tryUpsert("tenant_media_assets", mediaRows, "id");

    // Analytics totals & daily
    const analyticsWs = (sfBlob["analyticsWorkspaces"] ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    const aTotRows: Record<string, unknown>[] = [];
    const aDayRows: Record<string, unknown>[] = [];
    for (const [uid, ws] of Object.entries(analyticsWs)) {
      if (!isUuid(uid)) continue;
      aTotRows.push({
        user_id: uid,
        store_views: Number(ws["storeViews"] ?? 0),
        product_views: Number(ws["productViews"] ?? 0),
        add_to_bags: Number(ws["addToBags"] ?? 0),
        checkout_starts: Number(ws["checkoutStarts"] ?? 0),
        purchases: Number(ws["purchases"] ?? 0),
        revenue: Number(ws["revenue"] ?? 0),
        product_view_counts: ws["productViewCounts"] ?? {},
        updated_at: String(ws["updatedAt"] ?? nowIso),
      });
      const daily = (ws["daily"] ?? {}) as Record<string, Record<string, unknown>>;
      for (const [dk, b] of Object.entries(daily)) {
        aDayRows.push({
          id: `${uid}:${dk}`,
          user_id: uid,
          day_key: dk,
          store_views: Number(b["storeViews"] ?? 0),
          product_views: Number(b["productViews"] ?? 0),
          add_to_bags: Number(b["addToBags"] ?? 0),
          checkout_starts: Number(b["checkoutStarts"] ?? 0),
          purchases: Number(b["purchases"] ?? 0),
          revenue: Number(b["revenue"] ?? 0),
          updated_at: nowIso,
        });
      }
    }
    await tryUpsert("storefront_analytics_totals", aTotRows, "user_id");
    await tryUpsert("storefront_analytics_daily", aDayRows, "user_id,day_key");

    // Abandoned bags
    const bagsMap = (sfBlob["abandonedBags"] ?? {}) as Record<string, Record<string, unknown>[]>;
    const bagRows: Record<string, unknown>[] = [];
    for (const [uid, list] of Object.entries(bagsMap)) {
      if (!isUuid(uid) || !Array.isArray(list)) continue;
      for (const b of list) {
        const phone = String(b["customerPhone"] ?? "");
        const digits = phone.replace(/\D/g, "");
        bagRows.push({
          id: String(b["id"]),
          user_id: uid,
          storefront_slug:
            typeof b["slug"] === "string" && b["slug"] ? b["slug"].trim().toLowerCase() : null,
          customer_phone: phone,
          phone_tail: digits.length >= 10 ? digits.slice(-10) : digits,
          status: String(b["status"] ?? "open"),
          recovery_draft_id: b["recoveryDraftId"] ? String(b["recoveryDraftId"]) : null,
          total: Math.max(0, Math.round(Number(b["subtotal"] ?? 0))),
          payload: b,
          created_at: String(b["createdAt"] ?? nowIso),
          updated_at: String(b["updatedAt"] ?? nowIso),
        });
      }
    }
    await tryUpsert("storefront_abandoned_bags", bagRows, "id");
  }

  // ── 2. Migrate meta-platform-control.json ──────────────────────────────────
  if (metaBlob && typeof metaBlob === "object") {
    const empty = emptyMetaSnapshot();
    const target: MetaFullStateSnapshotForPg = { ...empty, ...metaBlob };
    if (dryRun) {
      const countMap = (m: Record<string, unknown[]>) =>
        Object.entries(m)
          .filter(([uid]) => isUuid(uid))
          .reduce((acc, [, arr]) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
      const estimates: Record<string, number> = {
        meta_asset_registry: countMap(target.assets),
        meta_token_vault: countMap(target.tokenVault),
        meta_discovery_sessions: countMap(target.discoverySessions),
        meta_grants: countMap(target.grants),
        meta_subscription_state: countMap(target.subscriptions),
        meta_ad_accounts: countMap(target.adAccounts),
        meta_ad_campaigns: countMap(target.adCampaigns),
        meta_ad_sets: countMap(target.adSets),
        meta_ads: countMap(target.ads),
        meta_ad_actions: countMap(target.adActions),
        meta_paid_leads: countMap(target.paidLeads),
        meta_lead_forms: countMap(target.leadForms),
        meta_deletion_requests: target.deletionRequests.length,
      };
      for (const [k, v] of Object.entries(estimates)) {
        if (v > 0) {
          tableCounts[k] = (tableCounts[k] ?? 0) + v;
          syncedRows += v;
        }
      }
    } else if (await isPgTableReady("meta_asset_registry")) {
      const metaRes = await pgSyncMetaStateDiff(empty, target);
      syncedRows += metaRes.syncedRows;
      for (const [k, v] of Object.entries(metaRes.tableCounts)) {
        tableCounts[k] = (tableCounts[k] ?? 0) + v;
      }
      errors.push(...metaRes.errors);
    } else {
      missingTables.push("meta_asset_registry");
    }
  }

  // ── 3. Migrate enterprise-control.json ─────────────────────────────────────
  if (entBlob && typeof entBlob === "object") {
    const plansCfg = entBlob["plansConfig"] as Record<string, unknown> | undefined;
    if (plansCfg && Array.isArray(plansCfg["plans"])) {
      const topups = Array.isArray(plansCfg["topupPacks"]) ? plansCfg["topupPacks"] : [];
      const promos = Array.isArray(plansCfg["promos"]) ? plansCfg["promos"] : [];
      await tryUpsert(
        "platform_plans",
        (plansCfg["plans"] as Record<string, unknown>[]).map((p) => ({
          id: String(p["id"]),
          name: String(p["name"]),
          price: Number(p["price"] ?? 0),
          ad_days: Number(p["adDays"] ?? 0),
          monthly_credits: Number(p["monthlyCredits"] ?? 250),
          tagline: String(p["tagline"] ?? ""),
          audience: String(p["audience"] ?? ""),
          seats: String(p["seats"] ?? ""),
          channels_summary: String(p["channelsSummary"] ?? ""),
          features: p["features"] ?? [],
          topup_packs: topups,
          promos,
          highlight: Boolean(p["highlight"]),
          updated_at: String(plansCfg["updatedAt"] ?? nowIso),
        })),
        "id",
      );
      await tryUpsert(
        "platform_topup_packs",
        (topups as Record<string, unknown>[]).map((tp) => ({
          id: String(tp["id"]),
          label: String(tp["label"] ?? ""),
          price_ngn: Number(tp["priceNgn"] ?? 0),
          credits: Math.max(1, Number(tp["credits"] ?? 1)),
          updated_at: nowIso,
        })),
        "id",
      );
      await tryUpsert(
        "platform_subscription_promos",
        (promos as Record<string, unknown>[]).map((pr) => ({
          id: String(pr["id"]),
          code: String(pr["code"]).trim().toUpperCase(),
          discount_percent: Number(pr["discountPercent"] ?? 10),
          max_uses: typeof pr["maxUses"] === "number" ? pr["maxUses"] : null,
          used_count: Number(pr["usedCount"] ?? 0),
          active: pr["active"] !== false,
          expires_at: pr["expiresAt"] ? String(pr["expiresAt"]) : null,
          created_at: String(pr["createdAt"] ?? nowIso),
          updated_at: nowIso,
        })),
        "id",
      );
    }

    const gs = entBlob["globalSettings"] as Record<string, unknown> | undefined;
    if (gs) {
      await tryUpsert(
        "platform_settings",
        [
          {
            id: "global",
            maintenance_mode: Boolean(gs["maintenanceMode"]),
            maintenance_message: String(gs["maintenanceMessage"] ?? ""),
            disable_new_signups: Boolean(gs["disableNewSignups"]),
            pause_ai_auto_replies: Boolean(gs["pauseAiAutoReplies"]),
            pause_social_publishing: Boolean(gs["pauseSocialPublishing"]),
            pause_paystack_checkouts: Boolean(gs["pausePaystackCheckouts"]),
            whatsapp_webhooks_enabled: gs["whatsappWebhooksEnabled"] !== false,
            meta_webhooks_enabled: gs["metaWebhooksEnabled"] !== false,
            tiktok_webhooks_enabled: gs["tiktokWebhooksEnabled"] !== false,
            default_platform_fee_percent: Number(gs["defaultPlatformFeePercent"] ?? 2),
            min_platform_fee_ngn: Number(gs["minPlatformFeeNgn"] ?? 50),
            max_platform_fee_ngn: Number(gs["maxPlatformFeeNgn"] ?? 5000),
            custom_fee_overrides: gs["customFeeOverrides"] ?? {},
            updated_at: String(gs["updatedAt"] ?? nowIso),
            updated_by: String(gs["updatedBy"] ?? ""),
          },
        ],
        "id",
      );
    }

    const ledger = Array.isArray(entBlob["creditLedger"])
      ? (entBlob["creditLedger"] as Record<string, unknown>[])
      : [];
    await tryUpsert(
      "credit_ledger",
      ledger.map((c) => ({
        id: String(c["id"]),
        user_id: String(c["userId"]),
        delta: Number(c["delta"] ?? 0),
        balance_after: Number(c["balanceAfter"] ?? 0),
        kind: String(c["kind"] ?? "admin_grant"),
        reason: String(c["reason"] ?? ""),
        actor_id: String(c["actorId"] ?? ""),
        actor_email: String(c["actorEmail"] ?? ""),
        created_at: String(c["createdAt"] ?? nowIso),
      })),
      "id",
    );

    const appeals = Array.isArray(entBlob["appeals"])
      ? (entBlob["appeals"] as Record<string, unknown>[])
      : [];
    await tryUpsert(
      "merchant_appeals",
      appeals.map((a) => ({
        id: String(a["id"]),
        user_id: String(a["userId"]),
        merchant_name: String(a["merchantName"] ?? ""),
        merchant_email: String(a["merchantEmail"] ?? ""),
        suspension_reason: String(a["suspensionReason"] ?? ""),
        appeal_message: String(a["appealMessage"] ?? ""),
        status: String(a["status"] ?? "open"),
        resolution_notes: String(a["resolutionNotes"] ?? ""),
        resolved_by: String(a["resolvedBy"] ?? ""),
        resolved_by_email: String(a["resolvedByEmail"] ?? ""),
        resolved_at: a["resolvedAt"] ? String(a["resolvedAt"]) : null,
        created_at: String(a["createdAt"] ?? nowIso),
        updated_at: String(a["updatedAt"] ?? nowIso),
      })),
      "id",
    );

    const broadcasts = Array.isArray(entBlob["broadcasts"])
      ? (entBlob["broadcasts"] as Record<string, unknown>[])
      : [];
    const dismissalRows: Record<string, unknown>[] = [];
    await tryUpsert(
      "platform_broadcasts",
      broadcasts.map((b) => {
        const dismissed = Array.isArray(b["dismissedBy"]) ? (b["dismissedBy"] as string[]) : [];
        for (const uid of dismissed) {
          dismissalRows.push({
            broadcast_id: String(b["id"]),
            user_id: String(uid),
            dismissed_at: nowIso,
          });
        }
        return {
          id: String(b["id"]),
          title: String(b["title"] ?? ""),
          body: String(b["body"] ?? ""),
          severity: String(b["severity"] ?? "info"),
          target_plan: String(b["targetPlan"] ?? "all"),
          target_status: String(b["targetStatus"] ?? "all"),
          target_user_id: b["targetUserId"] ? String(b["targetUserId"]) : null,
          dismissible: b["dismissible"] !== false,
          active: Boolean(b["active"]),
          expires_at: b["expiresAt"] ? String(b["expiresAt"]) : null,
          created_by: String(b["createdBy"] ?? ""),
          created_by_email: String(b["createdByEmail"] ?? ""),
          dismissed_by: dismissed,
          created_at: String(b["createdAt"] ?? nowIso),
          updated_at: String(b["updatedAt"] ?? nowIso),
        };
      }),
      "id",
    );
    await tryUpsert("platform_broadcast_dismissals", dismissalRows, "broadcast_id,user_id");

    const govMap = (entBlob["storefrontGovernance"] ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    await tryUpsert(
      "storefront_governance",
      Object.values(govMap).map((g) => ({
        slug: String(g["slug"]).trim().toLowerCase(),
        user_id: String(g["userId"]),
        frozen: Boolean(g["frozen"]),
        freeze_reason: String(g["freezeReason"] ?? ""),
        trust_approved: g["trustApproved"] === null ? null : Boolean(g["trustApproved"]),
        custom_domain_status: String(g["customDomainStatus"] ?? "unconfigured"),
        custom_domain_note: String(g["customDomainNote"] ?? ""),
        updated_at: String(g["updatedAt"] ?? nowIso),
        updated_by: String(g["updatedBy"] ?? ""),
      })),
      "slug",
    );

    const webhooks = Array.isArray(entBlob["webhooks"])
      ? (entBlob["webhooks"] as Record<string, unknown>[])
      : [];
    await tryUpsert(
      "webhook_events",
      webhooks.map((w) => ({
        id: String(w["id"]),
        provider: String(w["provider"] ?? "meta"),
        event_type: String(w["eventType"] ?? "unknown"),
        tenant_user_id: w["tenantUserId"] ? String(w["tenantUserId"]) : null,
        tenant_slug: w["tenantSlug"] ? String(w["tenantSlug"]) : null,
        status: String(w["status"] ?? "ok"),
        http_status: Number(w["httpStatus"] ?? 200),
        payload_summary: String(w["payloadSummary"] ?? ""),
        raw_payload: String(w["rawPayload"] ?? ""),
        error_message: String(w["errorMessage"] ?? ""),
        replay_count: Number(w["replayCount"] ?? 0),
        last_replayed_at: w["lastReplayedAt"] ? String(w["lastReplayedAt"]) : null,
        signature_verified: w["signatureVerified"] !== false,
        receipt_id: w["receiptId"] ? String(w["receiptId"]) : null,
        created_at: String(w["createdAt"] ?? nowIso),
        updated_at: nowIso,
      })),
      "id",
    );
  }

  return {
    available: true,
    dryRun,
    syncedRows,
    skippedNonUuidRows,
    tableCounts,
    missingTables,
    errors: errors.slice(0, 50),
    sourcesFound,
  };
}

// ── Migration verification ───────────────────────────────────────────────────

export interface LegacyMigrationVerification {
  verified: boolean;
  checkedRecords: number;
  missingCount: number;
  /** table → up to 20 missing record keys */
  missing: Record<string, string[]>;
  errors: string[];
  sourcesFound: StorageToPostgresMigrationResult["sourcesFound"];
}

const META_VERIFY_SECTIONS = [
  ["assets", "meta_asset_registry"],
  ["tokenVault", "meta_token_vault"],
  ["discoverySessions", "meta_discovery_sessions"],
  ["grants", "meta_grants"],
  ["subscriptions", "meta_subscription_state"],
  ["adAccounts", "meta_ad_accounts"],
  ["adCampaigns", "meta_ad_campaigns"],
  ["adSets", "meta_ad_sets"],
  ["ads", "meta_ads"],
] as const;

function legacyItemKey(item: unknown, byAdAccount: boolean): string {
  if (!item || typeof item !== "object") return "";
  const r = item as Record<string, unknown>;
  return String((byAdAccount ? r["adAccountId"] : r["id"]) ?? "");
}

/**
 * Proves the backfill is complete: every record the legacy JSON blobs hold must be
 * present in PostgreSQL, matched on the same natural key the backfill upserts on.
 * Read-only; strict PostgreSQL mode should only be enabled once this returns verified.
 */
export async function verifyLegacyStorageMigration(): Promise<LegacyMigrationVerification> {
  const collect: Array<{ table: string; rows: Record<string, unknown>[]; onConflict: string }> =
    [];
  const dry = await migrateLegacyStorageToPostgres({ dryRun: true, collect });
  const client = getPgAdminClient();
  const missing: Record<string, string[]> = {};
  const errors: string[] = [];
  let checkedRecords = 0;
  let missingCount = 0;
  const addMissing = (table: string, key: string) => {
    missingCount += 1;
    const list = (missing[table] ??= []);
    if (list.length < 20) list.push(key);
  };

  if (!client) {
    return {
      verified: false,
      checkedRecords: 0,
      missingCount: 0,
      missing,
      errors: ["SUPABASE_SERVICE_ROLE_KEY is not configured."],
      sourcesFound: dry.sourcesFound,
    };
  }

  // Merge batches per table so each table is queried once.
  const byTable = new Map<string, { cols: string[]; rows: Record<string, unknown>[] }>();
  for (const batch of collect) {
    const cols = batch.onConflict.split(",").map((c) => c.trim());
    const entry = byTable.get(batch.table) ?? { cols, rows: [] };
    entry.rows.push(...batch.rows);
    byTable.set(batch.table, entry);
  }

  for (const [table, { cols, rows }] of byTable) {
    const keyOf = (r: Record<string, unknown>) => cols.map((c) => String(r[c] ?? "")).join("|");
    const { data, error } = await client.from(table).select(cols.join(","));
    if (error) {
      errors.push(`${table}: ${error.message}`);
      continue;
    }
    const have = new Set(
      ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => keyOf(r)),
    );
    for (const row of rows) {
      checkedRecords += 1;
      const key = keyOf(row);
      if (!have.has(key)) addMissing(table, key);
    }
  }

  const metaBlob = await readLegacyJsonBlob<MetaFullStateSnapshotForPg>(
    "meta-platform-control.json",
  );
  if (metaBlob) {
    for (const [section, table] of META_VERIFY_SECTIONS) {
      const map = (metaBlob[section] ?? {}) as Record<string, unknown[]>;
      const expected: Array<[string, string]> = [];
      for (const [uid, arr] of Object.entries(map)) {
        if (!isUuid(uid) || !Array.isArray(arr)) continue;
        for (const item of arr) {
          const k = legacyItemKey(item, table === "meta_ad_accounts");
          if (k) expected.push([uid, k]);
        }
      }
      if (expected.length === 0) continue;
      const idCol = table === "meta_ad_accounts" ? "ad_account_id" : "id";
      const { data, error } = await client.from(table).select(`user_id,${idCol}`);
      if (error) {
        errors.push(`${table}: ${error.message}`);
        continue;
      }
      const have = new Set(
        ((data ?? []) as unknown as Record<string, unknown>[]).map(
          (r) => `${String(r["user_id"])}|${String(r[idCol])}`,
        ),
      );
      for (const [uid, k] of expected) {
        checkedRecords += 1;
        if (!have.has(`${uid}|${k}`)) addMissing(table, `${uid}|${k}`);
      }
    }
  }

  return {
    verified: errors.length === 0 && missingCount === 0,
    checkedRecords,
    missingCount,
    missing,
    errors,
    sourcesFound: dry.sourcesFound,
  };
}
