// Extracted from api.server.ts — behaviour unchanged.
import { type Database } from "../../../integrations/supabase/types";
import { redactSensitiveDiagnosticText } from "../../../lib/meta-capabilities";
import { META_GRAPH_API_VERSION } from "../../../lib/meta-permissions";
import { getUnifiedPlanSpec, normalizePlanId } from "../../../lib/plans";
import { type BillingInvoice } from "../../../lib/storefront-types";
import { getDynamicPlanSpec, getPlatformGlobalSettings, getPlatformPlansConfig, savePlatformPlansConfig } from "../../enterprise-store.server";
import { resolveAuthorizedMerchantWhatsAppCredentials } from "../../merchant-whatsapp.server";
import { getMerchantPayoutState } from "../../payout-accounts.server";
import { deleteAllTenantData, getSupabaseAdminClient, getSupabaseAdminConfig, getTenantChannels, getTenantFullExportData, getTenantSettingsWorkspace, isPersistentStorageConfigured, setWorkspaceControlLocal, updateTenantSettingsWorkspace } from "../../storefront-store.server";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { getUserScopedSupabaseClient, verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";
import { requireMfaAssurance } from "../../mfa-assurance.server";
import { TOPUP_CATALOG, buildPublicChannelsStatus, checkRateLimit, isMetaOAuthConfigured, resolveOAuthBaseOrigin, revokeExternalChannelTokensBestEffort } from "../../api.server";
import { listMessagingConsents } from "../../meta-platform.server";
import { provisionStarterMetaTemplates } from "../../meta-template-provisioning.server";
import {
  createMerchantWhatsAppTemplate,
  deleteMerchantWhatsAppTemplate,
  recordWhatsAppConsent,
  syncMerchantWhatsAppTemplates,
} from "../../whatsapp-templates.server";
import {
  SettingsSectionUpdateSchema,
  BillingCheckoutSchema,
  DeleteWhatsAppTemplateSchema,
  TemplatePreferencesSchema,
  TemplateProvisionSchema,
} from "./schemas";
import { z } from "zod";

export async function handleGetSettingsWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [settings, channels, payoutState] = await Promise.all([
    getTenantSettingsWorkspace(user.id),
    buildPublicChannelsStatus(user.id, resolveOAuthBaseOrigin(request, "")),
    getMerchantPayoutState(user.id).catch(() => null),
  ]);

  const verifiedPayoutAccount =
    payoutState?.account?.status === "verified" ? payoutState.account : null;
  const mergedSettings = payoutState
    ? {
        ...settings,
        payments: {
          ...settings.payments,
          verificationStatus: verifiedPayoutAccount ? ("verified" as const) : ("unverified" as const),
          ...(verifiedPayoutAccount
            ? {
                subaccountCode: verifiedPayoutAccount.subaccountCode,
                bankName: verifiedPayoutAccount.bankName,
                accountName: verifiedPayoutAccount.accountName,
                checkoutCurrency: verifiedPayoutAccount.currency,
                verifiedAt: verifiedPayoutAccount.verifiedAt,
                lastRemoteCheckAt: verifiedPayoutAccount.lastRemoteCheckAt,
              }
            : {}),
        },
      }
    : settings;

  const userAgent = request.headers.get("user-agent") || "Browser session";
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";

  return jsonResponse({
    settings: mergedSettings,
    channels,
    envStatus: {
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]?.trim()),
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]?.trim()),
      metaOAuthConfigured: isMetaOAuthConfigured(),
      storagePersistent: isPersistentStorageConfigured(),
    },
    sessionContext: {
      email: user.email || "",
      userAgent,
      ipHint: forwarded,
      serverTime: new Date().toISOString(),
    },
  });
}

export async function handleUpdateSettingsSection(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SettingsSectionUpdateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid settings values." },
      400,
    );
  }

  const payload = parsed.data;
  const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
    if (payload.section === "businessProfile") {
      return { ...cur, businessProfile: payload.data };
    }
    if (payload.section === "payments") {
      return {
        ...cur,
        payments: {
          ...cur.payments,
          checkoutCurrency:
            cur.payments.verificationStatus === "verified"
              ? cur.payments.checkoutCurrency
              : payload.data.checkoutCurrency,
          autoSendReceipt: payload.data.autoSendReceipt,
          payoutSchedule: payload.data.payoutSchedule,
        },
      };
    }
    if (payload.section === "templates") {
      return { ...cur, templates: payload.data };
    }
    if (payload.section === "notifications") {
      return { ...cur, notifications: payload.data };
    }
    if (payload.section === "region") {
      return { ...cur, region: payload.data };
    }
    if (payload.section === "privacy") {
      return { ...cur, privacy: payload.data };
    }
    return {
      ...cur,
      billing: {
        ...cur.billing,
        autoTopUp: payload.data.autoTopUp,
      },
    };
  });

  return jsonResponse({ settings: updated });
}

export async function handleSyncTemplates(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const result = await syncMerchantWhatsAppTemplates(user.id);
  return jsonResponse(
    {
      templates: result.templates,
      syncedFromMeta: result.syncedFromMeta,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      message: result.message,
    },
    result.httpStatus,
  );
}

export async function handleCreateWhatsAppTemplate(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const result = await createMerchantWhatsAppTemplate(user.id, rawBody);
  if (!result.ok) {
    return jsonResponse(
      {
        ok: false,
        code: result.code,
        error: result.error || "Could not create WhatsApp template.",
      },
      result.httpStatus,
    );
  }

  return jsonResponse(
    {
      ok: true,
      template: result.template,
      templates: result.templates,
    },
    201,
  );
}

export async function handleDeleteWhatsAppTemplate(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`tpl_delete:${user.id}`, 20, 60_000))) {
    return jsonResponse(
      { error: "Too many delete requests. Please wait a minute and try again." },
      429,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = DeleteWhatsAppTemplateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid template delete payload." },
      400,
    );
  }

  const result = await deleteMerchantWhatsAppTemplate(user.id, { id: parsed.data.id });
  if (!result.ok) {
    return jsonResponse(
      {
        ok: false,
        code: result.code,
        error: result.error || "Could not delete WhatsApp template.",
      },
      result.httpStatus,
    );
  }

  return jsonResponse(
    {
      ok: true,
      deletedId: result.deletedId,
      deletedName: result.deletedName,
      deletedFromMeta: result.deletedFromMeta,
      templates: result.templates,
      message: result.message,
    },
    200,
  );
}

export async function handleProvisionStarterTemplates(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`tpl_provision:${user.id}`, 10, 60_000))) {
    return jsonResponse(
      { error: "Too many template submission requests. Please wait a minute and try again." },
      429,
    );
  }

  let rawBody: unknown = {};
  try {
    const text = await request.text();
    if (text.trim()) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = TemplateProvisionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid template provisioning payload." },
      400,
    );
  }

  const result = await provisionStarterMetaTemplates(user.id, parsed.data);
  return jsonResponse(result, 200);
}

export async function handleUpdateTemplatePreferences(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = TemplatePreferencesSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid template preference payload." },
      400,
    );
  }

  const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
    ...cur,
    autoSubmitStarterTemplates: parsed.data.autoSubmitStarterTemplates,
  }));
  return jsonResponse({
    ok: true,
    autoSubmitStarterTemplates: updated.autoSubmitStarterTemplates !== false,
    settings: updated,
  });
}

const WhatsAppConsentSaveSchema = z.object({
  contactKey: z.string().trim().min(3).max(160),
  customerPhone: z.string().trim().max(40).optional(),
  customerId: z.string().trim().max(120).optional(),
  purpose: z.enum(["transactional_utility", "marketing"]).default("transactional_utility"),
  granted: z.boolean(),
  source: z.string().trim().max(80).default("merchant_settings"),
  reason: z.string().trim().max(240).optional(),
});

export async function handleListWhatsAppConsents(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [allConsents, settings] = await Promise.all([
    listMessagingConsents(user.id),
    getTenantSettingsWorkspace(user.id),
  ]);
  const consents = allConsents.filter((c) => c.channel === "whatsapp");
  return jsonResponse({
    consents,
    suppressedContacts: settings.privacy.suppressedContacts,
  });
}

export async function handleSaveWhatsAppConsent(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = WhatsAppConsentSaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid WhatsApp consent payload." },
      400,
    );
  }

  const record = await recordWhatsAppConsent({
    userId: user.id,
    contactKey: parsed.data.contactKey,
    customerPhone: parsed.data.customerPhone,
    customerId: parsed.data.customerId,
    purpose: parsed.data.purpose,
    granted: parsed.data.granted,
    source: parsed.data.source,
    reason: parsed.data.reason,
  });
  return jsonResponse({ ok: true, record });
}

export async function handleBillingCheckout(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const globalSettings = await getPlatformGlobalSettings();
  if (globalSettings.pausePaystackCheckouts) {
    return jsonResponse(
      { error: "Platform billing checkouts are temporarily paused for maintenance." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = BillingCheckoutSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid billing request." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const plansCfg = await getPlatformPlansConfig();
  const dynamicPlanMap = new Map(plansCfg.plans.map((p) => [p.id, p]));
  const dynamicPackMap = new Map(plansCfg.topupPacks.map((p) => [p.id, p]));

  if (input.kind === "plan" && input.planId === "free") {
    const freeSpec = dynamicPlanMap.get("free") ?? getUnifiedPlanSpec("free");
    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      billing: {
        ...cur.billing,
        planId: "free",
        monthlyIncludedCredits: freeSpec.monthlyCredits,
      },
    }));
    await setWorkspaceControlLocal(user.id, { plan: "free" });
    const admin = getSupabaseAdminClient();
    if (admin) {
      await admin.from("workspace_controls").upsert({ user_id: user.id, plan: "free" });
    }
    return jsonResponse({ requiresPayment: false, billing: updated.billing });
  }

  const selectedPlanSpec =
    input.kind === "plan"
      ? (dynamicPlanMap.get(input.planId) ?? getUnifiedPlanSpec(input.planId))
      : null;
  const selectedPackSpec =
    input.kind === "topup"
      ? (dynamicPackMap.get(input.packId) ?? { id: input.packId, ...TOPUP_CATALOG[input.packId] })
      : null;

  let amountNgn = input.kind === "plan" ? selectedPlanSpec!.price : selectedPackSpec!.priceNgn;
  let description =
    input.kind === "plan"
      ? `selliboo ${selectedPlanSpec!.name} plan (Monthly)`
      : `selliboo Top-up · ${selectedPackSpec!.label}`;
  const creditsAdded =
    input.kind === "plan" ? selectedPlanSpec!.monthlyCredits : selectedPackSpec!.credits;

  // Apply active platform subscription promo code if supplied
  const promoCodeInput = input.promoCode?.trim().toUpperCase();
  if (promoCodeInput) {
    const matchedPromo = plansCfg.promos.find(
      (p) =>
        p.active &&
        p.code.toUpperCase() === promoCodeInput &&
        (!p.expiresAt || new Date(p.expiresAt).getTime() >= Date.now()) &&
        (p.maxUses === null || p.usedCount < p.maxUses),
    );
    if (!matchedPromo) {
      return jsonResponse({ error: "Promo code is invalid or expired." }, 400);
    }
    const discountAmt = Math.round(amountNgn * (matchedPromo.discountPercent / 100));
    amountNgn = Math.max(0, amountNgn - discountAmt);
    description = `${description} · Promo ${matchedPromo.code} (-${matchedPromo.discountPercent}%)`;
    await savePlatformPlansConfig({
      promos: plansCfg.promos.map((p) =>
        p.id === matchedPromo.id ? { ...p, usedCount: p.usedCount + 1 } : p,
      ),
      updatedBy: `promo:${user.id}`,
    });
  }

  // If 100% promo reduces amount to ₦0, activate directly without Paystack charge
  if (amountNgn <= 0) {
    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
      const nextPlan = input.kind === "plan" ? input.planId : normalizePlanId(cur.billing.planId);
      const spec = dynamicPlanMap.get(nextPlan) ?? getUnifiedPlanSpec(nextPlan);
      return {
        ...cur,
        billing: {
          ...cur.billing,
          planId: nextPlan,
          monthlyIncludedCredits: spec.monthlyCredits,
          messageCredits: cur.billing.messageCredits + creditsAdded,
          invoices: [
            {
              id: `inv_${crypto.randomUUID()}`,
              date: now,
              description,
              amount: 0,
              status: "paid" as const,
              reference: `OJA-PRM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
              kind: input.kind,
              ...(input.kind === "plan" ? { planId: input.planId } : {}),
              creditsAdded,
            },
            ...cur.billing.invoices,
          ].slice(0, 50),
        },
      };
    });
    if (input.kind === "plan") {
      await setWorkspaceControlLocal(user.id, { plan: input.planId });
      const admin = getSupabaseAdminClient();
      if (admin) {
        await admin.from("workspace_controls").upsert({ user_id: user.id, plan: input.planId });
      }
    }
    return jsonResponse({ requiresPayment: false, billing: updated.billing });
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "Paystack billing is not configured yet (PAYSTACK_SECRET_KEY missing)." },
      503,
    );
  }

  const reference = `OJA-BIL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const reqUrl = new URL(request.url);
  const callbackUrl = `${reqUrl.origin}/settings?tab=billing&reference=${encodeURIComponent(reference)}`;

  try {
    const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: user.email || `${user.id.slice(0, 8)}@oja-merchant.local`,
        amount: amountNgn * 100,
        currency: "NGN",
        reference,
        callback_url: callbackUrl,
      }),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
      return jsonResponse({ error: psJson.message || "Could not start Paystack checkout." }, 502);
    }

    const invoice: BillingInvoice = {
      id: `inv_${crypto.randomUUID()}`,
      date: now,
      description,
      amount: amountNgn,
      status: "pending",
      reference,
      kind: input.kind,
      ...(input.kind === "plan" ? { planId: input.planId } : {}),
      creditsAdded,
    };

    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      billing: {
        ...cur.billing,
        invoices: [invoice, ...cur.billing.invoices].slice(0, 50),
      },
    }));

    return jsonResponse({
      requiresPayment: true,
      paymentUrl: psJson.data.authorization_url,
      reference,
      billing: updated.billing,
    });
  } catch {
    return jsonResponse({ error: "Could not reach Paystack right now." }, 502);
  }
}

export async function handleBillingVerify(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const ref =
    rawBody &&
    typeof rawBody === "object" &&
    typeof (rawBody as { reference?: unknown }).reference === "string"
      ? (rawBody as { reference: string }).reference.trim()
      : "";
  if (!ref) return jsonResponse({ error: "Missing payment reference." }, 400);

  const curSettings = await getTenantSettingsWorkspace(user.id);
  const inv = curSettings.billing.invoices.find((i) => i.reference === ref);
  if (!inv) return jsonResponse({ error: "Invoice reference not found." }, 404);
  if (inv.status === "paid") {
    return jsonResponse({ status: "paid", billing: curSettings.billing });
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) return jsonResponse({ error: "PAYSTACK_SECRET_KEY not configured." }, 503);

  try {
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`,
      { headers: { Authorization: `Bearer ${paystackKey}` } },
    );
    const json = (await res.json()) as {
      status?: boolean;
      data?: { status?: string; amount?: number };
    };
    if (
      !res.ok ||
      !json.status ||
      json.data?.status !== "success" ||
      (json.data.amount ?? 0) < inv.amount * 100
    ) {
      return jsonResponse({ status: json.data?.status || "pending", billing: curSettings.billing });
    }

    const dynSpec = await getDynamicPlanSpec(
      normalizePlanId((inv.planId ?? curSettings.billing.planId) as string),
    ).catch(() =>
      getUnifiedPlanSpec(normalizePlanId((inv.planId ?? curSettings.billing.planId) as string)),
    );

    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
      const target = cur.billing.invoices.find((x) => x.reference === ref);
      if (!target || target.status === "paid") return cur;
      const nextInvoices = cur.billing.invoices.map((x) =>
        x.reference === ref ? { ...x, status: "paid" as const } : x,
      );
      const nextPlan = normalizePlanId((target.planId ?? cur.billing.planId) as string);
      const added = target.creditsAdded ?? 0;
      return {
        ...cur,
        billing: {
          ...cur.billing,
          planId: nextPlan,
          monthlyIncludedCredits: dynSpec.monthlyCredits,
          messageCredits: cur.billing.messageCredits + added,
          invoices: nextInvoices,
        },
      };
    });

    const syncedPlan = normalizePlanId(updated.billing.planId);
    await setWorkspaceControlLocal(user.id, { plan: syncedPlan });
    const admin = getSupabaseAdminClient();
    if (admin) {
      await admin.from("workspace_controls").upsert({ user_id: user.id, plan: syncedPlan });
    }

    return jsonResponse({ status: "paid", billing: updated.billing });
  } catch {
    return jsonResponse({ error: "Could not verify billing payment." }, 502);
  }
}

export async function handleExportAccountData(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`export:${user.id}`, 5, 60_000))) {
    return jsonResponse({ error: "Too many export requests. Please wait a minute." }, 429);
  }

  const storeExport = await getTenantFullExportData(user.id);
  const cfg = getSupabaseAdminConfig();
  let supabaseTables: Record<string, unknown> = {};

  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const [
        profileRes,
        productsRes,
        customersRes,
        ordersRes,
        convosRes,
        msgsRes,
        followUpsRes,
        socialConnsRes,
      ] = await Promise.all([
        admin.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        admin.from("products").select("*").eq("user_id", user.id),
        admin.from("customers").select("*").eq("user_id", user.id),
        admin.from("orders").select("*").eq("user_id", user.id),
        admin.from("conversations").select("*").eq("user_id", user.id),
        admin.from("messages").select("*").eq("user_id", user.id),
        admin.from("follow_ups").select("*").eq("user_id", user.id),
        admin
          .from("social_connections")
          .select(
            "id,platform,account_id,account_name,status,token_expires_at,created_at,updated_at",
          )
          .eq("user_id", user.id),
      ]);
      supabaseTables = {
        profile: profileRes.data ?? null,
        products: productsRes.data ?? [],
        customers: customersRes.data ?? [],
        orders: ordersRes.data ?? [],
        conversations: convosRes.data ?? [],
        messages: msgsRes.data ?? [],
        follow_ups: followUpsRes.data ?? [],
        social_connections: socialConnsRes.data ?? [],
      };
    } catch {
      supabaseTables = {};
    }
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    account: { id: user.id, email: user.email || "" },
    ...supabaseTables,
    workspace: storeExport,
  };

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="selliboo-business-export-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleDeleteAccount(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const mfa = await requireMfaAssurance(request, {
    action: "account_deletion",
    targetUserId: user.id,
    isImpersonated: Boolean(user.impersonatedBy),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

  if (!(await checkRateLimit(`delete:${user.id}`, 3, 3600_000))) {
    return jsonResponse({ error: "Too many deletion attempts." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const confirmation =
    rawBody &&
    typeof rawBody === "object" &&
    typeof (rawBody as { confirmation?: unknown }).confirmation === "string"
      ? (rawBody as { confirmation: string }).confirmation.trim()
      : "";
  if (confirmation !== "DELETE MY ACCOUNT") {
    return jsonResponse(
      { error: 'Type "DELETE MY ACCOUNT" exactly to confirm permanent deletion.' },
      400,
    );
  }

  await revokeExternalChannelTokensBestEffort(user.id);
  await deleteAllTenantData(user.id);

  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      await Promise.all([
        admin.from("messages").delete().eq("user_id", user.id),
        admin.from("conversations").delete().eq("user_id", user.id),
        admin.from("orders").delete().eq("user_id", user.id),
        admin.from("customers").delete().eq("user_id", user.id),
        admin.from("products").delete().eq("user_id", user.id),
        admin.from("follow_ups").delete().eq("user_id", user.id),
        admin.from("social_connections").delete().eq("user_id", user.id),
      ]);
      await admin.from("profiles").delete().eq("id", user.id);
      const { error: authDeleteErr } = await admin.auth.admin.deleteUser(user.id);
      if (
        authDeleteErr &&
        !/not\s*found|does\s*not\s*exist|404/i.test(authDeleteErr.message || "")
      ) {
        return jsonResponse(
          {
            error:
              "Could not finish removing your login credentials. Please try again or email info@selliboo.com.ng.",
          },
          502,
        );
      }
    } catch {
      return jsonResponse(
        {
          error:
            "Could not finish removing your account records. Please try again or email info@selliboo.com.ng.",
        },
        502,
      );
    }
  } else {
    const userClient = getUserScopedSupabaseClient(request);
    if (userClient) {
      await Promise.allSettled([
        userClient.from("messages").delete().eq("user_id", user.id),
        userClient.from("conversations").delete().eq("user_id", user.id),
        userClient.from("orders").delete().eq("user_id", user.id),
        userClient.from("customers").delete().eq("user_id", user.id),
        userClient.from("products").delete().eq("user_id", user.id),
        userClient.from("follow_ups").delete().eq("user_id", user.id),
        userClient.from("profiles").delete().eq("id", user.id),
      ]);
    }
  }

  return jsonResponse({
    deleted: true,
    deletedAt: new Date().toISOString(),
    deletionRef: `DEL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
  });
}
