// Extracted from api.server.ts — behaviour unchanged.
// Platform plans/status, broadcast dismissals, impersonation banner and suspension appeals.
import {
  createMerchantAppeal,
  defaultPlansConfig,
  dismissBroadcastForUser,
  getActiveBroadcastsForMerchant,
  getPlatformPlansConfig,
  listMerchantAppeals,
  type PlatformGlobalSettings,
} from "../../enterprise-store.server";
import { PostgresRequiredError } from "../../postgres-db.server";
import {
  getAllWorkspaceControlsLocal,
  getStorefrontByUserId,
  getTenantSettingsWorkspace,
  isWorkspaceSuspended,
} from "../../storefront-store.server";
import { normalizePlanId } from "../../../lib/plans";
import { parseAppealMessage } from "./service";
import { verifyRawSupabaseUser, verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";

/** Returns a response when the request is a platform route, otherwise null. */
export async function handlePlatformRoutes(
  request: Request,
  globalSettings: PlatformGlobalSettings | null,
): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const method = request.method.toUpperCase();
  if (pathname === "/api/platform/plans" && method === "GET") {
    try {
      const cfg = await getPlatformPlansConfig();
      return jsonResponse({
        plans: cfg.plans,
        topupPacks: cfg.topupPacks,
        activePromoCount: cfg.promos.filter((p) => p.active).length,
        updatedAt: cfg.updatedAt,
      });
    } catch (err) {
      if (!(err instanceof PostgresRequiredError)) throw err;
      console.warn("[platform] serving default plans catalog (platform_plans unavailable):", err.reason);
      const defaults = defaultPlansConfig();
      return jsonResponse({
        plans: defaults.plans,
        topupPacks: defaults.topupPacks,
        activePromoCount: 0,
        updatedAt: defaults.updatedAt,
      });
    }
  }

  if (pathname === "/api/platform/status" && method === "GET") {
    const authUser = request.headers.get("authorization")
      ? await verifySupabaseUser(request)
      : null;
    let broadcasts: Awaited<ReturnType<typeof getActiveBroadcastsForMerchant>> = [];
    if (authUser) {
      const [settingsWs, localCtrls] = await Promise.all([
        getTenantSettingsWorkspace(authUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[authUser.id];
      const plan = normalizePlanId(ctrl?.plan ?? settingsWs.billing.planId ?? "free");
      const status: "active" | "suspended" = ctrl?.status === "suspended" ? "suspended" : "active";
      broadcasts = await getActiveBroadcastsForMerchant({
        userId: authUser.id,
        plan,
        status,
      });
    }
    return jsonResponse({
      maintenanceMode: globalSettings?.maintenanceMode ?? false,
      maintenanceMessage: globalSettings?.maintenanceMessage ?? "",
      disableNewSignups: globalSettings?.disableNewSignups ?? false,
      pauseAiAutoReplies: globalSettings?.pauseAiAutoReplies ?? false,
      pauseSocialPublishing: globalSettings?.pauseSocialPublishing ?? false,
      pausePaystackCheckouts: globalSettings?.pausePaystackCheckouts ?? false,
      broadcasts,
    });
  }

  const dismissBroadcastMatch = /^\/api\/platform\/broadcasts\/([^/]+)\/dismiss$/.exec(pathname);
  if (dismissBroadcastMatch?.[1] && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    await dismissBroadcastForUser(decodeURIComponent(dismissBroadcastMatch[1]), user.id);
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/impersonation/profile" && method === "GET") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    if (!user.impersonatedBy) {
      return jsonResponse({ impersonating: false });
    }
    const sf = await getStorefrontByUserId(user.id);
    return jsonResponse({
      impersonating: true,
      targetUserId: user.id,
      targetEmail: user.email || "",
      businessName: sf?.businessName || user.email || "Merchant workspace",
      slug: sf?.slug || null,
      ...user.impersonatedBy,
    });
  }

  if (pathname === "/api/appeals/mine") {
    const rawUser = await verifyRawSupabaseUser(request);
    if (!rawUser) return jsonResponse({ error: "Authentication required." }, 401);
    if (method === "GET") {
      const [appeals, suspended, localCtrls] = await Promise.all([
        listMerchantAppeals(rawUser.id),
        isWorkspaceSuspended(rawUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[rawUser.id];
      return jsonResponse({
        suspended,
        suspensionReason: ctrl?.admin_notes || "",
        appeals,
      });
    }
    if (method === "POST") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsedAppeal = parseAppealMessage(body);
      if ("error" in parsedAppeal) return jsonResponse({ error: parsedAppeal.error }, 400);
      const message = parsedAppeal.message;
      const [sf, localCtrls] = await Promise.all([
        getStorefrontByUserId(rawUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[rawUser.id];
      const appeal = await createMerchantAppeal({
        userId: rawUser.id,
        merchantName: sf?.businessName || rawUser.email || "Merchant",
        merchantEmail: rawUser.email || "",
        suspensionReason: ctrl?.admin_notes || "",
        appealMessage: message,
      });
      return jsonResponse({ ok: true, appeal }, 201);
    }
  }
  return null;
}
