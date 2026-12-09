/**
 * PostgreSQL-backed replacement for the retired `storefronts.json` blob.
 *
 * A few cross-tenant code paths in `storefront-store.server.ts` (admin views, admin
 * edits, exports, account-wide disconnects) still work on the whole-store snapshot
 * shape. Instead of reading or writing a JSON file, they now hydrate that snapshot
 * from the normalized tables and persist only the sections they changed back to the
 * same tables. Any change this adapter cannot persist throws, so nothing is ever
 * silently dropped or written to a file.
 */
import type { TenantFollowUpsWorkspace } from "../lib/customers-followups";
import type { TenantSettingsWorkspace } from "../lib/storefront-types";
import { getPgAdminClient, PostgresRequiredError } from "./postgres-db.server";
import {
  pgAddPendingInquiry,
  pgAddPendingOrder,
  pgGetAbandonedBags,
  pgGetCatalogWorkspace,
  pgGetCustomersWorkspace,
  pgGetFollowUpsWorkspace,
  pgGetInboxWorkspace,
  pgGetInsightsWorkspace,
  pgGetOrdersWorkspace,
  pgGetPaymentsWorkspace,
  pgGetPendingItemsForUser,
  pgGetSettingsWorkspace,
  pgGetSocialContentWorkspace,
  pgGetSocialLeadsWorkspace,
  pgGetStorefrontAnalytics,
  pgGetStorefrontByUserId,
  pgGetTenantChannels,
  pgSaveInboxStaff,
  pgSaveMediaAssetMeta,
  pgSaveQuickReplies,
  pgSaveSuggestedReply,
  pgSaveTenantChannels,
  pgSyncCatalogWorkspace,
  pgSyncCustomersWorkspace,
  pgSyncFollowUpsWorkspace,
  pgSyncOrdersWorkspace,
  pgSyncPaymentsWorkspace,
  pgSyncSocialContentWorkspace,
  pgSyncSocialLeadsWorkspace,
  pgUpdateInsightsWorkspace,
  pgUpdateSettingsWorkspace,
  pgUpdateThreadMeta,
  pgUpsertAbandonedBag,
  pgUpsertStorefront,
} from "./storefront-pg-repo.server";
import type { StoreDataFile } from "./storefront-store.server";

export interface SnapshotDeps {
  emptyStore: () => StoreDataFile;
  mergeSettings: (raw?: Partial<TenantSettingsWorkspace>) => TenantSettingsWorkspace;
  buildFollowUps: (
    shopName: string,
    existing?: Partial<TenantFollowUpsWorkspace>,
  ) => TenantFollowUpsWorkspace;
}

function requireClient() {
  const client = getPgAdminClient();
  if (!client) throw new PostgresRequiredError("tenant_storefronts", "service key missing");
  return client;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function listTenantUserIds(): Promise<string[]> {
  const client = requireClient();
  const { data, error } = await client.from("profiles").select("id");
  if (error) throw new PostgresRequiredError("profiles", error.message);
  return (data ?? []).map((r) => String((r as { id: unknown }).id));
}

/** Builds the whole-store snapshot from PostgreSQL for every tenant. */
export async function pgHydrateStoreSnapshot(deps: SnapshotDeps): Promise<StoreDataFile> {
  const client = requireClient();
  const store = deps.emptyStore();
  const userIds = await listTenantUserIds();

  for (const uid of userIds) {
    const [
      sf,
      ch,
      settings,
      orders,
      payments,
      customers,
      catalog,
      followUps,
      insights,
      leads,
      content,
      analytics,
      bags,
      inbox,
      pending,
    ] = await Promise.all([
      pgGetStorefrontByUserId(uid),
      pgGetTenantChannels(uid),
      pgGetSettingsWorkspace(uid),
      pgGetOrdersWorkspace(uid),
      pgGetPaymentsWorkspace(uid),
      pgGetCustomersWorkspace(uid),
      pgGetCatalogWorkspace(uid),
      pgGetFollowUpsWorkspace(uid),
      pgGetInsightsWorkspace(uid),
      pgGetSocialLeadsWorkspace(uid),
      pgGetSocialContentWorkspace(uid),
      pgGetStorefrontAnalytics(uid),
      pgGetAbandonedBags(uid),
      pgGetInboxWorkspace(uid),
      pgGetPendingItemsForUser(uid, true),
    ]);
    if (sf.value) store.storefronts[sf.value.slug] = sf.value;
    if (ch.value) store.channels[uid] = ch.value;
    if (settings.value) store.settingsWorkspaces[uid] = deps.mergeSettings(settings.value);
    if (Object.keys(orders.value.records).length) store.ordersWorkspaces[uid] = orders.value;
    if (Object.keys(payments.value.transactions).length)
      store.paymentWorkspaces[uid] = payments.value;
    if (Object.keys(customers.value.profiles).length)
      store.customerWorkspaces[uid] = customers.value;
    if (Object.keys(catalog.value.products).length) store.catalogWorkspaces[uid] = catalog.value;
    if (followUps.value) {
      store.followUpsWorkspaces[uid] = deps.buildFollowUps(
        sf.value?.businessName || "Oja Shop",
        followUps.value,
      );
    }
    store.insightsWorkspaces[uid] = insights.value;
    store.socialLeadsWorkspaces[uid] = leads.value;
    store.socialContentWorkspaces[uid] = content.value;
    if (analytics.value) store.analyticsWorkspaces[uid] = analytics.value;
    if (bags.value.length) store.abandonedBags[uid] = bags.value;
    store.inboxWorkspaces[uid] = inbox.value;
    store.orders.push(...pending.orders);
    store.inquiries.push(...pending.inquiries);
  }

  const { data: controls, error } = await client
    .from("workspace_controls")
    .select("user_id,plan,status,bonus_ad_days,admin_notes,updated_at");
  if (error) throw new PostgresRequiredError("workspace_controls", error.message);
  for (const row of controls ?? []) {
    const r = row as Record<string, unknown>;
    const uid = String(r["user_id"]);
    store.workspaceControlsSnapshots[uid] = {
      userId: uid,
      plan: (["free", "starter", "growth", "pro"].includes(String(r["plan"]))
        ? r["plan"]
        : "free") as "free" | "starter" | "growth" | "pro",
      status: r["status"] === "suspended" ? "suspended" : "active",
      bonus_ad_days: Number(r["bonus_ad_days"] ?? 0),
      admin_notes: String(r["admin_notes"] ?? ""),
      updatedAt: String(r["updated_at"] ?? new Date().toISOString()),
    };
  }
  return store;
}

function fail(section: string, detail: string): never {
  throw new PostgresRequiredError(section, detail);
}

function changedKeys<T>(before: Record<string, T>, after: Record<string, T>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => !same(before[k], after[k]));
}

/**
 * Writes every section that differs between `before` (as hydrated) and `after`
 * back to its normalized table. Throws for any change with no PostgreSQL home.
 */
export async function pgPersistStoreSnapshotDiff(
  before: StoreDataFile,
  after: StoreDataFile,
  deps: SnapshotDeps,
): Promise<void> {
  const client = requireClient();
  const ok = (done: boolean, section: string) => {
    if (!done) fail(section, "PostgreSQL write was not accepted");
  };

  // Storefronts (keyed by slug)
  for (const slug of changedKeys(before.storefronts, after.storefronts)) {
    const next = after.storefronts[slug];
    if (!next) {
      const { error } = await client.from("tenant_storefronts").delete().eq("slug", slug);
      if (error) fail("tenant_storefronts", error.message);
      continue;
    }
    const res = await pgUpsertStorefront(next, () => next);
    if (!res.handled) fail("tenant_storefronts", "table unavailable");
    if (!res.result.ok) fail("tenant_storefronts", res.result.conflict);
  }

  for (const uid of changedKeys(before.channels, after.channels)) {
    const next = after.channels[uid];
    if (!next) fail("tenant_channel_configs", "removing a channel set is not supported here");
    ok(await pgSaveTenantChannels(uid, next, before.channels[uid] ?? null), "tenant_channel_configs");
  }

  for (const uid of changedKeys(before.settingsWorkspaces, after.settingsWorkspaces)) {
    const next = after.settingsWorkspaces[uid];
    if (!next) fail("tenant_settings", "removing settings is not supported here");
    const res = await pgUpdateSettingsWorkspace(uid, deps.mergeSettings, () => next);
    if (!res.handled) fail("tenant_settings", "table unavailable");
  }

  for (const uid of changedKeys(before.ordersWorkspaces, after.ordersWorkspaces)) {
    const next = after.ordersWorkspaces[uid] ?? { records: {}, updatedAt: new Date().toISOString() };
    const prev = Object.keys(before.ordersWorkspaces[uid]?.records ?? {});
    ok(await pgSyncOrdersWorkspace(uid, next, prev), "tenant_order_records");
  }

  for (const uid of changedKeys(before.paymentWorkspaces, after.paymentWorkspaces)) {
    const next = after.paymentWorkspaces[uid] ?? {
      transactions: {},
      updatedAt: new Date().toISOString(),
    };
    const prev = Object.keys(before.paymentWorkspaces[uid]?.transactions ?? {});
    ok(await pgSyncPaymentsWorkspace(uid, next, prev), "tenant_payment_transactions");
  }

  for (const uid of changedKeys(before.customerWorkspaces, after.customerWorkspaces)) {
    const next = after.customerWorkspaces[uid] ?? {
      profiles: {},
      updatedAt: new Date().toISOString(),
    };
    const prev = Object.keys(before.customerWorkspaces[uid]?.profiles ?? {});
    ok(await pgSyncCustomersWorkspace(uid, next, prev), "tenant_customer_profiles");
  }

  for (const uid of changedKeys(before.catalogWorkspaces, after.catalogWorkspaces)) {
    const next = after.catalogWorkspaces[uid] ?? {
      products: {},
      importLogs: [],
      updatedAt: new Date().toISOString(),
    };
    const prev = Object.keys(before.catalogWorkspaces[uid]?.products ?? {});
    ok(await pgSyncCatalogWorkspace(uid, next, prev), "tenant_catalog_products");
  }

  for (const uid of changedKeys(before.followUpsWorkspaces, after.followUpsWorkspaces)) {
    const next = after.followUpsWorkspaces[uid];
    if (!next) fail("tenant_followup_policies", "removing follow-ups is not supported here");
    ok(await pgSyncFollowUpsWorkspace(uid, next), "tenant_followup_policies");
  }

  for (const uid of changedKeys(before.insightsWorkspaces, after.insightsWorkspaces)) {
    const next = after.insightsWorkspaces[uid];
    if (!next) continue;
    const res = await pgUpdateInsightsWorkspace(uid, () => next);
    if (!res.handled) fail("tenant_insights_snapshots", "table unavailable");
  }

  for (const uid of changedKeys(before.socialLeadsWorkspaces, after.socialLeadsWorkspaces)) {
    const next = after.socialLeadsWorkspaces[uid];
    if (!next) continue;
    ok(await pgSyncSocialLeadsWorkspace(uid, next), "tenant_social_leads");
  }

  for (const uid of changedKeys(before.socialContentWorkspaces, after.socialContentWorkspaces)) {
    const next = after.socialContentWorkspaces[uid];
    if (!next) continue;
    ok(await pgSyncSocialContentWorkspace(uid, next), "tenant_social_content_posts");
  }

  if (changedKeys(before.analyticsWorkspaces, after.analyticsWorkspaces).length) {
    fail("storefront_analytics_totals", "analytics are recorded per event, not by snapshot");
  }

  for (const uid of changedKeys(before.abandonedBags, after.abandonedBags)) {
    const prevById = new Map((before.abandonedBags[uid] ?? []).map((b) => [b.id, b]));
    for (const bag of after.abandonedBags[uid] ?? []) {
      if (same(prevById.get(bag.id), bag)) continue;
      const res = await pgUpsertAbandonedBag(bag);
      if (!res.handled) fail("storefront_abandoned_bags", "table unavailable");
    }
  }

  for (const uid of changedKeys(before.inboxWorkspaces, after.inboxWorkspaces)) {
    const prev = before.inboxWorkspaces[uid];
    const next = after.inboxWorkspaces[uid];
    if (!next) continue;
    if (!same(prev?.quickReplies, next.quickReplies)) {
      ok(await pgSaveQuickReplies(uid, next.quickReplies), "tenant_inbox_quick_replies");
    }
    if (!same(prev?.staff, next.staff)) {
      ok(await pgSaveInboxStaff(uid, next.staff), "tenant_inbox_staff");
    }
    for (const conv of changedKeys(prev?.threadMeta ?? {}, next.threadMeta)) {
      const meta = next.threadMeta[conv];
      if (!meta) continue;
      const res = await pgUpdateThreadMeta(uid, conv, meta);
      if (!res.handled) fail("tenant_inbox_threads", "table unavailable");
    }
    for (const conv of changedKeys(prev?.pendingSuggestions ?? {}, next.pendingSuggestions)) {
      ok(
        await pgSaveSuggestedReply(uid, conv, next.pendingSuggestions[conv] ?? null),
        "tenant_inbox_suggested_replies",
      );
    }
  }

  // Pending storefront orders and inquiries
  const prevOrders = new Map(before.orders.map((o) => [o.id, o]));
  const nextOrderIds = new Set(after.orders.map((o) => o.id));
  for (const order of after.orders) {
    const prev = prevOrders.get(order.id);
    if (same(prev, order)) continue;
    if (!prev) {
      ok(await pgAddPendingOrder(order), "storefront_pending_orders");
      continue;
    }
    const { error } = await client
      .from("storefront_pending_orders")
      .update({
        status: order.status,
        payload: order,
        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .eq("user_id", order.userId);
    if (error) fail("storefront_pending_orders", error.message);
  }
  for (const [id, prev] of prevOrders) {
    if (nextOrderIds.has(id)) continue;
    const { error } = await client
      .from("storefront_pending_orders")
      .delete()
      .eq("id", id)
      .eq("user_id", prev.userId);
    if (error) fail("storefront_pending_orders", error.message);
  }

  const prevInq = new Map(before.inquiries.map((i) => [i.id, i]));
  const nextInqIds = new Set(after.inquiries.map((i) => i.id));
  for (const inq of after.inquiries) {
    const prev = prevInq.get(inq.id);
    if (same(prev, inq)) continue;
    if (!prev) {
      ok(await pgAddPendingInquiry(inq), "storefront_pending_inquiries");
      continue;
    }
    const { error } = await client
      .from("storefront_pending_inquiries")
      .update({ payload: inq, updated_at: new Date().toISOString() })
      .eq("id", inq.id)
      .eq("user_id", inq.userId);
    if (error) fail("storefront_pending_inquiries", error.message);
  }
  for (const [id, prev] of prevInq) {
    if (nextInqIds.has(id)) continue;
    const { error } = await client
      .from("storefront_pending_inquiries")
      .delete()
      .eq("id", id)
      .eq("user_id", prev.userId);
    if (error) fail("storefront_pending_inquiries", error.message);
  }

  for (const id of changedKeys(before.mediaIndex, after.mediaIndex)) {
    const meta = after.mediaIndex[id];
    if (!meta) continue;
    ok(await pgSaveMediaAssetMeta({ ...meta, scope: "inbox" }), "tenant_media_assets");
  }
  for (const id of changedKeys(before.catalogMediaIndex, after.catalogMediaIndex)) {
    const meta = after.catalogMediaIndex[id];
    if (!meta) continue;
    ok(await pgSaveMediaAssetMeta({ ...meta, scope: "catalog" }), "tenant_media_assets");
  }

  for (const uid of changedKeys(before.workspaceControlsSnapshots, after.workspaceControlsSnapshots)) {
    const next = after.workspaceControlsSnapshots[uid];
    if (!next) continue;
    const { error } = await client.from("workspace_controls").upsert(
      {
        user_id: uid,
        plan: next.plan,
        status: next.status,
        bonus_ad_days: next.bonus_ad_days,
        admin_notes: next.admin_notes,
        updated_at: next.updatedAt,
      },
      { onConflict: "user_id" },
    );
    if (error) fail("workspace_controls", error.message);
  }

  if (after.adminAuditFallback.length !== before.adminAuditFallback.length) {
    fail("admin_audit_log", "audit entries are written to admin_audit_log directly");
  }
}
