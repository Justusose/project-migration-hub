import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import { redactSensitiveDiagnosticText } from "../lib/meta-capabilities";
import { lintMetaTemplateDraft } from "../lib/meta-template-assistant";
import {
  buildMetaReconnectUrl,
  classifyMetaGraphError,
  META_GRAPH_API_VERSION,
} from "../lib/meta-permissions";
import {
  formatNaira,
  normalizeNigerianWhatsApp,
  type WhatsAppTemplateDispatchRecord,
  type WhatsAppTemplateItem,
} from "../lib/storefront-types";
import {
  buildMetaTemplateSendComponents,
  CreateWhatsAppTemplateInputSchema,
  evaluateWhatsApp24hWindow,
  mapMetaDeliveryStatus,
  mapMetaTemplateStatus,
  renderWhatsAppTemplatePreview,
  shouldAdvanceWhatsAppDeliveryStatus,
  validateWhatsAppTemplateCreateInput,
  validateWhatsAppTemplateVariables,
  type CreateWhatsAppTemplateInput,
  type WhatsAppDeliveryStatus,
  type WhatsAppTemplateCategory,
  type WhatsAppTemplateComponents,
  type WhatsAppTemplateContextSource,
} from "../lib/whatsapp-templates";
import { recordMetaGraphErrorIntoSnapshot } from "./meta-permissions.server";
import { listMessagingConsents, setMessagingConsentRecord } from "./meta-platform.server";
import { resolveAuthorizedMerchantWhatsAppCredentials } from "./merchant-whatsapp.server";
import { requireOrCheckPgTable } from "./postgres-db.server";
import {
  getPendingItemsForUser,
  getTenantChannels,
  getTenantCustomersWorkspace,
  getTenantFollowUpsWorkspace,
  getTenantOrdersWorkspace,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  updateTenantCustomersWorkspace,
  updateTenantFollowUpsWorkspace,
  updateTenantOrdersWorkspace,
  updateTenantPaymentsWorkspace,
  updateTenantSettingsWorkspace,
} from "./storefront-store.server";

function phoneTail10(raw?: string | null): string {
  const d = normalizeNigerianWhatsApp(raw || "") || (raw || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

function normalizeContactKeys(params: {
  phone?: string | undefined;
  contactKey?: string | undefined;
  customerName?: string | undefined;
  customerId?: string | undefined;
}): { primaryKey: string; matchSet: Set<string>; tail10: string } {
  const waDigits = normalizeNigerianWhatsApp(params.phone || params.contactKey || "");
  const tail = phoneTail10(params.phone || params.contactKey || "");
  const keys = [
    waDigits,
    tail,
    (params.phone || "").replace(/\D/g, ""),
    (params.contactKey || "").trim().toLowerCase(),
    normalizeNigerianWhatsApp(params.contactKey || ""),
    (params.customerId || "").trim().toLowerCase(),
  ].filter((x): x is string => Boolean(x));
  const primaryKey = waDigits || (params.contactKey || "").trim().toLowerCase();
  return { primaryKey, matchSet: new Set(keys), tail10: tail };
}

function parseMetaComponents(
  rawComponents?: Array<{
    type?: string;
    format?: string;
    text?: string;
    example?: {
      header_text?: string[];
      body_text?: string[][];
    };
    buttons?: Array<{
      type?: string;
      text?: string;
      url?: string;
      phone_number?: string;
      example?: string[];
    }>;
  }>,
): { bodyText: string; components: WhatsAppTemplateComponents } {
  const out: WhatsAppTemplateComponents = {};
  let bodyText = "";

  for (const comp of rawComponents ?? []) {
    const type = (comp.type || "").toUpperCase();
    if (type === "HEADER") {
      const rawFmt = (comp.format || "TEXT").toUpperCase();
      const format =
        rawFmt === "TEXT" || rawFmt === "IMAGE" || rawFmt === "VIDEO" || rawFmt === "DOCUMENT"
          ? rawFmt
          : "NONE";
      out.header = {
        format,
        ...(comp.text ? { text: comp.text.slice(0, 60) } : {}),
        ...(comp.example?.header_text?.[0] ? { example: comp.example.header_text[0] } : {}),
      };
    } else if (type === "BODY") {
      bodyText = (comp.text || "").slice(0, 1024);
      out.body = {
        text: bodyText,
        ...(comp.example?.body_text?.[0]
          ? { exampleValues: comp.example.body_text[0].slice(0, 20) }
          : {}),
      };
    } else if (type === "FOOTER" && comp.text) {
      out.footer = { text: comp.text.slice(0, 60) };
    } else if (type === "BUTTONS" && Array.isArray(comp.buttons)) {
      const mappedButtons: NonNullable<WhatsAppTemplateComponents["buttons"]> = [];
      for (const b of comp.buttons.slice(0, 3)) {
        const bType = (b.type || "").toUpperCase();
        if (bType === "URL" || bType === "QUICK_REPLY" || bType === "PHONE_NUMBER") {
          mappedButtons.push({
            type: bType,
            text: (b.text || "Open").slice(0, 25),
            ...(b.url ? { url: b.url.slice(0, 2000) } : {}),
            ...(b.phone_number ? { phoneNumber: b.phone_number.slice(0, 30) } : {}),
            ...(b.example?.[0] ? { exampleUrl: b.example[0].slice(0, 2000) } : {}),
          });
        }
      }
      if (mappedButtons.length > 0) out.buttons = mappedButtons;
    }
  }

  return { bodyText, components: out };
}

function buildCreatedTemplateComponents(
  input: CreateWhatsAppTemplateInput,
): WhatsAppTemplateComponents {
  return {
    ...(input.headerFormat === "TEXT" && input.headerText
      ? {
          header: {
            format: "TEXT" as const,
            text: input.headerText.trim(),
            ...(input.headerExample?.trim() ? { example: input.headerExample.trim() } : {}),
          },
        }
      : {}),
    body: {
      text: input.bodyText.trim(),
      ...(input.bodyExamples.length > 0 ? { exampleValues: input.bodyExamples } : {}),
    },
    ...(input.footerText?.trim() ? { footer: { text: input.footerText.trim() } } : {}),
    ...(input.buttons.length > 0 ? { buttons: input.buttons } : {}),
  };
}

function checkManagementScopeIfKnown(
  capabilitiesSnapshot?: { grantedScopes?: string[] } | undefined,
): { allowed: true } | { allowed: false; error: string; reconnectUrl: string } {
  if (
    capabilitiesSnapshot?.grantedScopes &&
    capabilitiesSnapshot.grantedScopes.length > 0 &&
    !capabilitiesSnapshot.grantedScopes.includes("whatsapp_business_management")
  ) {
    return {
      allowed: false,
      error:
        "Missing Meta permission whatsapp_business_management. Reconnect WhatsApp in Settings → Channels to manage templates.",
      reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_connect", "wa_messaging"]),
    };
  }
  return { allowed: true };
}

export async function syncMerchantWhatsAppTemplates(userId: string): Promise<{
  ok: boolean;
  httpStatus: number;
  templates: WhatsAppTemplateItem[];
  syncedFromMeta: boolean;
  code?: string | undefined;
  error?: string | undefined;
  message: string;
}> {
  const curCh = await getTenantChannels(userId);
  const currentSettings = await getTenantSettingsWorkspace(userId);
  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
    channels: curCh,
    requireMessagingCapability: false,
  });

  if (!credRes.ok) {
    return {
      ok: !credRes.blocked,
      httpStatus: credRes.blocked ? 403 : 200,
      templates: currentSettings.templates,
      syncedFromMeta: false,
      code: credRes.code,
      ...(credRes.blocked ? { error: credRes.error } : {}),
      message: credRes.error,
    };
  }

  const scopeCheck = checkManagementScopeIfKnown(credRes.credentials.capabilitiesSnapshot);
  if (!scopeCheck.allowed) {
    return {
      ok: false,
      httpStatus: 403,
      templates: currentSettings.templates,
      syncedFromMeta: false,
      code: "meta_permission_missing",
      error: scopeCheck.error,
      message: scopeCheck.error,
    };
  }

  const {
    accessToken: token,
    phoneNumberId: phoneId,
    wabaId: expectedWabaId,
  } = credRes.credentials;

  try {
    const phoneMetaRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneId)}?fields=whatsapp_business_account`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const phoneMetaJson = (await phoneMetaRes.json()) as {
      whatsapp_business_account?: { id?: string };
      error?: { message?: string; code?: number; error_subcode?: number };
    };
    const phoneMetaErrMsg = String(phoneMetaJson.error?.message || "").toLowerCase();
    const isNonexistingWabaField =
      (!phoneMetaRes.ok || Boolean(phoneMetaJson.error)) &&
      (phoneMetaJson.error?.code === 100 ||
        phoneMetaErrMsg.includes("(#100)") ||
        phoneMetaErrMsg.includes("nonexisting field")) &&
      phoneMetaErrMsg.includes("whatsapp_business_account");

    if ((!phoneMetaRes.ok || phoneMetaJson.error) && !isNonexistingWabaField) {
      if (phoneMetaJson.error) {
        await recordMetaGraphErrorIntoSnapshot({
          userId,
          channel: "whatsapp",
          error: phoneMetaJson.error,
        });
      }
      const msg = redactSensitiveDiagnosticText(
        phoneMetaJson.error?.message ||
          "Meta rejected your WhatsApp credentials during template sync.",
      );
      return {
        ok: false,
        httpStatus: 200,
        templates: currentSettings.templates,
        syncedFromMeta: false,
        message: msg,
      };
    }

    let remoteWabaId = phoneMetaJson.whatsapp_business_account?.id?.trim() ?? "";
    if (!remoteWabaId && isNonexistingWabaField) {
      const { resolveWhatsAppWabaIdFromGraph } = await import("./merchant-whatsapp.server");
      const resolved = await resolveWhatsAppWabaIdFromGraph({
        accessToken: token,
        phoneNumberId: phoneId,
        expectedWabaId,
        apiVersion: META_GRAPH_API_VERSION,
      }).catch(() => ({ wabaId: null }));
      if (resolved.wabaId) remoteWabaId = resolved.wabaId;
    }
    if (remoteWabaId && remoteWabaId !== expectedWabaId) {
      const msg = `Phone Number ID ${phoneId} belongs to WABA ${remoteWabaId}, not ${expectedWabaId}. Reconnect WhatsApp in Settings → Channels.`;
      return {
        ok: false,
        httpStatus: 403,
        templates: currentSettings.templates,
        syncedFromMeta: false,
        code: "wa_credential_set_mismatch",
        error: msg,
        message: msg,
      };
    }

    const wabaId = remoteWabaId || expectedWabaId;
    const nowIso = new Date().toISOString();
    const collected: WhatsAppTemplateItem[] = [];
    let nextUrl: string | null =
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates?fields=id,name,language,category,status,components,rejected_reason,quality_score&limit=100`;

    for (let page = 0; page < 5 && nextUrl; page++) {
      const tplRes = await fetch(nextUrl, { headers: { Authorization: `Bearer ${token}` } });
      if (!tplRes.ok) {
        const errJson = (await tplRes.json().catch(() => ({}))) as {
          error?: { message?: string; code?: number; error_subcode?: number };
        };
        if (errJson.error) {
          await recordMetaGraphErrorIntoSnapshot({
            userId,
            channel: "whatsapp",
            error: errJson.error,
          });
        }
        return {
          ok: false,
          httpStatus: 200,
          templates: currentSettings.templates,
          syncedFromMeta: false,
          message: redactSensitiveDiagnosticText(
            errJson.error?.message ||
              "Meta template API returned an authorization notice; kept local templates.",
          ),
        };
      }

      const tplJson = (await tplRes.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          category?: string;
          language?: string;
          status?: string;
          rejected_reason?: string;
          quality_score?: { score?: string } | string;
          components?: Parameters<typeof parseMetaComponents>[0];
        }>;
        paging?: { next?: string };
      };

      for (const item of tplJson.data ?? []) {
        const parsedComps = parseMetaComponents(item.components);
        const bodyText =
          parsedComps.bodyText ||
          item.components
            ?.map((c) => c.text)
            .filter(Boolean)
            .join("\n") ||
          "Template body";
        const cat: WhatsAppTemplateCategory =
          item.category === "MARKETING"
            ? "MARKETING"
            : item.category === "AUTHENTICATION"
              ? "AUTHENTICATION"
              : "UTILITY";
        const qualityRaw =
          typeof item.quality_score === "string" ? item.quality_score : item.quality_score?.score;

        collected.push({
          id: item.id || `meta_${item.name || "tpl"}_${item.language || "en"}`,
          metaTemplateId: item.id || undefined,
          name: item.name || "whatsapp_template",
          category: cat,
          language: item.language || "en",
          status: mapMetaTemplateStatus(item.status),
          body: bodyText.slice(0, 1024),
          ...(item.rejected_reason && item.rejected_reason !== "NONE"
            ? { rejectionReason: item.rejected_reason.slice(0, 500) }
            : {}),
          ...(qualityRaw ? { qualityScore: qualityRaw.slice(0, 40) } : {}),
          wabaId,
          lastSyncedAt: nowIso,
          components: parsedComps.components,
          updatedAt: nowIso,
        });
      }

      nextUrl = tplJson.paging?.next ?? null;
    }

    const updated = await updateTenantSettingsWorkspace(userId, (cur) => ({
      ...cur,
      templates: collected,
    }));

    return {
      ok: true,
      httpStatus: 200,
      templates: updated.templates,
      syncedFromMeta: true,
      message:
        collected.length > 0
          ? `Synced ${collected.length} WhatsApp template${collected.length === 1 ? "" : "s"} from WABA ${wabaId}.`
          : `Connected to WABA ${wabaId}; no message templates found yet.`,
    };
  } catch {
    return {
      ok: false,
      httpStatus: 200,
      templates: currentSettings.templates,
      syncedFromMeta: false,
      message: "Could not reach Meta template API right now.",
    };
  }
}

export async function createMerchantWhatsAppTemplate(
  userId: string,
  rawInput: unknown,
): Promise<{
  ok: boolean;
  httpStatus: number;
  template?: WhatsAppTemplateItem | undefined;
  templates?: WhatsAppTemplateItem[] | undefined;
  code?: string | undefined;
  error?: string | undefined;
}> {
  const schemaParsed = CreateWhatsAppTemplateInputSchema.safeParse(rawInput);
  if (!schemaParsed.success) {
    return {
      ok: false,
      httpStatus: 400,
      code: "validation_failed",
      error: schemaParsed.error.issues[0]?.message || "Invalid WhatsApp template specification.",
    };
  }
  const input = schemaParsed.data;
  const validated = validateWhatsAppTemplateCreateInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      httpStatus: 400,
      code: "validation_failed",
      error: validated.error,
    };
  }
  const lintResult = lintMetaTemplateDraft({
    platform: "whatsapp",
    name: input.name,
    category: input.category,
    bodyText: input.bodyText,
    exampleValues: input.bodyExamples,
    headerText: input.headerFormat === "TEXT" ? input.headerText : undefined,
    footerText: input.footerText,
    buttons: input.buttons,
  });
  if (!lintResult.canSubmit) {
    const firstError = lintResult.issues.find((i) => i.severity === "error");
    return {
      ok: false,
      httpStatus: 400,
      code: "validation_failed",
      error: firstError
        ? `${firstError.message} ${firstError.suggestion}`
        : "Template formatting violates Meta review rules.",
    };
  }

  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
    requireMessagingCapability: false,
  });
  if (!credRes.ok) {
    return {
      ok: false,
      httpStatus: credRes.blocked ? 403 : 400,
      code: credRes.code,
      error: credRes.error,
    };
  }

  const scopeCheck = checkManagementScopeIfKnown(credRes.credentials.capabilitiesSnapshot);
  if (!scopeCheck.allowed) {
    return {
      ok: false,
      httpStatus: 403,
      code: "meta_permission_missing",
      error: scopeCheck.error,
    };
  }

  const { accessToken: token, wabaId } = credRes.credentials;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: input.name,
          language: input.language,
          category: input.category,
          components: validated.metaComponents,
        }),
      },
    );

    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      status?: string;
      category?: string;
      error?: { message?: string; error_user_msg?: string; code?: number; error_subcode?: number };
    };

    if (!res.ok || json.error || !json.id) {
      if (json.error) {
        await recordMetaGraphErrorIntoSnapshot({
          userId,
          channel: "whatsapp",
          error: json.error,
        });
      }
      const classified = json.error ? classifyMetaGraphError(json.error) : null;
      return {
        ok: false,
        httpStatus: res.status === 401 || res.status === 403 ? 403 : 400,
        code: classified?.isPermissionError ? "meta_permission_missing" : "meta_template_rejected",
        error: redactSensitiveDiagnosticText(
          json.error?.error_user_msg ||
            json.error?.message ||
            `Meta rejected template creation (HTTP ${res.status}).`,
        ),
      };
    }

    const nowIso = new Date().toISOString();
    const mappedStatus = mapMetaTemplateStatus(json.status || "PENDING");
    const created: WhatsAppTemplateItem = {
      id: json.id,
      metaTemplateId: json.id,
      name: input.name,
      category:
        json.category === "MARKETING" || json.category === "AUTHENTICATION"
          ? json.category
          : input.category,
      language: input.language,
      status: mappedStatus,
      body: input.bodyText.trim(),
      wabaId,
      lastSyncedAt: nowIso,
      components: buildCreatedTemplateComponents(input),
      updatedAt: nowIso,
    };

    const updated = await updateTenantSettingsWorkspace(userId, (cur) => ({
      ...cur,
      templates: [
        created,
        ...cur.templates.filter(
          (t) => !(t.name === created.name && t.language === created.language),
        ),
      ].slice(0, 250),
    }));

    return {
      ok: true,
      httpStatus: 201,
      template: created,
      templates: updated.templates,
    };
  } catch {
    return {
      ok: false,
      httpStatus: 502,
      code: "meta_graph_unreachable",
      error: "Could not reach Meta WhatsApp template API to submit template for review.",
    };
  }
}

export async function deleteMerchantWhatsAppTemplate(
  userId: string,
  params: { id: string },
): Promise<{
  ok: boolean;
  httpStatus: number;
  deletedId?: string | undefined;
  deletedName?: string | undefined;
  deletedFromMeta?: boolean | undefined;
  templates?: WhatsAppTemplateItem[] | undefined;
  code?: string | undefined;
  error?: string | undefined;
  message?: string | undefined;
}> {
  const targetId = params.id.trim();
  if (!targetId) {
    return {
      ok: false,
      httpStatus: 400,
      code: "validation_failed",
      error: "Template ID is required.",
    };
  }

  // Enforce tenant ownership: only delete a template present in this merchant's synced list
  const currentSettings = await getTenantSettingsWorkspace(userId);
  const target = currentSettings.templates.find(
    (t) => t.id === targetId || (t.metaTemplateId && t.metaTemplateId === targetId),
  );
  if (!target) {
    return {
      ok: false,
      httpStatus: 404,
      code: "WHATSAPP_TEMPLATE_NOT_FOUND",
      error: "Template not found in your synced list. Tap Sync from WABA and try again.",
    };
  }

  let deletedFromMeta = false;
  if (target.metaTemplateId) {
    const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
      requireMessagingCapability: false,
    });
    if (!credRes.ok) {
      return {
        ok: false,
        httpStatus: credRes.blocked ? 403 : 400,
        code: credRes.code,
        error: credRes.error,
      };
    }

    const scopeCheck = checkManagementScopeIfKnown(credRes.credentials.capabilitiesSnapshot);
    if (!scopeCheck.allowed) {
      return {
        ok: false,
        httpStatus: 403,
        code: "meta_permission_missing",
        error: scopeCheck.error,
      };
    }

    const { accessToken: token, wabaId } = credRes.credentials;
    const query = new URLSearchParams({
      name: target.name,
      hsm_id: target.metaTemplateId,
    });
    try {
      const res = await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates?${query.toString()}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: {
          message?: string;
          error_user_msg?: string;
          code?: number;
          error_subcode?: number;
        };
      };

      if (!res.ok || json.error || json.success === false) {
        const errMsgRaw = String(json.error?.error_user_msg || json.error?.message || "");
        const isAlreadyMissing =
          json.error?.error_subcode === 2388001 ||
          /not\s*found|does\s*not\s*exist|no\s+template|already\s+deleted|cannot\s+find|message\s+template\s+not\s+found/i.test(
            errMsgRaw,
          );
        if (!isAlreadyMissing) {
          if (json.error) {
            await recordMetaGraphErrorIntoSnapshot({
              userId,
              channel: "whatsapp",
              error: json.error,
            });
          }
          const classified = json.error ? classifyMetaGraphError(json.error) : null;
          return {
            ok: false,
            httpStatus: res.status === 401 || res.status === 403 ? 403 : 400,
            code: classified?.isPermissionError
              ? "meta_permission_missing"
              : "meta_template_delete_failed",
            error: redactSensitiveDiagnosticText(
              errMsgRaw || `Meta could not delete template "${target.name}" (HTTP ${res.status}).`,
            ),
          };
        }
      } else {
        deletedFromMeta = true;
      }
    } catch {
      return {
        ok: false,
        httpStatus: 502,
        code: "meta_graph_unreachable",
        error: "Could not reach Meta WhatsApp template API to delete this template.",
      };
    }
  }

  const updated = await updateTenantSettingsWorkspace(userId, (cur) => ({
    ...cur,
    templates: cur.templates.filter(
      (t) =>
        t.id !== target.id &&
        !(target.metaTemplateId && t.metaTemplateId === target.metaTemplateId),
    ),
  }));

  return {
    ok: true,
    httpStatus: 200,
    deletedId: target.id,
    deletedName: target.name,
    deletedFromMeta,
    templates: updated.templates,
    message: deletedFromMeta
      ? `Deleted "${target.name}" from Meta and Selliboo.`
      : `Removed "${target.name}" from Selliboo.`,
  };
}


export async function checkWhatsAppConsentEligibility(params: {
  userId: string;
  customerPhone?: string | undefined;
  customerName?: string | undefined;
  customerId?: string | undefined;
  category: WhatsAppTemplateCategory;
}): Promise<
  | { allowed: true; matchedContactKey: string }
  | {
      allowed: false;
      code:
        | "WHATSAPP_CONSENT_WITHDRAWN"
        | "WHATSAPP_OPT_IN_REQUIRED"
        | "WHATSAPP_MARKETING_OPT_IN_REQUIRED";
      error: string;
    }
> {
  const { primaryKey, matchSet, tail10 } = normalizeContactKeys({
    phone: params.customerPhone,
    customerName: params.customerName,
    customerId: params.customerId,
  });

  const [settings, consents, customersWs] = await Promise.all([
    getTenantSettingsWorkspace(params.userId),
    listMessagingConsents(params.userId),
    getTenantCustomersWorkspace(params.userId),
  ]);

  // 1. Suppressed contacts list in Privacy Governance
  const suppressed = settings.privacy.suppressedContacts.some((s) => {
    const raw = s.contact.trim().toLowerCase();
    const sTail = phoneTail10(s.contact);
    return (tail10 && sTail === tail10) || (raw && matchSet.has(raw));
  });
  if (suppressed) {
    return {
      allowed: false,
      code: "WHATSAPP_CONSENT_WITHDRAWN",
      error: "Customer has withdrawn WhatsApp consent (suppressed contact).",
    };
  }

  // 2. Customer profile opt-out
  const custProfile = params.customerId ? customersWs.profiles[params.customerId] : undefined;
  if (custProfile?.optedOut) {
    return {
      allowed: false,
      code: "WHATSAPP_CONSENT_WITHDRAWN",
      error: `Customer opted out (${custProfile.optOutReason || "STOP"}).`,
    };
  }

  // 3. WhatsApp consent records in meta_consent_records
  const waConsents = consents.filter((c) => {
    if (c.channel !== "whatsapp") return false;
    const ck = c.contactKey.trim().toLowerCase();
    const ckTail = phoneTail10(ck);
    return (tail10 && ckTail === tail10) || matchSet.has(ck);
  });

  const explicitWithdrawal = waConsents.find((c) => !c.granted || Boolean(c.optedOutAt));
  if (explicitWithdrawal) {
    return {
      allowed: false,
      code: "WHATSAPP_CONSENT_WITHDRAWN",
      error: "Customer has opted out or withdrawn WhatsApp consent.",
    };
  }

  // Also consult scheduler_customer_consents when PG + customerId are present
  let pgSchedulerConsentGranted = false;
  if (params.customerId) {
    const schedDb = await requireOrCheckPgTable("scheduler_customer_consents").catch(() => null);
    if (schedDb) {
      const { data } = await schedDb
        .from("scheduler_customer_consents")
        .select("granted")
        .eq("user_id", params.userId)
        .eq("customer_id", params.customerId)
        .eq("platform", "whatsapp")
        .maybeSingle();
      if (data && data.granted === false) {
        return {
          allowed: false,
          code: "WHATSAPP_CONSENT_WITHDRAWN",
          error: "Customer consent was revoked in scheduler consent registry.",
        };
      }
      if (data?.granted === true) pgSchedulerConsentGranted = true;
    }
  }

  if (params.category === "MARKETING") {
    const hasMarketingOptIn = waConsents.some(
      (c) => c.purpose === "marketing" && c.granted && !c.optedOutAt,
    );
    if (!hasMarketingOptIn) {
      return {
        allowed: false,
        code: "WHATSAPP_MARKETING_OPT_IN_REQUIRED",
        error:
          "Customer has not opted into WhatsApp marketing messages. Record Marketing opt-in consent first.",
      };
    }
    return { allowed: true, matchedContactKey: primaryKey };
  }

  // UTILITY / AUTHENTICATION requires non-withdrawn transactional/utility or marketing consent (or PG scheduler consent)
  const hasUtilityOptIn =
    pgSchedulerConsentGranted ||
    waConsents.some(
      (c) =>
        (c.purpose === "transactional_utility" || c.purpose === "marketing") &&
        c.granted &&
        !c.optedOutAt,
    );
  if (!hasUtilityOptIn) {
    return {
      allowed: false,
      code: "WHATSAPP_OPT_IN_REQUIRED",
      error: "Record customer WhatsApp opt-in consent before sending template notifications.",
    };
  }

  return { allowed: true, matchedContactKey: primaryKey };
}

export async function recordWhatsAppConsent(params: {
  userId: string;
  contactKey: string;
  customerPhone?: string | undefined;
  customerId?: string | undefined;
  purpose: "transactional_utility" | "marketing";
  granted: boolean;
  source: string;
  reason?: string | undefined;
}) {
  const cleanPhone = normalizeNigerianWhatsApp(params.customerPhone || params.contactKey);
  const canonicalKey = cleanPhone || params.contactKey.trim().toLowerCase();
  const record = await setMessagingConsentRecord({
    userId: params.userId,
    channel: "whatsapp",
    contactKey: canonicalKey,
    purpose: params.purpose,
    source: params.source,
    granted: params.granted,
  });

  const tail = phoneTail10(canonicalKey);
  const nowIso = new Date().toISOString();

  await updateTenantSettingsWorkspace(params.userId, (cur) => {
    const existing = cur.privacy.suppressedContacts;
    const matchesTarget = (c: { contact: string }) => {
      const sTail = phoneTail10(c.contact);
      return (
        (tail && sTail === tail) || c.contact.trim().toLowerCase() === canonicalKey.toLowerCase()
      );
    };
    const nextSuppressed = params.granted
      ? existing.filter((c) => !matchesTarget(c))
      : existing.some(matchesTarget)
        ? existing
        : [
            {
              id: `sup_${crypto.randomUUID().slice(0, 10)}`,
              contact: canonicalKey,
              reason: params.reason || `Consent withdrawn (${params.source})`,
              createdAt: nowIso,
            },
            ...existing,
          ].slice(0, 200);

    return {
      ...cur,
      privacy: {
        ...cur.privacy,
        suppressedContacts: nextSuppressed,
      },
    };
  });

  if (params.customerId) {
    await updateTenantCustomersWorkspace(params.userId, (cur) => {
      const existing = cur.profiles[params.customerId!];
      if (!existing && params.granted) return cur;
      return {
        ...cur,
        profiles: {
          ...cur.profiles,
          [params.customerId!]: {
            ...(existing ?? {
              customerId: params.customerId!,
              email: "",
              preferences: {
                preferredChannel: "WhatsApp" as const,
                deliveryArea: "",
                deliveryAddress: "",
                favoriteItems: "",
                paymentPreference: "Paystack link" as const,
                language: "English",
              },
              feedbacks: [],
            }),
            optedOut: !params.granted,
            optOutReason: !params.granted ? params.reason || params.source : "",
            ...(!params.granted ? { optedOutAt: nowIso } : {}),
            optOutSource: params.source.includes("keyword")
              ? ("customer_keyword" as const)
              : ("seller" as const),
            updatedAt: nowIso,
          },
        },
      };
    });

    const schedDb = await requireOrCheckPgTable("scheduler_customer_consents").catch(() => null);
    if (schedDb) {
      await schedDb.from("scheduler_customer_consents").upsert(
        {
          user_id: params.userId,
          customer_id: params.customerId,
          platform: "whatsapp",
          granted: params.granted,
          source: params.source,
          updated_at: nowIso,
        },
        { onConflict: "user_id,customer_id,platform" },
      );
    }
  }

  return record;
}

export async function resolveLatestWhatsAppInboundAt(params: {
  userId: string;
  db?: SupabaseClient<Database> | null | undefined;
  conversationId?: string | undefined;
  customerPhone?: string | undefined;
  customerName?: string | undefined;
}): Promise<string | null> {
  const candidates: number[] = [];
  const targetTail = phoneTail10(params.customerPhone);
  const cleanName = (params.customerName || "").trim().toLowerCase();

  // 1. Authoritative pending WhatsApp inquiries (mirrors all real webhook messages & tests)
  const pending = await getPendingItemsForUser(params.userId).catch(() => null);
  if (pending?.inquiries) {
    for (const inq of pending.inquiries) {
      if (inq.channel !== "WhatsApp") continue;
      const inqTail = phoneTail10(inq.customerPhone);
      const matchesConvo = Boolean(
        params.conversationId && inq.conversationId === params.conversationId,
      );
      const matchesPhone = Boolean(targetTail && inqTail && inqTail === targetTail);
      const matchesNameOnly = Boolean(
        !targetTail &&
        !params.conversationId &&
        cleanName &&
        inq.customerName.trim().toLowerCase() === cleanName,
      );
      if (matchesConvo || matchesPhone || matchesNameOnly) {
        const ms = Date.parse(inq.createdAt);
        if (Number.isFinite(ms)) candidates.push(ms);
      }
    }
  }

  // 2. Supabase inbound customer messages in Inbox database
  if (params.db) {
    try {
      let convoIds: string[] = [];
      if (params.conversationId) {
        convoIds = [params.conversationId];
      } else if (cleanName) {
        const { data: convos } = await params.db
          .from("conversations")
          .select("id")
          .eq("user_id", params.userId)
          .eq("channel", "WhatsApp")
          .ilike("customer_name", cleanName)
          .limit(3);
        convoIds = (convos ?? []).map((c) => c.id);
      }

      if (convoIds.length > 0) {
        const { data: msgs } = await params.db
          .from("messages")
          .select("created_at")
          .eq("user_id", params.userId)
          .eq("sender", "customer")
          .in("conversation_id", convoIds)
          .order("created_at", { ascending: false })
          .limit(1);
        const latest = msgs?.[0]?.created_at;
        if (latest) {
          const ms = Date.parse(latest);
          if (Number.isFinite(ms)) candidates.push(ms);
        }
      }
    } catch {
      // Non-fatal if conversations/messages unavailable in mocked unit environments
    }
  }

  if (candidates.length === 0) return null;
  const maxMs = Math.max(...candidates);
  return new Date(maxMs).toISOString();
}

export async function enforceWhatsApp24hWindowForText(params: {
  userId: string;
  db?: SupabaseClient<Database> | null | undefined;
  conversationId?: string | undefined;
  customerPhone?: string | undefined;
  customerName?: string | undefined;
}): Promise<
  | { ok: true; window: ReturnType<typeof evaluateWhatsApp24hWindow> }
  | {
      ok: false;
      httpStatus: 409;
      code: "WHATSAPP_24H_WINDOW_CLOSED";
      error: string;
      window: ReturnType<typeof evaluateWhatsApp24hWindow>;
    }
> {
  const lastInboundAt = await resolveLatestWhatsAppInboundAt({
    userId: params.userId,
    db: params.db,
    conversationId: params.conversationId,
    customerPhone: params.customerPhone,
    customerName: params.customerName,
  });
  const win = evaluateWhatsApp24hWindow(lastInboundAt);
  if (!win.windowOpen) {
    return {
      ok: false,
      httpStatus: 409,
      code: "WHATSAPP_24H_WINDOW_CLOSED",
      error: lastInboundAt
        ? "WhatsApp 24-hour customer-service window has closed for this customer. Send an approved WhatsApp template instead."
        : "Customer has not messaged within the last 24 hours. Ordinary text messages are blocked — send an approved WhatsApp template instead.",
      window: win,
    };
  }
  return { ok: true, window: win };
}

export interface SendMerchantWhatsAppTemplateParams {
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
  contextPurpose?:
    "general" | "order_update" | "payment_nudge" | "payment_receipt" | "follow_up" | undefined;
  idempotencyKey?: string | undefined;
  db?: SupabaseClient<Database> | null | undefined;
}

export async function sendMerchantWhatsAppTemplate(
  userId: string,
  params: SendMerchantWhatsAppTemplateParams,
): Promise<{
  ok: boolean;
  httpStatus: number;
  code?: string | undefined;
  error?: string | undefined;
  wabaMessageId?: string | undefined;
  dispatch?: WhatsAppTemplateDispatchRecord | undefined;
  rendered?: ReturnType<typeof renderWhatsAppTemplatePreview> | undefined;
  missingPermissions?: string[] | undefined;
  declinedPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
}> {
  // 1. Validate merchant-owned WhatsApp Cloud API credentials + messaging capability
  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
    requireMessagingCapability: true,
  });
  if (!credRes.ok) {
    return {
      ok: false,
      httpStatus: credRes.blocked ? 403 : 400,
      code: credRes.code,
      error: credRes.error,
      missingPermissions: credRes.missingPermissions,
      declinedPermissions: credRes.declinedPermissions,
      reconnectUrl: credRes.reconnectUrl,
    };
  }

  // 2. Validate recipient phone number
  const waDigits = normalizeNigerianWhatsApp(params.recipientPhone || "");
  if (!waDigits || waDigits.length < 7) {
    return {
      ok: false,
      httpStatus: 400,
      code: "WHATSAPP_INVALID_RECIPIENT",
      error: "A valid customer WhatsApp phone number is required to send a template.",
    };
  }

  // 3. Locate template & verify approved status + exact approved locale
  const settings = await getTenantSettingsWorkspace(userId);
  const template = settings.templates.find((t) => {
    if (params.templateId && t.id === params.templateId) return true;
    if (params.templateName && t.name === params.templateName) {
      return !params.language || t.language === params.language;
    }
    return false;
  });
  if (!template) {
    return {
      ok: false,
      httpStatus: 404,
      code: "WHATSAPP_TEMPLATE_NOT_FOUND",
      error:
        "Selected WhatsApp template was not found. Sync templates from your WABA in Settings → Templates.",
    };
  }

  if (template.status !== "approved") {
    return {
      ok: false,
      httpStatus: 409,
      code: "WHATSAPP_TEMPLATE_NOT_APPROVED",
      error: `Template "${template.name}" (${template.language}) is currently "${template.status}" and cannot be sent via Cloud API. Only approved templates are permitted.`,
    };
  }

  if (params.language && params.language.trim() !== template.language.trim()) {
    return {
      ok: false,
      httpStatus: 400,
      code: "WHATSAPP_TEMPLATE_LOCALE_MISMATCH",
      error: `Template "${template.name}" is approved for exact locale "${template.language}", not "${params.language}".`,
    };
  }

  // 4. Enforce appropriate template category for transactional contexts
  if (
    template.category === "MARKETING" &&
    (params.contextPurpose === "order_update" ||
      params.contextPurpose === "payment_nudge" ||
      params.contextPurpose === "payment_receipt")
  ) {
    return {
      ok: false,
      httpStatus: 400,
      code: "WHATSAPP_TEMPLATE_CATEGORY_MISMATCH",
      error:
        "Use an approved UTILITY template for transactional order updates and payment receipts, not a MARKETING template.",
    };
  }

  // 5. Validate and resolve all required template parameters
  const varCheck = validateWhatsAppTemplateVariables(template, params.variables);
  if (!varCheck.valid) {
    return {
      ok: false,
      httpStatus: 400,
      code: "WHATSAPP_TEMPLATE_VARIABLES_INVALID",
      error: varCheck.errors[0] || "Fill in all required template variables before sending.",
    };
  }

  // 6. Enforce customer consent eligibility & withdrawal/opt-out rules
  const consentCheck = await checkWhatsAppConsentEligibility({
    userId,
    customerPhone: waDigits,
    customerName: params.customerName,
    customerId: params.customerId,
    category: template.category,
  });
  if (!consentCheck.allowed) {
    return {
      ok: false,
      httpStatus: 403,
      code: consentCheck.code,
      error: consentCheck.error,
    };
  }

  // 7. Duplicate-notification protection
  const contentHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        waDigits,
        templateId: template.id,
        name: template.name,
        language: template.language,
        vars: varCheck.resolved,
        orderId: params.orderId || "",
        paymentKey: params.paymentKey || "",
        followUpId: params.followUpId || "",
      }),
    )
    .digest("hex")
    .slice(0, 20);
  const derivedKey =
    params.idempotencyKey?.trim() ||
    `${params.contextSource}:${params.paymentKey || params.orderId || params.followUpId || waDigits}:${template.name}:${template.language}:${contentHash}`;

  const existingDispatches = settings.whatsappDispatches ?? [];
  const dupWindowMs = 15 * 60_000;
  const nowMs = Date.now();
  const duplicate = existingDispatches.find((d) => {
    if (d.status === "failed") return false;
    if (d.idempotencyKey === derivedKey) return true;
    const sameContent =
      d.waDigits === waDigits &&
      d.templateName === template.name &&
      d.language === template.language &&
      Date.parse(d.createdAt) >= nowMs - dupWindowMs;
    if (!sameContent) return false;
    return d.renderedBody === renderWhatsAppTemplatePreview(template, varCheck.resolved).body;
  });
  if (duplicate) {
    return {
      ok: false,
      httpStatus: 409,
      code: "WHATSAPP_DUPLICATE_NOTIFICATION",
      error: `Duplicate notification blocked: "${template.name}" was already sent to this recipient (${duplicate.status}).`,
      dispatch: duplicate,
    };
  }

  // 8. Build Cloud API payload and dispatch strictly with merchant credentials (ZERO plain-text fallback)
  const sendComponents = buildMetaTemplateSendComponents(template, varCheck.resolved);
  const rendered = renderWhatsAppTemplatePreview(template, varCheck.resolved);
  const { accessToken, phoneNumberId } = credRes.credentials;
  const nowIso = new Date().toISOString();
  const dispatchId = `watpl_${crypto.randomUUID().slice(0, 12)}`;

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: waDigits,
    type: "template",
    template: {
      name: template.name,
      language: { code: template.language },
      ...(sendComponents.length > 0 ? { components: sendComponents } : {}),
    },
  };

  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );

    const json = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string; message_status?: string }>;
      error?: {
        code?: number;
        error_subcode?: number;
        message?: string;
        error_user_msg?: string;
      };
    };

    const wabaMessageId = json.messages?.[0]?.id?.trim() || undefined;
    if (!res.ok || json.error || !wabaMessageId) {
      if (json.error) {
        await recordMetaGraphErrorIntoSnapshot({
          userId,
          channel: "whatsapp",
          error: json.error,
        });
      }
      const errMsg = redactSensitiveDiagnosticText(
        json.error?.error_user_msg ||
          json.error?.message ||
          `Meta WhatsApp Cloud API rejected template "${template.name}" (HTTP ${res.status}).`,
      );
      const failedRecord: WhatsAppTemplateDispatchRecord = {
        id: dispatchId,
        idempotencyKey: derivedKey,
        recipientPhone: params.recipientPhone,
        waDigits,
        customerName: params.customerName,
        ...(params.customerIdentityId ? { customerIdentityId: params.customerIdentityId } : {}),
        ...(params.conversationId ? { conversationId: params.conversationId } : {}),
        ...(params.orderId ? { orderId: params.orderId } : {}),
        ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
        ...(params.paymentKey ? { paymentKey: params.paymentKey } : {}),
        ...(params.followUpId ? { followUpId: params.followUpId } : {}),
        templateId: template.id,
        templateName: template.name,
        language: template.language,
        category: template.category,
        ...(rendered.header ? { renderedHeader: rendered.header.slice(0, 200) } : {}),
        renderedBody: rendered.body.slice(0, 2000),
        ...(rendered.footer ? { renderedFooter: rendered.footer.slice(0, 200) } : {}),
        contextSource: params.contextSource,
        status: "failed",
        statusUpdatedAt: nowIso,
        ...(json.error?.code ? { errorCode: String(json.error.code) } : {}),
        errorMessage: errMsg.slice(0, 400),
        createdAt: nowIso,
      };
      await updateTenantSettingsWorkspace(userId, (cur) => ({
        ...cur,
        whatsappDispatches: [failedRecord, ...(cur.whatsappDispatches ?? [])].slice(0, 500),
      }));

      const classified = json.error ? classifyMetaGraphError(json.error) : null;
      return {
        ok: false,
        httpStatus: res.status === 401 || res.status === 403 ? 403 : 502,
        code: classified?.isPermissionError
          ? "meta_permission_missing"
          : "WHATSAPP_TEMPLATE_DISPATCH_FAILED",
        error: errMsg,
        dispatch: failedRecord,
        ...(classified?.isPermissionError
          ? {
              missingPermissions: classified.missingPermissions,
              reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
            }
          : {}),
      };
    }

    const acceptedRecord: WhatsAppTemplateDispatchRecord = {
      id: dispatchId,
      idempotencyKey: derivedKey,
      wabaMessageId,
      recipientPhone: params.recipientPhone,
      waDigits,
      customerName: params.customerName,
      ...(params.customerIdentityId ? { customerIdentityId: params.customerIdentityId } : {}),
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.orderId ? { orderId: params.orderId } : {}),
      ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
      ...(params.paymentKey ? { paymentKey: params.paymentKey } : {}),
      ...(params.followUpId ? { followUpId: params.followUpId } : {}),
      templateId: template.id,
      templateName: template.name,
      language: template.language,
      category: template.category,
      ...(rendered.header ? { renderedHeader: rendered.header.slice(0, 200) } : {}),
      renderedBody: rendered.body.slice(0, 2000),
      ...(rendered.footer ? { renderedFooter: rendered.footer.slice(0, 200) } : {}),
      contextSource: params.contextSource,
      status: "accepted",
      statusUpdatedAt: nowIso,
      createdAt: nowIso,
    };

    await updateTenantSettingsWorkspace(userId, (cur) => ({
      ...cur,
      whatsappDispatches: [acceptedRecord, ...(cur.whatsappDispatches ?? [])].slice(0, 500),
    }));

    // Update linked payment / order / follow-up records & mirror into Inbox
    if (params.paymentKey) {
      await updateTenantPaymentsWorkspace(userId, (cur) => {
        const existing = cur.transactions[params.paymentKey!];
        if (!existing) return cur;
        const isReceipt =
          params.contextPurpose === "payment_receipt" || params.contextSource === "auto_receipt";
        return {
          ...cur,
          transactions: {
            ...cur.transactions,
            [params.paymentKey!]: {
              ...existing,
              lastTemplateDispatchId: dispatchId,
              lastDeliveryStatus: "accepted",
              ...(isReceipt
                ? {
                    receiptSent: true,
                    receiptSentAt: nowIso,
                    receiptMessage: rendered.fullText,
                    receiptChannel: "WhatsApp template",
                  }
                : {
                    nudgeDraft: rendered.fullText,
                    lastNudgeAt: nowIso,
                  }),
              updatedAt: nowIso,
            },
          },
        };
      });
    }

    const orderKey =
      params.orderId || (params.paymentKey?.startsWith("ord:") ? params.paymentKey : undefined);
    if (orderKey) {
      await updateTenantOrdersWorkspace(userId, (cur) => {
        const ordRec = cur.records[orderKey];
        if (!ordRec) return cur;
        return {
          ...cur,
          records: {
            ...cur.records,
            [orderKey]: {
              ...ordRec,
              lastTemplateDispatchId: dispatchId,
              lastDeliveryStatus: "accepted",
              lastReminderAt: nowIso,
              timeline: [
                {
                  id: `tl_${crypto.randomUUID().slice(0, 10)}`,
                  at: nowIso,
                  type: "follow_up" as const,
                  label: `WhatsApp template "${template.name}" (${template.language}) sent`,
                  actor: "seller" as const,
                },
                ...ordRec.timeline,
              ].slice(0, 120),
              updatedAt: nowIso,
            },
          },
        };
      });
    }

    if (params.followUpId) {
      await updateTenantFollowUpsWorkspace(userId, (cur) => ({
        ...cur,
        drafts: cur.drafts.map((d) =>
          d.id === params.followUpId
            ? {
                ...d,
                status: "sent" as const,
                sentAt: nowIso,
                providerUsed: "whatsapp_cloud_template" as const,
                lastTemplateDispatchId: dispatchId,
                lastDeliveryStatus: "accepted" as const,
                wabaMessageId,
                message: rendered.fullText,
                updatedAt: nowIso,
              }
            : d,
        ),
      }));
    }

    if (params.db && params.conversationId) {
      try {
        await params.db.from("messages").insert({
          user_id: userId,
          conversation_id: params.conversationId,
          sender: "you",
          body: rendered.fullText,
        });
      } catch {
        // Non-fatal Inbox mirror
      }
    }

    return {
      ok: true,
      httpStatus: 200,
      wabaMessageId,
      dispatch: acceptedRecord,
      rendered,
    };
  } catch {
    return {
      ok: false,
      httpStatus: 502,
      code: "WHATSAPP_CLOUD_UNREACHABLE",
      error: "Could not reach WhatsApp Cloud API to dispatch template.",
    };
  }
}

export async function applyWhatsAppWebhookDeliveryStatuses(params: {
  userId: string;
  statuses: Array<Record<string, unknown>>;
}): Promise<{ updated: number }> {
  if (!params.statuses.length) return { updated: 0 };

  const parsedUpdates: Array<{
    wabaMessageId: string;
    status: WhatsAppDeliveryStatus;
    timestampIso: string;
    errorCode?: string | undefined;
    errorMessage?: string | undefined;
  }> = [];

  for (const st of params.statuses) {
    const wamid = typeof st["id"] === "string" ? st["id"].trim() : "";
    const mapped = mapMetaDeliveryStatus(typeof st["status"] === "string" ? st["status"] : null);
    if (!wamid || !mapped) continue;

    const tsNum =
      typeof st["timestamp"] === "string"
        ? Number.parseInt(st["timestamp"], 10)
        : typeof st["timestamp"] === "number"
          ? st["timestamp"]
          : NaN;
    const timestampIso = Number.isFinite(tsNum)
      ? new Date(tsNum * 1000).toISOString()
      : new Date().toISOString();

    const errs = Array.isArray(st["errors"])
      ? (st["errors"] as Array<Record<string, unknown>>)
      : [];
    const firstErr = errs[0];
    const errorCode =
      firstErr && (typeof firstErr["code"] === "number" || typeof firstErr["code"] === "string")
        ? String(firstErr["code"])
        : undefined;
    const errorMessage =
      firstErr && typeof firstErr["message"] === "string"
        ? firstErr["message"]
        : firstErr && typeof firstErr["title"] === "string"
          ? firstErr["title"]
          : undefined;

    parsedUpdates.push({
      wabaMessageId: wamid,
      status: mapped,
      timestampIso,
      errorCode,
      errorMessage: errorMessage
        ? redactSensitiveDiagnosticText(errorMessage).slice(0, 400)
        : undefined,
    });
  }

  if (parsedUpdates.length === 0) return { updated: 0 };

  const touchedDispatches: WhatsAppTemplateDispatchRecord[] = [];
  await updateTenantSettingsWorkspace(params.userId, (cur) => {
    const list = cur.whatsappDispatches ?? [];
    if (list.length === 0) return cur;
    let changed = false;
    const nextList = list.map((rec) => {
      const match = parsedUpdates.find((u) => u.wabaMessageId === rec.wabaMessageId);
      if (!match) return rec;
      if (!shouldAdvanceWhatsAppDeliveryStatus(rec.status, match.status)) {
        return rec;
      }
      changed = true;
      const updatedRec: WhatsAppTemplateDispatchRecord = {
        ...rec,
        status: match.status,
        statusUpdatedAt: match.timestampIso,
        ...(match.errorCode ? { errorCode: match.errorCode } : {}),
        ...(match.errorMessage ? { errorMessage: match.errorMessage } : {}),
      };
      touchedDispatches.push(updatedRec);
      return updatedRec;
    });
    return changed ? { ...cur, whatsappDispatches: nextList } : cur;
  });

  if (touchedDispatches.length === 0) return { updated: 0 };

  const byPaymentKey = new Map<string, WhatsAppTemplateDispatchRecord>();
  const byOrderKey = new Map<string, WhatsAppTemplateDispatchRecord>();
  const byFollowUpId = new Map<string, WhatsAppTemplateDispatchRecord>();
  for (const d of touchedDispatches) {
    if (d.paymentKey) byPaymentKey.set(d.paymentKey, d);
    if (d.orderId) byOrderKey.set(d.orderId, d);
    if (d.followUpId) byFollowUpId.set(d.followUpId, d);
  }

  if (byPaymentKey.size > 0) {
    const pws = await getTenantPaymentsWorkspace(params.userId);
    const hasMatch = Array.from(byPaymentKey.keys()).some((k) => Boolean(pws.transactions[k]));
    if (hasMatch) {
      await updateTenantPaymentsWorkspace(params.userId, (cur) => {
        const nextTx = { ...cur.transactions };
        for (const [k, d] of byPaymentKey.entries()) {
          const ex = nextTx[k];
          if (ex) {
            nextTx[k] = {
              ...ex,
              lastTemplateDispatchId: d.id,
              lastDeliveryStatus: d.status,
              updatedAt: d.statusUpdatedAt,
            };
          }
        }
        return { ...cur, transactions: nextTx };
      });
    }
  }

  if (byOrderKey.size > 0) {
    const ows = await getTenantOrdersWorkspace(params.userId);
    const hasMatch = Array.from(byOrderKey.keys()).some((k) => Boolean(ows.records[k]));
    if (hasMatch) {
      await updateTenantOrdersWorkspace(params.userId, (cur) => {
        const nextRecs = { ...cur.records };
        for (const [k, d] of byOrderKey.entries()) {
          const ex = nextRecs[k];
          if (ex) {
            nextRecs[k] = {
              ...ex,
              lastTemplateDispatchId: d.id,
              lastDeliveryStatus: d.status,
              updatedAt: d.statusUpdatedAt,
            };
          }
        }
        return { ...cur, records: nextRecs };
      });
    }
  }

  if (byFollowUpId.size > 0) {
    const fws = await getTenantFollowUpsWorkspace(params.userId);
    if (fws.drafts.some((dr) => byFollowUpId.has(dr.id))) {
      await updateTenantFollowUpsWorkspace(params.userId, (cur) => ({
        ...cur,
        drafts: cur.drafts.map((dr) => {
          const d = byFollowUpId.get(dr.id);
          return d
            ? {
                ...dr,
                lastTemplateDispatchId: d.id,
                lastDeliveryStatus: d.status,
                updatedAt: d.statusUpdatedAt,
              }
            : dr;
        }),
      }));
    }
  }

  return { updated: touchedDispatches.length };
}

export async function applyWhatsAppTemplateStatusWebhook(params: {
  userId: string;
  rawValue: Record<string, unknown>;
}): Promise<boolean> {
  const event = typeof params.rawValue["event"] === "string" ? params.rawValue["event"] : "";
  const tplId =
    params.rawValue["message_template_id"] !== undefined
      ? String(params.rawValue["message_template_id"])
      : "";
  const tplName =
    typeof params.rawValue["message_template_name"] === "string"
      ? params.rawValue["message_template_name"]
      : "";
  const tplLang =
    typeof params.rawValue["message_template_language"] === "string"
      ? params.rawValue["message_template_language"]
      : "";
  const reason =
    typeof params.rawValue["reason"] === "string" && params.rawValue["reason"] !== "NONE"
      ? params.rawValue["reason"]
      : undefined;
  const newCategory =
    typeof params.rawValue["new_category"] === "string"
      ? params.rawValue["new_category"]
      : undefined;

  if (!tplId && !tplName) return false;
  const nowIso = new Date().toISOString();
  let matched = false;

  await updateTenantSettingsWorkspace(params.userId, (cur) => {
    const nextCategory: WhatsAppTemplateCategory | undefined =
      newCategory === "UTILITY" || newCategory === "MARKETING" || newCategory === "AUTHENTICATION"
        ? newCategory
        : undefined;
    const nextTemplates: WhatsAppTemplateItem[] = cur.templates.map((t) => {
      const idMatch = Boolean(tplId && (t.metaTemplateId === tplId || t.id === tplId));
      const nameLangMatch = Boolean(
        tplName && t.name === tplName && (!tplLang || t.language === tplLang),
      );
      if (!idMatch && !nameLangMatch) return t;
      matched = true;
      return {
        ...t,
        ...(event ? { status: mapMetaTemplateStatus(event) } : {}),
        ...(reason ? { rejectionReason: reason.slice(0, 500) } : {}),
        ...(nextCategory ? { category: nextCategory } : {}),
        lastSyncedAt: nowIso,
        updatedAt: nowIso,
      };
    });
    return matched ? { ...cur, templates: nextTemplates } : cur;
  });

  return matched;
}

export async function handleWhatsAppInboundConsentKeywords(params: {
  userId: string;
  senderPhone: string;
  senderName: string;
  body: string;
}): Promise<{ action: "opted_out" | "opted_in" | "none" }> {
  const cleanPhone = normalizeNigerianWhatsApp(params.senderPhone);
  if (!cleanPhone) return { action: "none" };
  const settings = await getTenantSettingsWorkspace(params.userId);
  if (!settings.privacy.autoHonorOptOut) return { action: "none" };

  const textUpper = params.body.trim().toUpperCase();
  const optOutKeywords = (settings.privacy.optOutKeywords || "STOP, UNSUBSCRIBE, CANCEL, NO MORE")
    .split(",")
    .map((k) => k.trim().toUpperCase())
    .filter(Boolean);

  if (optOutKeywords.some((kw) => textUpper === kw || textUpper.startsWith(`${kw} `))) {
    await recordWhatsAppConsent({
      userId: params.userId,
      contactKey: cleanPhone,
      customerPhone: cleanPhone,
      purpose: "marketing",
      granted: false,
      source: "whatsapp_keyword",
      reason: `Customer replied "${params.body.trim().slice(0, 60)}"`,
    });
    await recordWhatsAppConsent({
      userId: params.userId,
      contactKey: cleanPhone,
      customerPhone: cleanPhone,
      purpose: "transactional_utility",
      granted: false,
      source: "whatsapp_keyword",
      reason: `Customer replied "${params.body.trim().slice(0, 60)}"`,
    });
    return { action: "opted_out" };
  }

  if (textUpper === "START" || textUpper === "SUBSCRIBE" || textUpper === "RESUME") {
    await recordWhatsAppConsent({
      userId: params.userId,
      contactKey: cleanPhone,
      customerPhone: cleanPhone,
      purpose: "transactional_utility",
      granted: true,
      source: "whatsapp_keyword",
    });
    await recordWhatsAppConsent({
      userId: params.userId,
      contactKey: cleanPhone,
      customerPhone: cleanPhone,
      purpose: "marketing",
      granted: true,
      source: "whatsapp_keyword",
    });
    return { action: "opted_in" };
  }

  return { action: "none" };
}

/**
 * Resolves an automatic UTILITY WhatsApp template receipt when a merchant has
 * configured an approved receipt/order-confirmation template, preserving exact locale & consent rules.
 */
export async function trySendAutoReceiptWhatsAppTemplate(params: {
  userId: string;
  paymentKey: string;
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  customerName: string;
  customerPhone: string;
  customerIdentityId?: string | undefined;
  conversationId?: string | undefined;
  amount: number;
  receiptUrl: string;
  shopName: string;
  db?: SupabaseClient<Database> | null | undefined;
}) {
  const settings = await getTenantSettingsWorkspace(params.userId);
  const receiptTpl =
    settings.templates.find(
      (t) =>
        t.status === "approved" &&
        t.category === "UTILITY" &&
        /receipt|payment_confirm|order_confirm/i.test(t.name),
    ) ?? settings.templates.find((t) => t.status === "approved" && t.category === "UTILITY");

  if (!receiptTpl) {
    return { attempted: false as const, sent: false as const };
  }

  const slots = validateWhatsAppTemplateVariables(receiptTpl, {
    "1": params.customerName.trim().split(/\s+/)[0] || params.customerName,
    "2": params.orderNumber ? String(params.orderNumber) : "order",
    "3": formatNaira(params.amount),
    "4": params.receiptUrl,
    "5": params.shopName,
  });

  const result = await sendMerchantWhatsAppTemplate(params.userId, {
    templateId: receiptTpl.id,
    language: receiptTpl.language,
    recipientPhone: params.customerPhone,
    customerName: params.customerName,
    customerIdentityId: params.customerIdentityId,
    conversationId: params.conversationId,
    orderId: params.orderId,
    orderNumber: params.orderNumber,
    paymentKey: params.paymentKey,
    variables: slots.resolved,
    contextSource: "auto_receipt",
    contextPurpose: "payment_receipt",
    idempotencyKey: `auto_receipt:${params.paymentKey}:${receiptTpl.name}:${receiptTpl.language}`,
    db: params.db,
  });

  return {
    attempted: true as const,
    sent: result.ok,
    dispatch: result.dispatch,
    wabaMessageId: result.wabaMessageId,
    error: result.error,
    code: result.code,
  };
}
