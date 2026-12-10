import crypto from "node:crypto";
import {
  buildStructuredMetaError,
  redactSensitiveDiagnosticText,
  type MessengerUtilityTemplateRecord,
} from "../lib/meta-capabilities";
import { META_GRAPH_API_VERSION } from "../lib/meta-permissions";
import {
  buildMessengerUtilityApiPayload,
  evaluateMessengerUtilityTemplateEligibility,
  isStrictNonPromotionalUtilityContent,
  isValidMetaLanguageCode,
  maskMessengerRecipientId,
  normalizeMessengerTemplateStatus,
  validateMessengerUtilitySendParams,
  type MessengerUtilityDispatchRecord,
  type MessengerUtilityPolicyDecisionRecord,
} from "../lib/messenger-utility";
import { recordMetaGraphErrorIntoSnapshot } from "./meta-permissions.server";
import {
  checkUserMetaCapabilityGate,
  getMetaVaultToken,
  listMessagingConsents,
  listMessengerUtilityTemplates,
  listUtilityNotificationRules,
  recordMetaResponseRateHeaders,
  recordUtilityPolicyDecision,
  saveUtilityDispatchRecord,
  syncRemoteMessengerTemplatesBatch,
  upsertMessengerUtilityTemplate,
} from "./meta-platform.server";
import {
  getConnectedChannelAssetId,
  getTenantChannels,
  resolveTenantExternalContact,
} from "./storefront-store.server";

function hashRecipientForPage(pageId: string, recipientId: string): string {
  return crypto.createHash("sha256").update(`${pageId}:${recipientId}`).digest("hex").slice(0, 32);
}

interface RawMetaTemplateComponent {
  type?: string;
  text?: string;
  example?: {
    body_text?: string[][];
  };
  buttons?: Array<{
    type?: string;
    text?: string;
    url?: string;
  }>;
}

function extractComponentsFromMetaTemplate(components?: RawMetaTemplateComponent[]): {
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string | undefined;
  buttonUrlPattern?: string | undefined;
} {
  let bodyText = "";
  let exampleValues: string[] = [];
  let buttonLabel: string | undefined;
  let buttonUrlPattern: string | undefined;

  for (const comp of components ?? []) {
    const t = (comp.type || "").toUpperCase();
    if (t === "BODY") {
      bodyText = (comp.text || "").trim();
      if (Array.isArray(comp.example?.body_text?.[0])) {
        exampleValues = comp.example!.body_text![0]!.map((v) => String(v));
      }
    } else if (t === "BUTTONS" && Array.isArray(comp.buttons)) {
      const urlBtn = comp.buttons.find((b) => (b.type || "").toUpperCase() === "URL");
      if (urlBtn) {
        if (urlBtn.text) buttonLabel = urlBtn.text.trim();
        if (urlBtn.url) buttonUrlPattern = urlBtn.url.trim();
      }
    }
  }

  return {
    bodyText,
    exampleValues,
    ...(buttonLabel ? { buttonLabel } : {}),
    ...(buttonUrlPattern ? { buttonUrlPattern } : {}),
  };
}

export async function createOrSubmitMessengerUtilityTemplate(params: {
  userId: string;
  pageId?: string | undefined;
  name: string;
  language: string;
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string | undefined;
  buttonUrlPattern?: string | undefined;
  source: "library" | "custom";
}): Promise<{
  ok: boolean;
  httpStatus: number;
  template?: MessengerUtilityTemplateRecord | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  if (!isValidMetaLanguageCode(params.language)) {
    const err = buildStructuredMetaError(
      "VALIDATION_FAILED",
      `Invalid language code "${params.language}". Use Meta locale format like en_US or en.`,
      "Select a valid Meta language code (e.g. en_US) before submitting the utility template.",
    );
    await recordUtilityPolicyDecision(params.userId, {
      action: "template_create",
      templateName: params.name,
      pageId: params.pageId,
      outcome: "blocked_invalid_language",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return { ok: false, httpStatus: 400, error: err.message, structuredError: err };
  }

  const bodyPolicy = isStrictNonPromotionalUtilityContent(params.bodyText);
  if (!bodyPolicy.valid) {
    const err = buildStructuredMetaError(
      "VALIDATION_FAILED",
      bodyPolicy.reason || "Template contains promotional copy.",
      "Remove sales, coupon, or discount language; Messenger Utility Templates must be strictly transactional.",
    );
    await recordUtilityPolicyDecision(params.userId, {
      action: "template_create",
      templateName: params.name,
      pageId: params.pageId,
      outcome: "blocked_promotional_content",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return { ok: false, httpStatus: 400, error: err.message, structuredError: err };
  }

  if (params.buttonLabel) {
    const btnPolicy = isStrictNonPromotionalUtilityContent(params.buttonLabel, {
      allowShortParameter: true,
    });
    if (!btnPolicy.valid) {
      const err = buildStructuredMetaError(
        "VALIDATION_FAILED",
        btnPolicy.reason || "Button label contains promotional copy.",
        "Use neutral transactional button text like View Order Receipt.",
      );
      await recordUtilityPolicyDecision(params.userId, {
        action: "template_create",
        templateName: params.name,
        pageId: params.pageId,
        outcome: "blocked_promotional_content",
        allowed: false,
        reason: err.message,
        structuredCode: err.code,
      });
      return { ok: false, httpStatus: 400, error: err.message, structuredError: err };
    }
  }

  const channels = await getTenantChannels(params.userId);
  const connectedPageId = channels?.facebook?.pageId?.trim() || "";
  if (params.pageId && connectedPageId && params.pageId.trim() !== connectedPageId) {
    const err = buildStructuredMetaError(
      "ASSET_NOT_AUTHORIZED",
      `Page ${params.pageId} does not match your connected Facebook Page ${connectedPageId}.`,
      "Submit Messenger Utility templates under your authorized connected Facebook Page.",
    );
    await recordUtilityPolicyDecision(params.userId, {
      action: "template_create",
      templateName: params.name,
      pageId: params.pageId,
      outcome: "blocked_page_mismatch",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return { ok: false, httpStatus: 403, error: err.message, structuredError: err };
  }

  const pageId = params.pageId?.trim() || connectedPageId || "unlinked_page";
  const token =
    (pageId !== "unlinked_page"
      ? await getMetaVaultToken({ userId: params.userId, assetId: pageId })
      : null) || channels?.facebook?.accessToken;

  let metaStatus: MessengerUtilityTemplateRecord["status"] = "PENDING";
  let metaTemplateId: string | undefined;
  let rejectionReason: string | undefined;
  let syncedNow: string | undefined;

  if (token && pageId !== "unlinked_page") {
    try {
      const res = await fetch(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}/message_templates`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            name: params.name
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_]/g, "_"),
            language: params.language,
            category: "UTILITY",
            components: [
              {
                type: "BODY",
                text: params.bodyText,
                ...(params.exampleValues.length > 0
                  ? { example: { body_text: [params.exampleValues] } }
                  : {}),
              },
              ...(params.buttonLabel && params.buttonUrlPattern
                ? [
                    {
                      type: "BUTTONS",
                      buttons: [
                        {
                          type: "URL",
                          text: params.buttonLabel,
                          url: params.buttonUrlPattern,
                        },
                      ],
                    },
                  ]
                : []),
            ],
          }),
        },
      );
      await recordMetaResponseRateHeaders(res.headers);
      const json = (await res.json()) as {
        id?: string;
        status?: string;
        error?: { message?: string; code?: number; error_subcode?: number };
      };
      if (res.ok && json.id) {
        metaTemplateId = String(json.id);
        metaStatus = normalizeMessengerTemplateStatus(json.status || "PENDING");
        syncedNow = new Date().toISOString();
      } else {
        if (json.error) {
          await recordMetaGraphErrorIntoSnapshot({
            userId: params.userId,
            channel: "facebook",
            error: json.error,
          });
        }
        rejectionReason = redactSensitiveDiagnosticText(
          json.error?.message || `Meta template submission returned HTTP ${res.status}.`,
        );
      }
    } catch {
      rejectionReason = "Meta Graph template submission could not be reached; saved locally as unverified PENDING.";
    }
  }

  const saved = await upsertMessengerUtilityTemplate({
    userId: params.userId,
    pageId,
    name: params.name,
    language: params.language,
    bodyText: params.bodyText,
    exampleValues: params.exampleValues,
    buttonLabel: params.buttonLabel,
    buttonUrlPattern: params.buttonUrlPattern,
    status: metaStatus,
    metaTemplateId,
    rejectionReason,
    lastSyncedAt: syncedNow,
    source: params.source,
  });
  if (saved.error || !saved.template) {
    return { ok: false, httpStatus: 400, error: saved.error || "Could not save template." };
  }

  await recordUtilityPolicyDecision(params.userId, {
    action: "template_create",
    templateId: saved.template.id,
    templateName: saved.template.name,
    pageId,
    outcome: metaTemplateId ? "allowed_provider_accepted" : "blocked_unverified_template",
    allowed: true,
    reason: metaTemplateId
      ? `Submitted to Meta (id=${metaTemplateId}, status=${metaStatus}).`
      : rejectionReason || "Saved locally as unverified PENDING (not eligible for live send until synced from Meta).",
  });

  return { ok: true, httpStatus: 201, template: saved.template };
}

export async function syncMessengerUtilityTemplates(
  userId: string,
  requestedPageId?: string,
): Promise<{
  ok: boolean;
  httpStatus: number;
  pageId: string;
  syncedFromMeta: boolean;
  count: number;
  templates: MessengerUtilityTemplateRecord[];
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
  message: string;
}> {
  const existingTemplates = await listMessengerUtilityTemplates(userId);
  const gate = await checkUserMetaCapabilityGate({
    userId,
    assetType: "facebook_page",
    requiredScopes: ["pages_utility_messaging", "pages_messaging"],
    requiredTasks: ["MESSAGING"],
  });
  if (!gate.gate.allowed && gate.gate.error) {
    await recordUtilityPolicyDecision(userId, {
      action: "template_sync",
      pageId: requestedPageId || gate.asset?.assetId,
      outcome: "blocked_missing_permission",
      allowed: false,
      reason: gate.gate.error.message,
      structuredCode: gate.gate.error.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      pageId: gate.asset?.assetId || requestedPageId || "",
      syncedFromMeta: false,
      count: existingTemplates.length,
      templates: existingTemplates,
      error: gate.gate.error.message,
      structuredError: gate.gate.error,
      message: gate.gate.error.message,
    };
  }

  const channels = await getTenantChannels(userId);
  const authorizedPageId = (gate.asset?.assetId || channels?.facebook?.pageId || "").trim();
  const pageId = (requestedPageId || authorizedPageId).trim();

  if (!pageId || (authorizedPageId && pageId !== authorizedPageId)) {
    const err = buildStructuredMetaError(
      "ASSET_NOT_AUTHORIZED",
      pageId
        ? `Page ${pageId} does not belong to this merchant's authorized Facebook Page.`
        : "No authorized Facebook Page is connected.",
      "Connect and select your Facebook Page in Settings → Channels before syncing utility templates.",
    );
    await recordUtilityPolicyDecision(userId, {
      action: "template_sync",
      pageId,
      outcome: "blocked_page_mismatch",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      pageId,
      syncedFromMeta: false,
      count: existingTemplates.length,
      templates: existingTemplates,
      error: err.message,
      structuredError: err,
      message: err.message,
    };
  }

  const token =
    (await getMetaVaultToken({ userId, assetId: pageId })) || channels?.facebook?.accessToken;
  if (!token) {
    const err = buildStructuredMetaError(
      "ASSET_NOT_AUTHORIZED",
      "Facebook Page access token is unavailable for utility template synchronization.",
      "Reconnect your Facebook Page in Settings → Channels to restore an authorized token.",
    );
    await recordUtilityPolicyDecision(userId, {
      action: "template_sync",
      pageId,
      outcome: "blocked_missing_permission",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      pageId,
      syncedFromMeta: false,
      count: existingTemplates.length,
      templates: existingTemplates,
      error: err.message,
      structuredError: err,
      message: err.message,
    };
  }

  const nowIso = new Date().toISOString();
  const collected: Array<{
    metaTemplateId: string;
    name: string;
    language: string;
    status: MessengerUtilityTemplateRecord["status"];
    bodyText: string;
    exampleValues: string[];
    buttonLabel?: string | undefined;
    buttonUrlPattern?: string | undefined;
    rejectionReason?: string | undefined;
    qualityScore?: string | undefined;
  }> = [];

  let nextUrl: string | null =
    `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}/message_templates?fields=id,name,language,category,status,components,quality_score,rejected_reason&limit=100`;

  try {
    for (let page = 0; page < 5 && nextUrl; page++) {
      const res = await fetch(nextUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await recordMetaResponseRateHeaders(res.headers);
      const json = (await res.json().catch(() => ({}))) as {
        data?: Array<{
          id?: string | number;
          name?: string;
          language?: string;
          category?: string;
          status?: string;
          rejected_reason?: string;
          quality_score?: { score?: string } | string;
          components?: RawMetaTemplateComponent[];
        }>;
        paging?: { next?: string };
        error?: { message?: string; code?: number; error_subcode?: number };
      };
      if (!res.ok || json.error) {
        if (json.error) {
          await recordMetaGraphErrorIntoSnapshot({
            userId,
            channel: "facebook",
            error: json.error,
          });
        }
        const safeMsg = redactSensitiveDiagnosticText(
          json.error?.message || `Meta Graph template sync returned HTTP ${res.status}.`,
        );
        const err = buildStructuredMetaError(
          res.status === 401 || res.status === 403 ? "MISSING_SCOPE" : "PROVIDER_UNAVAILABLE",
          safeMsg,
          "Verify pages_utility_messaging permission and Page token, then retry synchronization.",
        );
        await recordUtilityPolicyDecision(userId, {
          action: "template_sync",
          pageId,
          outcome: "provider_rejected",
          allowed: false,
          reason: safeMsg,
          structuredCode: err.code,
        });
        return {
          ok: false,
          httpStatus: res.status === 401 || res.status === 403 ? 403 : 502,
          pageId,
          syncedFromMeta: false,
          count: existingTemplates.length,
          templates: existingTemplates,
          error: safeMsg,
          structuredError: err,
          message: safeMsg,
        };
      }

      for (const item of json.data ?? []) {
        const metaId = item.id ? String(item.id).trim() : "";
        const name = (item.name || "").trim();
        if (!metaId || !name) continue;
        const category = (item.category || "UTILITY").toUpperCase();
        const extracted = extractComponentsFromMetaTemplate(item.components);
        const qualityScore =
          typeof item.quality_score === "string"
            ? item.quality_score
            : item.quality_score?.score;

        let mappedStatus = normalizeMessengerTemplateStatus(item.status);
        let rejectionReason = item.rejected_reason?.trim() || undefined;

        if (category !== "UTILITY") {
          mappedStatus = "REJECTED";
          rejectionReason = `Meta categorized template as ${category}; only UTILITY category templates are eligible for Messenger Utility Messaging.`;
        } else {
          const promoCheck = isStrictNonPromotionalUtilityContent(extracted.bodyText || name);
          if (!promoCheck.valid && mappedStatus === "APPROVED") {
            mappedStatus = "PAUSED";
            rejectionReason = promoCheck.reason;
          }
        }

        collected.push({
          metaTemplateId: metaId,
          name,
          language: (item.language || "en_US").trim() || "en_US",
          status: mappedStatus,
          bodyText: extracted.bodyText,
          exampleValues: extracted.exampleValues,
          ...(extracted.buttonLabel ? { buttonLabel: extracted.buttonLabel } : {}),
          ...(extracted.buttonUrlPattern ? { buttonUrlPattern: extracted.buttonUrlPattern } : {}),
          ...(rejectionReason ? { rejectionReason } : {}),
          ...(qualityScore ? { qualityScore } : {}),
        });
      }

      nextUrl =
        json.paging?.next && json.paging.next.startsWith("https://graph.facebook.com/")
          ? json.paging.next
          : null;
    }
  } catch {
    const err = buildStructuredMetaError(
      "PROVIDER_UNAVAILABLE",
      "Could not reach Meta Graph API to synchronize Messenger utility templates.",
      "Retry template synchronization once network connectivity to Meta Graph API recovers.",
    );
    await recordUtilityPolicyDecision(userId, {
      action: "template_sync",
      pageId,
      outcome: "provider_rejected",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 502,
      pageId,
      syncedFromMeta: false,
      count: existingTemplates.length,
      templates: existingTemplates,
      error: err.message,
      structuredError: err,
      message: err.message,
    };
  }

  const nextTemplates = await syncRemoteMessengerTemplatesBatch({
    userId,
    pageId,
    syncedAt: nowIso,
    remoteTemplates: collected,
  });

  await recordUtilityPolicyDecision(userId, {
    action: "template_sync",
    pageId,
    outcome: "allowed_provider_accepted",
    allowed: true,
    reason: `Synchronized ${collected.length} template(s) from Meta Graph API for Page ${pageId}.`,
  });

  return {
    ok: true,
    httpStatus: 200,
    pageId,
    syncedFromMeta: true,
    count: collected.length,
    templates: nextTemplates,
    message: `Synchronized ${collected.length} Messenger template(s) from Meta.`,
  };
}

export async function sendCompliantMessengerUtilityMessage(params: {
  userId: string;
  templateId: string;
  customerName: string;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  recipientId?: string | undefined;
  variables: string[];
  buttonVariables?: string[] | undefined;
  orderNumber?: number | undefined;
  trigger?: "order_confirmed" | "payment_confirmed" | "dispatch_started" | "delivered" | undefined;
  requireExplicitConsent?: boolean | undefined;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  accepted: boolean;
  delivered: boolean;
  deliveryStatus: MessengerUtilityDispatchRecord["deliveryStatus"];
  providerMessageId?: string | undefined;
  providerRecipientId?: string | undefined;
  dispatch?: MessengerUtilityDispatchRecord | undefined;
  policyDecision?: MessengerUtilityPolicyDecisionRecord | undefined;
  code?: string | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
  candidateCount?: number | undefined;
  candidates?: unknown[] | undefined;
}> {
  const gate = await checkUserMetaCapabilityGate({
    userId: params.userId,
    assetType: "facebook_page",
    requiredScopes: ["pages_utility_messaging", "pages_messaging"],
    requiredTasks: ["MESSAGING"],
  });
  if (!gate.gate.allowed && gate.gate.error) {
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: params.templateId,
      pageId: gate.asset?.assetId,
      outcome: "blocked_missing_permission",
      allowed: false,
      reason: gate.gate.error.message,
      structuredCode: gate.gate.error.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: gate.gate.error.message,
      structuredError: gate.gate.error,
      policyDecision: decision,
    };
  }

  const [templates, consents, rules, channels] = await Promise.all([
    listMessengerUtilityTemplates(params.userId),
    listMessagingConsents(params.userId),
    listUtilityNotificationRules(params.userId),
    getTenantChannels(params.userId),
  ]);

  const tpl = templates.find((t) => t.id === params.templateId);
  if (!tpl) {
    const err = buildStructuredMetaError(
      "VALIDATION_FAILED",
      "Utility template not found.",
      "Synchronize templates from Meta or select a valid utility template.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: params.templateId,
      outcome: "blocked_unverified_template",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 404,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const connectedPageId = (gate.asset?.assetId || channels?.facebook?.pageId || "").trim();
  const eligibility = evaluateMessengerUtilityTemplateEligibility({
    template: tpl,
    connectedPageId: connectedPageId || undefined,
  });
  if (!eligibility.eligible) {
    const errCode =
      eligibility.outcome === "blocked_promotional_content"
        ? "POLICY_BLOCKED"
        : eligibility.outcome === "blocked_page_mismatch"
          ? "ASSET_NOT_AUTHORIZED"
          : eligibility.outcome === "blocked_invalid_language"
            ? "VALIDATION_FAILED"
            : "POLICY_BLOCKED";
    const err = buildStructuredMetaError(
      errCode,
      eligibility.reason,
      eligibility.outcome === "blocked_unverified_template"
        ? "Click Sync from Meta in Settings → Templates to verify remote approval status before sending."
        : "Only remotely verified, APPROVED, strictly transactional Messenger Utility templates can be sent.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: tpl.pageId,
      outcome: eligibility.outcome,
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: eligibility.httpStatus,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const paramValidation = validateMessengerUtilitySendParams({
    template: tpl,
    variables: params.variables,
    buttonVariables: params.buttonVariables,
  });
  if (!paramValidation.valid) {
    const err = buildStructuredMetaError(
      paramValidation.outcome === "blocked_promotional_content"
        ? "POLICY_BLOCKED"
        : "VALIDATION_FAILED",
      paramValidation.reason,
      paramValidation.outcome === "blocked_promotional_content"
        ? "Remove promotional sales/discount text from template variables."
        : "Supply non-empty values matching every placeholder in the template.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: tpl.pageId,
      outcome: paramValidation.outcome,
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: paramValidation.outcome === "blocked_promotional_content" ? 403 : 400,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const utilityPageId = tpl.pageId.trim();
  const utilResolution = await resolveTenantExternalContact({
    userId: params.userId,
    channelOrProvider: "facebook",
    assetId: utilityPageId || getConnectedChannelAssetId(channels, "facebook"),
    customerIdentityId: params.customerIdentityId,
    conversationId: params.conversationId,
    explicitRecipientId: params.recipientId,
    customerName: params.customerName,
  });

  if (utilResolution.status === "ambiguous") {
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      outcome: "blocked_ambiguous_recipient",
      allowed: false,
      reason: utilResolution.reason,
      structuredCode: utilResolution.code,
    });
    return {
      ok: false,
      httpStatus: 409,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      code: utilResolution.code,
      error: utilResolution.reason,
      candidateCount: utilResolution.candidateCount,
      candidates: utilResolution.candidates,
      policyDecision: decision,
    };
  }

  if (utilResolution.status !== "resolved" || !utilResolution.recipientId) {
    const err = buildStructuredMetaError(
      "VALIDATION_FAILED",
      "No verified Messenger PSID could be resolved for this customer.",
      "Ensure the customer has an immutable Messenger identity (PSID) bound to this Page before sending.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      outcome: "blocked_missing_recipient",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 400,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const recipientId = utilResolution.recipientId;
  const resolvedIdentity = utilResolution.identity;
  const recipientMasked = maskMessengerRecipientId(recipientId);
  const immutableConsentKeys = new Set(
    [
      recipientId.toLowerCase(),
      params.customerIdentityId?.toLowerCase(),
      resolvedIdentity?.id.toLowerCase(),
    ].filter((v): v is string => Boolean(v)),
  );
  const fallbackNameKey = params.customerName.trim().toLowerCase();

  const matchingMessengerConsents = consents.filter(
    (c) =>
      c.channel === "messenger" &&
      (immutableConsentKeys.has(c.contactKey.toLowerCase()) ||
        (fallbackNameKey && c.contactKey.toLowerCase() === fallbackNameKey)),
  );

  const optedOut = matchingMessengerConsents.some(
    (c) =>
      (c.purpose === "transactional_utility" || c.purpose === "marketing") &&
      (Boolean(c.optedOutAt) || c.granted === false),
  );
  if (optedOut) {
    const err = buildStructuredMetaError(
      "POLICY_BLOCKED",
      "Customer has opted out of Messenger Utility notifications.",
      "Do not send transactional Messenger updates to opted-out customers.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      recipientMasked,
      outcome: "blocked_opted_out",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const matchingRule = params.trigger
    ? rules.find((r) => r.provider === "messenger" && r.trigger === params.trigger)
    : rules.find((r) => r.provider === "messenger" && r.templateName === tpl.name && r.enabled);

  const needsExplicitConsent =
    params.requireExplicitConsent === true || Boolean(matchingRule?.requireExplicitConsent);
  if (needsExplicitConsent) {
    const hasUtilityOptIn = matchingMessengerConsents.some(
      (c) => c.purpose === "transactional_utility" && c.granted === true && !c.optedOutAt,
    );
    if (!hasUtilityOptIn) {
      const err = buildStructuredMetaError(
        "POLICY_BLOCKED",
        "Customer has not granted explicit opt-in consent for Messenger Utility notifications.",
        "Record customer opt-in via Messenger notification opt-in webhook or Consent Ledger before sending.",
      );
      const decision = await recordUtilityPolicyDecision(params.userId, {
        action: "live_dispatch",
        templateId: tpl.id,
        templateName: tpl.name,
        pageId: utilityPageId,
        recipientMasked,
        outcome: "blocked_missing_consent",
        allowed: false,
        reason: err.message,
        structuredCode: err.code,
      });
      return {
        ok: false,
        httpStatus: 403,
        accepted: false,
        delivered: false,
        deliveryStatus: "blocked",
        error: err.message,
        structuredError: err,
        policyDecision: decision,
      };
    }
  }

  const token =
    (await getMetaVaultToken({ userId: params.userId, assetId: utilityPageId })) ||
    (channels?.facebook?.pageId?.trim() === utilityPageId
      ? channels.facebook.accessToken
      : undefined);

  if (!token) {
    const err = buildStructuredMetaError(
      "ASSET_NOT_AUTHORIZED",
      `Missing authorized Page access token for Facebook Page ${utilityPageId}.`,
      "Reconnect your Facebook Page in Settings → Channels before sending utility messages.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      recipientMasked,
      outcome: "blocked_missing_permission",
      allowed: false,
      reason: err.message,
      structuredCode: err.code,
    });
    return {
      ok: false,
      httpStatus: 403,
      accepted: false,
      delivered: false,
      deliveryStatus: "blocked",
      error: err.message,
      structuredError: err,
      policyDecision: decision,
    };
  }

  const payload = buildMessengerUtilityApiPayload({
    recipientId,
    templateName: tpl.name,
    language: tpl.language,
    variables: paramValidation.cleanVariables,
    buttonVariables: paramValidation.cleanButtonVariables,
  });

  const dispatchId = `mutd_${crypto.randomUUID().slice(0, 14)}`;
  const nowIso = new Date().toISOString();
  const recipientIdHash = hashRecipientForPage(utilityPageId, recipientId);

  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(utilityPageId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    await recordMetaResponseRateHeaders(res.headers);
    const json = (await res.json().catch(() => ({}))) as {
      recipient_id?: string;
      message_id?: string;
      error?: { message?: string; code?: number; error_subcode?: number };
    };

    if (res.ok && !json.error) {
      const providerMessageId = json.message_id?.trim() || undefined;
      const providerRecipientId = json.recipient_id?.trim() || undefined;
      const decision = await recordUtilityPolicyDecision(params.userId, {
        action: "live_dispatch",
        templateId: tpl.id,
        templateName: tpl.name,
        pageId: utilityPageId,
        recipientMasked,
        outcome: "allowed_provider_accepted",
        allowed: true,
        reason: providerMessageId
          ? `Accepted by Meta Graph API (${providerMessageId}); awaiting delivery webhook confirmation.`
          : "Accepted by Meta Graph API; awaiting delivery webhook confirmation.",
        dispatchId,
      });

      const dispatchRecord: MessengerUtilityDispatchRecord = {
        id: dispatchId,
        userId: params.userId,
        pageId: utilityPageId,
        templateId: tpl.id,
        templateName: tpl.name,
        ...(tpl.metaTemplateId ? { metaTemplateId: tpl.metaTemplateId } : {}),
        language: tpl.language,
        customerName: params.customerName,
        ...(resolvedIdentity?.id ? { customerIdentityId: resolvedIdentity.id } : {}),
        recipientIdMasked: recipientMasked,
        recipientIdHash,
        ...(params.orderNumber !== undefined ? { orderNumber: params.orderNumber } : {}),
        variablesCount: paramValidation.cleanVariables.length,
        ...(providerMessageId ? { providerMessageId } : {}),
        ...(providerRecipientId ? { providerRecipientId } : {}),
        deliveryStatus: "accepted",
        accepted: true,
        delivered: false,
        policyDecisionId: decision.id,
        createdAt: nowIso,
        acceptedAt: nowIso,
        updatedAt: nowIso,
      };
      await saveUtilityDispatchRecord(params.userId, dispatchRecord);

      return {
        ok: true,
        httpStatus: 200,
        accepted: true,
        delivered: false,
        deliveryStatus: "accepted",
        ...(providerMessageId ? { providerMessageId } : {}),
        ...(providerRecipientId ? { providerRecipientId } : {}),
        dispatch: dispatchRecord,
        policyDecision: decision,
      };
    }

    if (json.error) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: params.userId,
        channel: "facebook",
        error: json.error,
      });
    }
    const safeError = redactSensitiveDiagnosticText(
      json.error?.message || `Meta Graph HTTP ${res.status}`,
    );
    const errorCode =
      json.error?.code !== undefined ? `GRAPH_${json.error.code}` : `HTTP_${res.status}`;
    const err = buildStructuredMetaError(
      res.status === 401 || res.status === 403 ? "MISSING_SCOPE" : "POLICY_BLOCKED",
      safeError,
      "Verify template approval on Meta, Page permissions, and customer eligibility before retrying.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      recipientMasked,
      outcome: "provider_rejected",
      allowed: false,
      reason: safeError,
      structuredCode: errorCode,
      dispatchId,
    });
    const failedRecord: MessengerUtilityDispatchRecord = {
      id: dispatchId,
      userId: params.userId,
      pageId: utilityPageId,
      templateId: tpl.id,
      templateName: tpl.name,
      ...(tpl.metaTemplateId ? { metaTemplateId: tpl.metaTemplateId } : {}),
      language: tpl.language,
      customerName: params.customerName,
      ...(resolvedIdentity?.id ? { customerIdentityId: resolvedIdentity.id } : {}),
      recipientIdMasked: recipientMasked,
      recipientIdHash,
      ...(params.orderNumber !== undefined ? { orderNumber: params.orderNumber } : {}),
      variablesCount: paramValidation.cleanVariables.length,
      deliveryStatus: "failed",
      accepted: false,
      delivered: false,
      errorCode,
      errorMessage: safeError,
      policyDecisionId: decision.id,
      createdAt: nowIso,
      failedAt: nowIso,
      updatedAt: nowIso,
    };
    await saveUtilityDispatchRecord(params.userId, failedRecord);

    return {
      ok: false,
      httpStatus: res.status >= 400 && res.status < 500 ? res.status : 502,
      accepted: false,
      delivered: false,
      deliveryStatus: "failed",
      dispatch: failedRecord,
      policyDecision: decision,
      code: errorCode,
      error: safeError,
      structuredError: err,
    };
  } catch {
    const safeError = "Could not reach Messenger Utility send endpoint.";
    const err = buildStructuredMetaError(
      "PROVIDER_UNAVAILABLE",
      safeError,
      "Check connectivity and retry sending the Messenger utility update.",
    );
    const decision = await recordUtilityPolicyDecision(params.userId, {
      action: "live_dispatch",
      templateId: tpl.id,
      templateName: tpl.name,
      pageId: utilityPageId,
      recipientMasked,
      outcome: "provider_rejected",
      allowed: false,
      reason: safeError,
      structuredCode: err.code,
      dispatchId,
    });
    const failedRecord: MessengerUtilityDispatchRecord = {
      id: dispatchId,
      userId: params.userId,
      pageId: utilityPageId,
      templateId: tpl.id,
      templateName: tpl.name,
      ...(tpl.metaTemplateId ? { metaTemplateId: tpl.metaTemplateId } : {}),
      language: tpl.language,
      customerName: params.customerName,
      ...(utilResolution.identity?.id ? { customerIdentityId: utilResolution.identity.id } : {}),
      recipientIdMasked: recipientMasked,
      recipientIdHash,
      ...(params.orderNumber !== undefined ? { orderNumber: params.orderNumber } : {}),
      variablesCount: paramValidation.cleanVariables.length,
      deliveryStatus: "failed",
      accepted: false,
      delivered: false,
      errorCode: "NETWORK_ERROR",
      errorMessage: safeError,
      policyDecisionId: decision.id,
      createdAt: nowIso,
      failedAt: nowIso,
      updatedAt: nowIso,
    };
    await saveUtilityDispatchRecord(params.userId, failedRecord);
    return {
      ok: false,
      httpStatus: 502,
      accepted: false,
      delivered: false,
      deliveryStatus: "failed",
      dispatch: failedRecord,
      policyDecision: decision,
      code: "NETWORK_ERROR",
      error: safeError,
      structuredError: err,
    };
  }
}
