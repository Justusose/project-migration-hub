/**
 * Server-side idempotent auto-provisioning orchestrator for Meta Starter Templates
 * across WhatsApp Business (WABA) and Facebook Messenger Utility Templates.
 *
 * Always syncs existing templates from Meta first, computes readiness, lints
 * every draft before submitting, and fails gracefully with plain-English
 * reconnection guidance when required Meta permissions are missing.
 */

import {
  bumpTemplateVersionName,
  computeStarterPackReadiness,
  explainMetaTemplateRejection,
  lintMetaTemplateDraft,
  META_STARTER_TEMPLATE_PACK,
  type MetaRejectionGuidance,
  type MetaStarterTemplateDefinition,
  type MetaTemplateTriggerKey,
  type StarterPackReadiness,
} from "../lib/meta-template-assistant";
import type { MessengerUtilityTemplateRecord } from "../lib/meta-capabilities";
import type { WhatsAppTemplateItem } from "../lib/storefront-types";
import {
  createOrSubmitMessengerUtilityTemplate,
  syncMessengerUtilityTemplates,
} from "./messenger-utility.server";
import { listMessengerUtilityTemplates } from "./meta-platform.server";
import {
  createMerchantWhatsAppTemplate,
  syncMerchantWhatsAppTemplates,
} from "./whatsapp-templates.server";

export type StarterTemplateChannel = "whatsapp" | "messenger";

export interface ProvisionChannelResult {
  channel: StarterTemplateChannel;
  syncedFromMeta: boolean;
  syncMessage: string;
  submitted: Array<{ key: MetaTemplateTriggerKey; name: string; status: string }>;
  skipped: Array<{ key: MetaTemplateTriggerKey; name: string; reason: string }>;
  failed: Array<{ key: MetaTemplateTriggerKey; name: string; error: string; guidance: MetaRejectionGuidance }>;
  permissionIssue?: {
    message: string;
    reconnectUrl: string;
    guidance: MetaRejectionGuidance;
  } | undefined;
  readiness: StarterPackReadiness;
  whatsappTemplates?: WhatsAppTemplateItem[] | undefined;
  messengerTemplates?: MessengerUtilityTemplateRecord[] | undefined;
}

export interface ProvisionStarterTemplatesResult {
  ok: boolean;
  channels: Partial<Record<StarterTemplateChannel, ProvisionChannelResult>>;
  summary: string;
}

function resolveVersionedName(params: {
  definition: MetaStarterTemplateDefinition;
  matchedName?: string | undefined;
  existingNames: Set<string>;
  isRetry: boolean;
}): string {
  if (!params.isRetry) {
    if (!params.existingNames.has(params.definition.name.toLowerCase())) {
      return params.definition.name;
    }
  }
  let candidate = bumpTemplateVersionName(params.matchedName || params.definition.name);
  let guard = 0;
  while (params.existingNames.has(candidate.toLowerCase()) && guard < 10) {
    candidate = bumpTemplateVersionName(candidate);
    guard++;
  }
  return candidate;
}

function isPermissionOrConnectionError(code?: string, message?: string): boolean {
  const c = (code || "").toLowerCase();
  const m = (message || "").toLowerCase();
  return (
    c.includes("permission") ||
    c.includes("not_connected") ||
    c.includes("missing_token") ||
    c.includes("credential") ||
    c.includes("asset_not_authorized") ||
    m.includes("permission") ||
    m.includes("whatsapp_business_management") ||
    m.includes("page_utility_messaging") ||
    m.includes("pages_utility_messaging") ||
    m.includes("reconnect") ||
    m.includes("not connected") ||
    m.includes("oauth") ||
    m.includes("(#200)") ||
    m.includes("(#190)") ||
    m.includes("(#10)")
  );
}

async function provisionWhatsAppStarterTemplates(params: {
  userId: string;
  templateKeys?: ReadonlyArray<MetaTemplateTriggerKey> | undefined;
  retryRejected: boolean;
}): Promise<ProvisionChannelResult> {
  const syncRes = await syncMerchantWhatsAppTemplates(params.userId);
  const currentTemplates = syncRes.templates;
  const initialReadiness = computeStarterPackReadiness({
    channel: "whatsapp",
    existing: currentTemplates.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      rejectionReason: t.rejectionReason,
      metaTemplateId: t.metaTemplateId,
    })),
  });

  if (!syncRes.syncedFromMeta && (!syncRes.ok || isPermissionOrConnectionError(syncRes.code, syncRes.error || syncRes.message))) {
    const rawMsg =
      syncRes.error ||
      syncRes.message ||
      "Connect WhatsApp Business with template management permissions to auto-submit templates.";
    return {
      channel: "whatsapp",
      syncedFromMeta: false,
      syncMessage: rawMsg,
      submitted: [],
      skipped: [],
      failed: [],
      permissionIssue: {
        message: rawMsg,
        reconnectUrl: "/settings?tab=channels",
        guidance: explainMetaTemplateRejection(rawMsg),
      },
      readiness: initialReadiness,
      whatsappTemplates: currentTemplates,
    };
  }

  const filterKeys =
    params.templateKeys && params.templateKeys.length > 0 ? new Set(params.templateKeys) : null;
  const existingNames = new Set(currentTemplates.map((t) => t.name.toLowerCase()));
  const submitted: ProvisionChannelResult["submitted"] = [];
  const skipped: ProvisionChannelResult["skipped"] = [];
  const failed: ProvisionChannelResult["failed"] = [];
  let latestTemplates = currentTemplates;

  for (const row of initialReadiness.rows) {
    const def = row.definition;
    if (filterKeys && !filterKeys.has(def.key)) continue;

    if (row.state === "approved" || row.state === "pending") {
      skipped.push({
        key: def.key,
        name: row.matchedName || def.name,
        reason:
          row.state === "approved" ? "Already approved by Meta" : "Already pending Meta review",
      });
      continue;
    }

    if ((row.state === "rejected" || row.state === "paused") && !params.retryRejected) {
      skipped.push({
        key: def.key,
        name: row.matchedName || def.name,
        reason: `Needs review (${row.state}); use Edit & resubmit to send a new version`,
      });
      continue;
    }

    const isRetry = row.state === "rejected" || row.state === "paused";
    const submitName = resolveVersionedName({
      definition: def,
      matchedName: row.matchedName,
      existingNames,
      isRetry,
    });
    const submitBodyText = isRetry ? def.strictBodyText : def.bodyText;
    const submitExampleValues = isRetry ? def.strictExampleValues : def.exampleValues;
    const submitFooterText = isRetry ? undefined : def.footerText;

    const lint = lintMetaTemplateDraft({
      platform: "whatsapp",
      name: submitName,
      category: def.category,
      bodyText: submitBodyText,
      exampleValues: submitExampleValues,
      footerText: submitFooterText,
    });
    if (!lint.canSubmit) {
      const msg = lint.issues[0]?.message || "Starter template failed pre-submit lint check.";
      failed.push({
        key: def.key,
        name: submitName,
        error: msg,
        guidance: explainMetaTemplateRejection(msg),
      });
      continue;
    }

    const createRes = await createMerchantWhatsAppTemplate(params.userId, {
      name: submitName,
      category: def.category,
      language: def.whatsappLanguage,
      headerFormat: "NONE",
      bodyText: submitBodyText,
      bodyExamples: [...submitExampleValues],
      ...(submitFooterText ? { footerText: submitFooterText } : {}),
      buttons: [],
    });

    if (!createRes.ok || !createRes.template) {
      const errText = createRes.error || "Meta could not accept this template.";
      failed.push({
        key: def.key,
        name: submitName,
        error: errText,
        guidance: explainMetaTemplateRejection(errText),
      });
      if (isPermissionOrConnectionError(createRes.code, errText)) {
        const finalReadiness = computeStarterPackReadiness({
          channel: "whatsapp",
          existing: latestTemplates.map((t) => ({
            id: t.id,
            name: t.name,
            status: t.status,
            rejectionReason: t.rejectionReason,
            metaTemplateId: t.metaTemplateId,
          })),
        });
        return {
          channel: "whatsapp",
          syncedFromMeta: syncRes.syncedFromMeta,
          syncMessage: syncRes.message,
          submitted,
          skipped,
          failed,
          permissionIssue: {
            message: errText,
            reconnectUrl: "/settings?tab=channels",
            guidance: explainMetaTemplateRejection(errText),
          },
          readiness: finalReadiness,
          whatsappTemplates: latestTemplates,
        };
      }
      continue;
    }

    existingNames.add(createRes.template.name.toLowerCase());
    submitted.push({
      key: def.key,
      name: createRes.template.name,
      status: createRes.template.status,
    });
    if (createRes.templates) {
      latestTemplates = createRes.templates;
    }
  }

  const finalReadiness = computeStarterPackReadiness({
    channel: "whatsapp",
    existing: latestTemplates.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      rejectionReason: t.rejectionReason,
      metaTemplateId: t.metaTemplateId,
    })),
  });

  return {
    channel: "whatsapp",
    syncedFromMeta: syncRes.syncedFromMeta,
    syncMessage: syncRes.message,
    submitted,
    skipped,
    failed,
    readiness: finalReadiness,
    whatsappTemplates: latestTemplates,
  };
}

async function provisionMessengerStarterTemplates(params: {
  userId: string;
  templateKeys?: ReadonlyArray<MetaTemplateTriggerKey> | undefined;
  retryRejected: boolean;
}): Promise<ProvisionChannelResult> {
  const syncRes = await syncMessengerUtilityTemplates(params.userId);
  const currentTemplates = syncRes.templates;
  const initialReadiness = computeStarterPackReadiness({
    channel: "messenger",
    existing: currentTemplates.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      rejectionReason: t.rejectionReason,
      metaTemplateId: t.metaTemplateId,
    })),
  });

  if (!syncRes.ok) {
    const rawMsg =
      syncRes.error ||
      syncRes.message ||
      "Connect your Facebook Page with page_utility_messaging permission to submit utility templates.";
    return {
      channel: "messenger",
      syncedFromMeta: false,
      syncMessage: rawMsg,
      submitted: [],
      skipped: [],
      failed: [],
      permissionIssue: {
        message: rawMsg,
        reconnectUrl: "/settings?tab=channels",
        guidance: explainMetaTemplateRejection(rawMsg),
      },
      readiness: initialReadiness,
      messengerTemplates: currentTemplates,
    };
  }

  const filterKeys =
    params.templateKeys && params.templateKeys.length > 0 ? new Set(params.templateKeys) : null;
  const existingNames = new Set(
    currentTemplates.filter((t) => Boolean(t.metaTemplateId)).map((t) => t.name.toLowerCase()),
  );
  const submitted: ProvisionChannelResult["submitted"] = [];
  const skipped: ProvisionChannelResult["skipped"] = [];
  const failed: ProvisionChannelResult["failed"] = [];

  for (const row of initialReadiness.rows) {
    const def = row.definition;
    if (filterKeys && !filterKeys.has(def.key)) continue;

    if (row.state === "approved" || row.state === "pending") {
      skipped.push({
        key: def.key,
        name: row.matchedName || def.name,
        reason:
          row.state === "approved" ? "Already approved by Meta" : "Already pending Meta review",
      });
      continue;
    }

    if ((row.state === "rejected" || row.state === "paused") && !params.retryRejected) {
      skipped.push({
        key: def.key,
        name: row.matchedName || def.name,
        reason: `Needs review (${row.state}); resubmit with a new version`,
      });
      continue;
    }

    const isRetry = row.state === "rejected" || row.state === "paused";
    const submitName = resolveVersionedName({
      definition: def,
      matchedName: row.matchedName,
      existingNames,
      isRetry,
    });
    const submitBodyText = isRetry ? def.strictBodyText : def.bodyText;
    const submitExampleValues = isRetry ? def.strictExampleValues : def.exampleValues;

    const lint = lintMetaTemplateDraft({
      platform: "messenger",
      name: submitName,
      category: def.category,
      bodyText: submitBodyText,
      exampleValues: submitExampleValues,
    });
    if (!lint.canSubmit) {
      const msg = lint.issues[0]?.message || "Starter template failed Messenger utility lint check.";
      failed.push({
        key: def.key,
        name: submitName,
        error: msg,
        guidance: explainMetaTemplateRejection(msg),
      });
      continue;
    }

    const createRes = await createOrSubmitMessengerUtilityTemplate({
      userId: params.userId,
      pageId: syncRes.pageId || undefined,
      name: submitName,
      language: def.messengerLanguage,
      bodyText: submitBodyText,
      exampleValues: [...submitExampleValues],
      source: "library",
    });

    if (!createRes.ok || !createRes.template) {
      const errText = createRes.error || "Meta could not accept this Messenger utility template.";
      failed.push({
        key: def.key,
        name: submitName,
        error: errText,
        guidance: explainMetaTemplateRejection(errText),
      });
      if (isPermissionOrConnectionError(createRes.structuredError?.code, errText)) {
        const latestTemplates = await listMessengerUtilityTemplates(params.userId);
        return {
          channel: "messenger",
          syncedFromMeta: syncRes.syncedFromMeta,
          syncMessage: syncRes.message,
          submitted,
          skipped,
          failed,
          permissionIssue: {
            message: errText,
            reconnectUrl: "/settings?tab=channels",
            guidance: explainMetaTemplateRejection(errText),
          },
          readiness: computeStarterPackReadiness({
            channel: "messenger",
            existing: latestTemplates.map((t) => ({
              id: t.id,
              name: t.name,
              status: t.status,
              rejectionReason: t.rejectionReason,
              metaTemplateId: t.metaTemplateId,
            })),
          }),
          messengerTemplates: latestTemplates,
        };
      }
      continue;
    }

    if (!createRes.template.metaTemplateId && createRes.template.rejectionReason) {
      const errText = createRes.template.rejectionReason;
      failed.push({
        key: def.key,
        name: submitName,
        error: errText,
        guidance: explainMetaTemplateRejection(errText),
      });
      if (isPermissionOrConnectionError(undefined, errText)) {
        const latestTemplates = await listMessengerUtilityTemplates(params.userId);
        return {
          channel: "messenger",
          syncedFromMeta: syncRes.syncedFromMeta,
          syncMessage: syncRes.message,
          submitted,
          skipped,
          failed,
          permissionIssue: {
            message: errText,
            reconnectUrl: "/settings?tab=channels",
            guidance: explainMetaTemplateRejection(errText),
          },
          readiness: computeStarterPackReadiness({
            channel: "messenger",
            existing: latestTemplates.map((t) => ({
              id: t.id,
              name: t.name,
              status: t.status,
              rejectionReason: t.rejectionReason,
              metaTemplateId: t.metaTemplateId,
            })),
          }),
          messengerTemplates: latestTemplates,
        };
      }
      continue;
    }

    existingNames.add(createRes.template.name.toLowerCase());
    submitted.push({
      key: def.key,
      name: createRes.template.name,
      status: createRes.template.status,
    });
  }

  const latestTemplates = await listMessengerUtilityTemplates(params.userId);
  const finalReadiness = computeStarterPackReadiness({
    channel: "messenger",
    existing: latestTemplates.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.status,
      rejectionReason: t.rejectionReason,
      metaTemplateId: t.metaTemplateId,
    })),
  });

  return {
    channel: "messenger",
    syncedFromMeta: syncRes.syncedFromMeta,
    syncMessage: syncRes.message,
    submitted,
    skipped,
    failed,
    readiness: finalReadiness,
    messengerTemplates: latestTemplates,
  };
}

export async function provisionStarterMetaTemplates(
  userId: string,
  options?: {
    channels?: ReadonlyArray<StarterTemplateChannel> | undefined;
    templateKeys?: ReadonlyArray<MetaTemplateTriggerKey> | undefined;
    retryRejected?: boolean | undefined;
  },
): Promise<ProvisionStarterTemplatesResult> {
  const requestedChannels: StarterTemplateChannel[] =
    options?.channels && options.channels.length > 0
      ? [...new Set(options.channels)]
      : ["whatsapp", "messenger"];
  const retryRejected = Boolean(options?.retryRejected);

  const validKeys = new Set(META_STARTER_TEMPLATE_PACK.map((t) => t.key));
  const templateKeys = options?.templateKeys?.filter((k): k is MetaTemplateTriggerKey =>
    validKeys.has(k),
  );

  const channels: Partial<Record<StarterTemplateChannel, ProvisionChannelResult>> = {};
  const parts: string[] = [];

  for (const channel of requestedChannels) {
    const result =
      channel === "whatsapp"
        ? await provisionWhatsAppStarterTemplates({ userId, templateKeys, retryRejected })
        : await provisionMessengerStarterTemplates({ userId, templateKeys, retryRejected });
    channels[channel] = result;

    const label = channel === "whatsapp" ? "WhatsApp" : "Messenger";
    if (result.permissionIssue) {
      parts.push(`${label}: reconnect required to submit templates.`);
    } else if (result.submitted.length > 0) {
      parts.push(
        `${label}: submitted ${result.submitted.length} template${result.submitted.length === 1 ? "" : "s"} for Meta review.`,
      );
    } else if (result.failed.length > 0) {
      parts.push(
        `${label}: ${result.failed.length} template${result.failed.length === 1 ? "" : "s"} could not be submitted.`,
      );
    } else {
      parts.push(`${label}: starter pack already synced (${result.readiness.approvedCount}/${result.readiness.total} approved).`);
    }
  }

  const anyPermissionIssue = Object.values(channels).some((c) => Boolean(c?.permissionIssue));
  const anySubmitted = Object.values(channels).some((c) => (c?.submitted.length ?? 0) > 0);
  const anyFailed = Object.values(channels).some((c) => (c?.failed.length ?? 0) > 0);

  return {
    ok: anySubmitted || (!anyPermissionIssue && !anyFailed),
    channels,
    summary: parts.join(" "),
  };
}
