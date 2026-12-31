// Extracted from api.server.ts — behaviour unchanged.
import {
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  serializeMediaToken,
  type PendingStorefrontInquiry,
} from "../../../lib/storefront-types";
import { parseTikTokDirectMessageEvent } from "../../../lib/tiktok-dm";
import {
  APP_ID_PATTERN,
  StrictInstagramDirectWebhookPayloadSchema,
  StrictMetaWebhookPayloadSchema,
  StrictWhatsAppWebhookPayloadSchema,
  type StrictWhatsAppWebhookPayload,
  redactWebhookAuditPayload,
} from "../../../lib/webhook-security";
import { recordWebhookEvent } from "../../enterprise-store.server";
import { resolveAuthorizedMerchantWhatsAppCredentials } from "../../merchant-whatsapp.server";
import {
  ingestPaidLeadRecord,
  reconcileUtilityDispatchWebhook,
  recordInboundWebhookAssetEvent,
  recordUtilityPolicyDecision,
  setMessagingConsentRecord,
  updateMessengerTemplateReviewStatus,
  upsertIncomingPageMention,
} from "../../meta-platform.server";
import {
  isInboundMessengerOptOutText,
  maskMessengerRecipientId,
  normalizeMessengerTemplateStatus,
} from "../../../lib/messenger-utility";
import {
  ingestSocialCommentWebhook,
  mirrorSocialCommentReplyToInbox,
} from "../../social-leads.server";
import {
  addPendingInquiry,
  findTenantByMetaChannelId,
  findTenantByTikTokOpenId,
  findTenantByWhatsAppMetadata,
  getTenantBusinessTikTok,
  getTenantChannels,
  getSupabaseAdminConfig,
  isWorkspaceSuspended,
  reconcileInboxMessageDeliveryReceipt,
  saveTenantExternalContactIdentity,
  type TenantSocialChannels,
  updateTenantThreadMeta,
  upsertTenantChannels,
} from "../../storefront-store.server";
import {
  findTikTokCommentFromVideo,
  getTikTokRuntimeConfig,
  verifyTikTokBusinessWebhookSignature,
} from "../../tiktok.server";
import { drainLimit } from "./service";
import {
  WebhookDurabilityError,
  claimDurableWebhookEventIdempotency,
  drainWebhookQueue,
  enqueueVerifiedWebhookBatch,
  readBoundedRawBodyBytes,
  recordWebhookSecurityReject,
  recoverStuckWebhookJobs,
  registerWebhookJobExecutor,
  resolveExpectedWebhookSecrets,
  sha256Hex,
  type EnqueueVerifiedWebhookItemInput,
  validateWebhookContentType,
  verifyXHubSignature256RawBytes,
} from "../../webhook-reliability.server";
import crypto from "node:crypto";
import { Type } from "@google/genai";
import { jsonResponse, safeTimingEqual } from "../../shared/http.server";
import {
  applyWhatsAppTemplateStatusWebhook,
  applyWhatsAppWebhookDeliveryStatuses,
  handleWhatsAppInboundConsentKeywords,
} from "../../whatsapp-templates.server";
import {
  WhatsAppWebhookMessage,
  buildVerifiedWebhookChallengeResponse,
  getWebhookPlatformSettings,
  ingestWhatsAppMediaToTenantStore,
  isAsyncWebhookMode,
  lookupTenantByPhoneFromSupabasePostgres,
  normalizeMime,
  phoneTail10,
  resolveTenantBySlug,
  tryMirrorInquiryToSupabaseAdmin,
} from "../../api.server";

function resolveWebhookEventTenant(
  scopedTenant: { userId: string; slug: string } | null,
  items: readonly EnqueueVerifiedWebhookItemInput[],
): { tenantUserId: string; tenantSlug: string } | null {
  if (scopedTenant) {
    return { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug };
  }
  const unique = new Map<string, string>();
  for (const item of items) {
    if (item.tenantUserId) {
      unique.set(item.tenantUserId, item.tenantSlug || "");
    }
  }
  if (unique.size === 1) {
    const [tenantUserId, tenantSlug] = Array.from(unique.entries())[0]!;
    return { tenantUserId, tenantSlug };
  }
  return null;
}

export async function handleWhatsAppWebhookGet(
  request: Request,
  tenantSlug?: string,
  explicitAppId?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const appIdParam = (explicitAppId ?? url.searchParams.get("app_id") ?? "").trim();

  if (appIdParam && !APP_ID_PATTERN.test(appIdParam)) {
    return new Response("Invalid webhook app_id", { status: 400 });
  }

  let expectedToken = "";
  if (appIdParam) {
    const waScopedToken = process.env[`WHATSAPP_VERIFY_TOKEN_${appIdParam}`]?.trim() ?? "";
    const waPrimaryMatch =
      process.env["WHATSAPP_APP_ID"]?.trim() === appIdParam
        ? (process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ?? "")
        : "";
    const metaScopedToken = process.env[`META_VERIFY_TOKEN_${appIdParam}`]?.trim() ?? "";
    const metaPrimaryMatch =
      process.env["META_APP_ID"]?.trim() === appIdParam
        ? (process.env["META_VERIFY_TOKEN"]?.trim() ?? "")
        : "";
    expectedToken =
      waScopedToken ||
      waPrimaryMatch ||
      metaScopedToken ||
      metaPrimaryMatch ||
      process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ||
      "";
  } else {
    expectedToken = process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ?? "";
    if (
      !expectedToken &&
      ["1", "true", "yes"].includes(
        (process.env["WHATSAPP_USE_META_APP_SECRET"] ?? "").trim().toLowerCase(),
      )
    ) {
      expectedToken = process.env["META_VERIFY_TOKEN"]?.trim() ?? "";
    }
  }

  if (tenantSlug) {
    const cleanSlug = tenantSlug.toLowerCase().trim();
    const tenant = await resolveTenantBySlug(cleanSlug);
    if (!tenant) {
      return new Response("Unknown business webhook endpoint", { status: 404 });
    }
    const tenantToken = tenant.channels?.whatsapp?.verifyToken?.trim();
    if (tenantToken) {
      expectedToken = tenantToken;
    }
  }

  if (!expectedToken) {
    return new Response("WHATSAPP_VERIFY_TOKEN not configured", { status: 503 });
  }

  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }

  return new Response("Verification failed", { status: 403 });
}

export async function extractWhatsAppMessageBody(
  msg: WhatsAppWebhookMessage,
  mediaCtx?: { userId: string; accessToken: string },
): Promise<string> {
  const directText = msg.text?.body?.trim();
  if (directText) return directText;

  const buttonText = msg.button?.text?.trim();
  if (buttonText) return buttonText;

  const interactiveReply =
    msg.interactive?.button_reply?.title?.trim() || msg.interactive?.list_reply?.title?.trim();
  if (interactiveReply) return interactiveReply;

  if (msg.image?.id && mediaCtx) {
    const token = await ingestWhatsAppMediaToTenantStore({
      userId: mediaCtx.userId,
      mediaId: msg.image.id,
      kind: "image",
      fallbackMime: normalizeMime(msg.image.mime_type) || "image/jpeg",
      label: "WhatsApp photo",
      accessToken: mediaCtx.accessToken,
    });
    const caption = msg.image.caption?.trim() || "";
    if (token) {
      return caption ? `${token}\n${caption}` : token;
    }
  }

  if (msg.audio?.id && mediaCtx) {
    const label = msg.audio.voice ? "WhatsApp voice note" : "WhatsApp audio";
    const token = await ingestWhatsAppMediaToTenantStore({
      userId: mediaCtx.userId,
      mediaId: msg.audio.id,
      kind: "audio",
      fallbackMime: normalizeMime(msg.audio.mime_type) || "audio/ogg",
      label,
      accessToken: mediaCtx.accessToken,
    });
    if (token) return token;
  }

  const mediaCaption =
    msg.image?.caption?.trim() || msg.video?.caption?.trim() || msg.document?.caption?.trim();
  if (mediaCaption) return mediaCaption;

  if (msg.order?.product_items?.length) {
    const summary = msg.order.product_items
      .map((item) => `${item.quantity ?? 1} × ${item.product_retailer_id || "item"}`)
      .join(", ");
    return msg.order.text?.trim()
      ? `${msg.order.text.trim()} (${summary})`
      : `WhatsApp order: ${summary}`;
  }

  if (msg.document?.filename) {
    return `[Document: ${msg.document.filename}]`;
  }

  if (msg.audio) {
    return msg.audio.voice ? "[Voice note sent on WhatsApp]" : "[Audio message sent on WhatsApp]";
  }

  if (msg.image) {
    return "[Photo sent on WhatsApp]";
  }

  if (msg.type) {
    return `[${msg.type} message on WhatsApp]`;
  }

  return "";
}

export async function executeVerifiedWebhookJob(params: {
  job: {
    provider:
      | "facebook_page"
      | "instagram_via_meta"
      | "instagram_direct"
      | "whatsapp_waba"
      | "tiktok"
      | "paystack";
    assetId: string;
    tenantUserId: string;
    tenantSlug: string;
    eventKind: string;
    field: string;
  };
  payload: Record<string, unknown>;
}): Promise<{ ingested: number }> {
  const { job, payload } = params;
  if (job.provider === "tiktok") {
    return { ingested: 0 };
  }
  if (job.provider === "paystack") {
    const rawBody = typeof payload["rawBody"] === "string" ? payload["rawBody"] : "";
    if (!rawBody) {
      throw new Error("Queued Paystack webhook job is missing rawBody payload.");
    }
    const { processPaystackWebhookPayload } = await import("../payments/handlers");
    const outcome = await processPaystackWebhookPayload(rawBody);
    if (outcome.status === "failed") {
      throw new Error(outcome.errorMessage || "Failed to process queued Paystack webhook.");
    }
    return { ingested: 1 };
  }

  if (job.eventKind === "wa.message") {
    const msg = payload["msg"] as WhatsAppWebhookMessage;
    const senderName = String(payload["senderName"] || msg.from || "WhatsApp Customer");
    const wabaId = typeof payload["wabaId"] === "string" ? payload["wabaId"] : undefined;
    const tenantChannels = await getTenantChannels(job.tenantUserId);
    const waCreds = await resolveAuthorizedMerchantWhatsAppCredentials(job.tenantUserId, {
      channels: tenantChannels,
      requireMessagingCapability: false,
    });
    const mediaAccessToken =
      waCreds.ok && (!job.assetId || waCreds.credentials.phoneNumberId === job.assetId)
        ? waCreds.credentials.accessToken
        : "";
    const textBody = await extractWhatsAppMessageBody(msg, {
      userId: job.tenantUserId,
      accessToken: mediaAccessToken,
    });
    let ingested = 0;
    if (textBody) {
      const senderPhone = msg.from ? normalizeNigerianWhatsApp(msg.from) : "";
      const waAssetId = job.assetId || tenantChannels?.whatsapp?.phoneNumberId;
      const identity = msg.from
        ? await saveTenantExternalContactIdentity({
            userId: job.tenantUserId,
            channelOrProvider: "whatsapp",
            assetId: waAssetId,
            providerScopedId: msg.from,
            displayName: senderName,
            phone: senderPhone || msg.from,
          })
        : null;
      await handleWhatsAppInboundConsentKeywords({
        userId: job.tenantUserId,
        senderPhone: senderPhone || msg.from || "",
        senderName,
        body: textBody,
      }).catch(() => undefined);
      const inquiry: PendingStorefrontInquiry = {
        id: `wa_${crypto.randomUUID()}`,
        slug: job.tenantSlug,
        userId: job.tenantUserId,
        customerName: senderName,
        ...(senderPhone ? { customerPhone: senderPhone } : {}),
        ...(identity
          ? {
              customerIdentityId: identity.id,
              provider: identity.provider,
              assetId: identity.assetId,
              externalCustomerId: identity.providerScopedId,
            }
          : {}),
        channel: "WhatsApp",
        sectionTitle: "WhatsApp message",
        body: textBody,
        createdAt: new Date().toISOString(),
        syncedToSupabase: false,
      };
      inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
      await addPendingInquiry(inquiry);
      if (!inquiry.syncedToSupabase && getSupabaseAdminConfig()) {
        await recordWebhookEvent({
          provider: "whatsapp",
          eventType: "whatsapp.inbox_mirror_failed",
          tenantUserId: job.tenantUserId,
          tenantSlug: job.tenantSlug,
          status: "failed",
          httpStatus: 200,
          signatureVerified: true,
          payloadSummary: `WhatsApp message queued for client sync retry (direct inbox mirror failed for asset=${job.assetId})`,
          rawPayload: "",
          errorMessage: "Could not mirror WhatsApp message directly into inbox messages table.",
        }).catch(() => undefined);
      }
      if (inquiry.syncedToSupabase && inquiry.conversationId) {
        await updateTenantThreadMeta(job.tenantUserId, inquiry.conversationId, {
          lastCustomerMessageAt: inquiry.createdAt,
          statusLabel: "needs_action",
        }).catch(() => undefined);
      }
      ingested = 1;
    }
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: wabaId || tenantChannels?.whatsapp?.wabaId || undefined,
      eventType: "whatsapp.message",
      field: job.field || "messages",
    }).catch(() => undefined);
    return { ingested };
  }

  if (job.eventKind === "wa.change") {
    const wabaId = typeof payload["wabaId"] === "string" ? payload["wabaId"] : undefined;
    const statuses = Array.isArray(payload["statuses"])
      ? (payload["statuses"] as Array<Record<string, unknown>>)
      : [];
    const rawValue =
      payload["rawValue"] && typeof payload["rawValue"] === "object"
        ? (payload["rawValue"] as Record<string, unknown>)
        : null;

    if (statuses.length > 0) {
      await applyWhatsAppWebhookDeliveryStatuses({
        userId: job.tenantUserId,
        statuses,
      }).catch(() => undefined);

      for (const st of statuses) {
        const wamid = typeof st["id"] === "string" ? st["id"].trim() : "";
        const rawStatus = typeof st["status"] === "string" ? st["status"].trim().toLowerCase() : "";
        const mappedStatus =
          rawStatus === "sent" || rawStatus === "delivered" || rawStatus === "read" || rawStatus === "failed"
            ? rawStatus
            : null;
        if (!wamid || !mappedStatus) continue;
        const tsNum =
          typeof st["timestamp"] === "string"
            ? Number.parseInt(st["timestamp"], 10)
            : typeof st["timestamp"] === "number"
              ? st["timestamp"]
              : NaN;
        const timestampIso = Number.isFinite(tsNum)
          ? new Date(tsNum * 1000).toISOString()
          : new Date().toISOString();
        const errs = Array.isArray(st["errors"]) ? (st["errors"] as Array<Record<string, unknown>>) : [];
        const firstErr = errs[0];
        const errorCode =
          firstErr && (typeof firstErr["code"] === "number" || typeof firstErr["code"] === "string")
            ? String(firstErr["code"])
            : undefined;
        const errorMessage =
          firstErr && typeof firstErr["title"] === "string"
            ? firstErr["title"]
            : firstErr && typeof firstErr["message"] === "string"
              ? firstErr["message"]
              : undefined;
        await reconcileInboxMessageDeliveryReceipt({
          userId: job.tenantUserId,
          provider: "whatsapp",
          status: mappedStatus,
          timestampIso,
          providerMessageIds: [wamid],
          errorCode,
          errorMessage,
        }).catch(() => undefined);
      }
    }

    if (
      rawValue &&
      (job.field === "message_template_status_update" ||
        job.field === "message_template_category_update" ||
        rawValue["message_template_id"] !== undefined ||
        rawValue["message_template_name"] !== undefined)
    ) {
      await applyWhatsAppTemplateStatusWebhook({
        userId: job.tenantUserId,
        rawValue,
      }).catch(() => undefined);
    }

    const tenantChannels = await getTenantChannels(job.tenantUserId);
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: wabaId || tenantChannels?.whatsapp?.wabaId || undefined,
      eventType: `whatsapp.${job.field || "messages"}`,
      field: job.field || "messages",
    }).catch(() => undefined);
    return { ingested: 0 };
  }

  const metaProvider:
    "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba" = job.provider;
  const isInstagram = metaProvider === "instagram_via_meta" || metaProvider === "instagram_direct";
  const channelKind: "Instagram" | "Facebook" = isInstagram ? "Instagram" : "Facebook";
  const storeChannelKey: "instagram" | "facebook" = isInstagram ? "instagram" : "facebook";

  const recordMetaAssetEvent = async () => {
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: isInstagram ? "instagram_account" : "facebook_page",
      providerKey: metaProvider,
      targetId: job.assetId,
      eventType: `${storeChannelKey}.${job.field}`,
      field: job.field,
    }).catch(() => undefined);
  };

  if (job.eventKind === "meta.dm") {
    const ev = payload["ev"] as {
      sender?: { id?: string; username?: string; name?: string };
      optin?: {
        ref?: string;
        notification_messages_token?: string;
        notification_messages_status?: string;
      };
      postback?: { mid?: string; title?: string; payload?: string };
      reaction?: { mid?: string; action?: string; reaction?: string; emoji?: string };
      delivery?: { mids?: string[]; watermark?: number; seq?: number };
      read?: { watermark?: number; seq?: number };
      message?: {
        text?: string;
        is_echo?: boolean;
        attachments?: Array<{ type?: string; payload?: { url?: string } }>;
      };
    };
    const senderId = ev.sender?.id?.trim() ?? "";
    if (ev.optin && senderId) {
      const stopped =
        (ev.optin.notification_messages_status || "").toUpperCase() === "STOP_NOTIFICATIONS";
      await setMessagingConsentRecord({
        userId: job.tenantUserId,
        channel: isInstagram ? "instagram" : "messenger",
        contactKey: senderId,
        purpose: "transactional_utility",
        source: stopped ? "meta_webhook_optout" : "meta_webhook_optin",
        granted: !stopped,
      }).catch(() => undefined);
      if (!isInstagram) {
        await recordUtilityPolicyDecision(job.tenantUserId, {
          action: "webhook_reconcile",
          pageId: job.assetId,
          recipientMasked: maskMessengerRecipientId(senderId),
          outcome: stopped ? "blocked_opted_out" : "allowed_provider_accepted",
          allowed: !stopped,
          reason: stopped
            ? "Customer disabled Messenger notification messages via optin webhook."
            : "Customer opted in to Messenger utility notifications via optin webhook.",
        }).catch(() => undefined);
      }
    }

    if (ev.delivery) {
      const deliveryTs =
        typeof ev.delivery.watermark === "number" && Number.isFinite(ev.delivery.watermark)
          ? new Date(ev.delivery.watermark).toISOString()
          : new Date().toISOString();
      await reconcileInboxMessageDeliveryReceipt({
        userId: job.tenantUserId,
        provider: storeChannelKey,
        status: "delivered",
        timestampIso: deliveryTs,
        providerMessageIds: ev.delivery.mids,
        watermarkMs: ev.delivery.watermark,
        senderScopedId: senderId || undefined,
      }).catch(() => undefined);
    }

    if (!isInstagram && ev.delivery) {
      const recipientHash = senderId
        ? sha256Hex(`${job.assetId}:${senderId}`).slice(0, 32)
        : undefined;
      const rec = await reconcileUtilityDispatchWebhook({
        userId: job.tenantUserId,
        pageId: job.assetId,
        eventType: "delivery",
        mids: ev.delivery.mids,
        watermarkMs: ev.delivery.watermark,
        recipientIdHash: recipientHash,
      }).catch(() => ({ updatedCount: 0, updatedRecords: [] }));
      if (rec.updatedCount > 0) {
        await recordUtilityPolicyDecision(job.tenantUserId, {
          action: "webhook_reconcile",
          pageId: job.assetId,
          recipientMasked: senderId ? maskMessengerRecipientId(senderId) : undefined,
          outcome: "allowed_provider_accepted",
          allowed: true,
          reason: `Reconciled confirmed Messenger delivery for ${rec.updatedCount} dispatch record(s).`,
          dispatchId: rec.updatedRecords[0]?.id,
        }).catch(() => undefined);
      }
    }

    if (ev.read) {
      const readTs =
        typeof ev.read.watermark === "number" && Number.isFinite(ev.read.watermark)
          ? new Date(ev.read.watermark).toISOString()
          : new Date().toISOString();
      await reconcileInboxMessageDeliveryReceipt({
        userId: job.tenantUserId,
        provider: storeChannelKey,
        status: "read",
        timestampIso: readTs,
        watermarkMs: ev.read.watermark,
        senderScopedId: senderId || undefined,
      }).catch(() => undefined);
    }

    if (!isInstagram && ev.read) {
      const recipientHash = senderId
        ? sha256Hex(`${job.assetId}:${senderId}`).slice(0, 32)
        : undefined;
      await reconcileUtilityDispatchWebhook({
        userId: job.tenantUserId,
        pageId: job.assetId,
        eventType: "read",
        watermarkMs: ev.read.watermark,
        recipientIdHash: recipientHash,
      }).catch(() => undefined);
    }

    let ingested = 0;
    if (!ev.message?.is_echo && senderId && senderId !== job.assetId) {
      const mediaTokens: string[] = [];
      for (const att of ev.message?.attachments ?? []) {
        const attUrl = att.payload?.url?.trim() ?? "";
        if (attUrl && isSafeHttpOrLocalUrl(attUrl)) {
          if (att.type === "image") {
            mediaTokens.push(
              serializeMediaToken({
                kind: "image",
                url: attUrl,
                mimeType: "image/jpeg",
                label: `${channelKind} image`,
              }),
            );
          } else if (att.type === "audio") {
            mediaTokens.push(
              serializeMediaToken({
                kind: "audio",
                url: attUrl,
                mimeType: "audio/mp4",
                label: `${channelKind} voice note`,
              }),
            );
          }
        }
      }
      const rawText = ev.message?.text?.trim() || "";
      if (!isInstagram && isInboundMessengerOptOutText(rawText)) {
        await setMessagingConsentRecord({
          userId: job.tenantUserId,
          channel: "messenger",
          contactKey: senderId,
          purpose: "transactional_utility",
          source: "meta_webhook_stop_keyword",
          granted: false,
        }).catch(() => undefined);
        await recordUtilityPolicyDecision(job.tenantUserId, {
          action: "webhook_reconcile",
          pageId: job.assetId,
          recipientMasked: maskMessengerRecipientId(senderId),
          outcome: "blocked_opted_out",
          allowed: false,
          reason: "Customer replied with opt-out keyword; Messenger utility messages blocked.",
        }).catch(() => undefined);
      }
      const fallbackAtt =
        !rawText && mediaTokens.length === 0 && ev.message?.attachments?.length
          ? `[${ev.message.attachments[0]?.type || "media"} sent on ${channelKind}]`
          : "";
      const postbackText =
        !rawText && mediaTokens.length === 0 && !fallbackAtt && ev.postback
          ? (() => {
              const label = ev.postback.title?.trim() || ev.postback.payload?.trim() || "";
              return label ? `Button reply: ${label}` : "";
            })()
          : "";
      const reactionText =
        !rawText &&
        mediaTokens.length === 0 &&
        !fallbackAtt &&
        !postbackText &&
        ev.reaction &&
        ev.reaction.action !== "unreact"
          ? `Reacted ${ev.reaction.emoji?.trim() || ev.reaction.reaction?.trim() || "❤️"} to your message`
          : "";
      const textBody = [...mediaTokens, rawText || fallbackAtt || postbackText || reactionText]
        .filter(Boolean)
        .join("\n");
      if (textBody) {
        const senderHandle = ev.sender?.username
          ? `@${ev.sender.username.replace(/^@/, "")}`
          : undefined;
        const explicitSenderName = ev.sender?.name?.trim() || senderHandle || "";
        const fallbackCustomerName = `${channelKind} ${senderId.slice(-6)}`;
        const identity = await saveTenantExternalContactIdentity({
          userId: job.tenantUserId,
          channelOrProvider: channelKind,
          assetId: job.assetId,
          providerScopedId: senderId,
          displayName: explicitSenderName,
          handle: senderHandle,
        });
        const customerName =
          explicitSenderName || identity?.displayName?.trim() || fallbackCustomerName;
        const inquiry: PendingStorefrontInquiry = {
          id: `meta_${crypto.randomUUID()}`,
          slug: job.tenantSlug,
          userId: job.tenantUserId,
          customerName,
          ...(identity
            ? {
                customerIdentityId: identity.id,
                provider: identity.provider,
                assetId: identity.assetId,
                externalCustomerId: identity.providerScopedId,
                ...(senderHandle ? { customerHandle: senderHandle } : {}),
              }
            : {}),
          channel: channelKind,
          sectionTitle: `${channelKind} message`,
          body: textBody,
          createdAt: new Date().toISOString(),
          syncedToSupabase: false,
        };
        inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
        await addPendingInquiry(inquiry);
        if (!inquiry.syncedToSupabase && getSupabaseAdminConfig()) {
          await recordWebhookEvent({
            provider: "meta",
            eventType: `${storeChannelKey}.inbox_mirror_failed`,
            tenantUserId: job.tenantUserId,
            tenantSlug: job.tenantSlug,
            status: "failed",
            httpStatus: 200,
            signatureVerified: true,
            payloadSummary: `${channelKind} message queued for client sync retry (direct inbox mirror failed for asset=${job.assetId})`,
            rawPayload: "",
            errorMessage: `Could not mirror ${channelKind} message directly into inbox messages table.`,
          }).catch(() => undefined);
        }
        if (inquiry.syncedToSupabase && inquiry.conversationId) {
          await updateTenantThreadMeta(job.tenantUserId, inquiry.conversationId, {
            lastCustomerMessageAt: inquiry.createdAt,
            statusLabel: "needs_action",
          }).catch(() => undefined);
        }
        ingested = 1;
      }
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.template_status") {
    const tplVal = payload["val"] as {
      event?: string;
      message_template_id?: string | number;
      message_template_name?: string;
      message_template_category?: string;
      new_category?: string;
      reason?: string;
    };
    const newCategory = (
      tplVal.new_category ||
      tplVal.message_template_category ||
      ""
    ).toUpperCase();
    const recategorizedNonUtility = Boolean(newCategory && newCategory !== "UTILITY");
    const status = recategorizedNonUtility
      ? "REJECTED"
      : normalizeMessengerTemplateStatus(tplVal.event);
    const reason = recategorizedNonUtility
      ? `Meta recategorized template to ${newCategory}; ineligible for Utility messaging.`
      : tplVal.reason;
    const metaTemplateId = tplVal.message_template_id
      ? String(tplVal.message_template_id)
      : undefined;
    await updateMessengerTemplateReviewStatus({
      pageId: job.assetId,
      templateName: tplVal.message_template_name,
      metaTemplateId,
      status,
      rejectionReason: reason,
    });
    await recordUtilityPolicyDecision(job.tenantUserId, {
      action: "webhook_reconcile",
      templateName: tplVal.message_template_name,
      pageId: job.assetId,
      outcome: status === "APPROVED" ? "allowed_provider_accepted" : "blocked_unapproved_template",
      allowed: status === "APPROVED",
      reason: `Webhook template status update: ${status}${reason ? ` (${reason})` : ""}.`,
    }).catch(() => undefined);
    await recordMetaAssetEvent();
    return { ingested: 0 };
  }

  if (job.eventKind === "meta.leadgen") {
    const lgVal = payload["val"] as {
      leadgen_id?: string;
      form_id?: string;
      page_id?: string;
      ad_id?: string;
    };
    let ingested = 0;
    if (lgVal.leadgen_id) {
      await ingestPaidLeadRecord({
        userId: job.tenantUserId,
        pageId: lgVal.page_id || job.assetId,
        formId: lgVal.form_id || "instant_form",
        formName: `Instant Form ${lgVal.form_id || ""}`.trim(),
        leadgenId: lgVal.leadgen_id,
        adId: lgVal.ad_id,
        fullName: `Meta Lead ${lgVal.leadgen_id.slice(-4)}`,
        answers: [],
        marketingConsentGranted: true,
      });
      ingested = 1;
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.mention") {
    const mVal = payload["val"] as {
      post_id?: string;
      sender_id?: string;
      sender_name?: string;
      message?: string;
      permalink_url?: string;
    };
    const pageName =
      typeof payload["pageName"] === "string" ? payload["pageName"] : "Connected Page";
    let ingested = 0;
    if (mVal.post_id || mVal.message) {
      await upsertIncomingPageMention({
        userId: job.tenantUserId,
        pageId: job.assetId,
        pageName,
        mentionPostId: mVal.post_id || `mention_${crypto.randomUUID().slice(0, 8)}`,
        authorName: mVal.sender_name || mVal.sender_id || "Facebook Page",
        message: mVal.message || "(Page mention)",
        ...(mVal.permalink_url ? { permalinkUrl: mVal.permalink_url } : {}),
        replied: false,
      });
      ingested = 1;
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.comment") {
    const leadArgs = payload["leadArgs"] as Parameters<typeof ingestSocialCommentWebhook>[0] & {
      parentId?: string | undefined;
    };
    const leadResult = await ingestSocialCommentWebhook({
      ...leadArgs,
      assetId: leadArgs.assetId || job.assetId,
    });
    const mirrored = await mirrorSocialCommentReplyToInbox({
      userId: job.tenantUserId,
      platform: leadArgs.platform,
      commentId: leadArgs.commentId,
      parentId: leadArgs.parentId,
      postId: leadArgs.postId,
      commenterId: leadArgs.commenterId,
      commenterHandle: leadArgs.commenterHandle,
      commentText: leadArgs.commentText,
      createdAt: leadArgs.postTimestamp,
      ...(leadResult.lead?.id ? { leadId: leadResult.lead.id } : {}),
    }).catch(() => ({ mirrored: false }));
    await recordMetaAssetEvent();
    return {
      ingested: (leadResult.stored && leadResult.inserted) || mirrored.mirrored ? 1 : 0,
    };
  }

  await recordMetaAssetEvent();
  return { ingested: 0 };
}

async function enqueueWhatsAppWebhookEntries(params: {
  schemaData: StrictWhatsAppWebhookPayload;
  scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null;
  appIdParam?: string | undefined;
  verifiedSecret: {
    appId?: string;
    source: EnqueueVerifiedWebhookItemInput["verifiedSecretSource"];
  };
  rawBytesSha256: string;
  viaMetaEndpoint: boolean;
}): Promise<{
  itemsToEnqueue: EnqueueVerifiedWebhookItemInput[];
  ignoredCount: number;
  errorResponse?: Response;
}> {
  const { schemaData, scopedTenant, appIdParam, verifiedSecret, viaMetaEndpoint } = params;
  const endpointName: "meta" | "whatsapp" = viaMetaEndpoint ? "meta" : "whatsapp";
  const itemsToEnqueue: EnqueueVerifiedWebhookItemInput[] = [];
  let ignoredCount = 0;

  for (const entry of schemaData.entry) {
    const entryWabaId = entry.id?.trim() || "";
    for (const change of entry.changes) {
      const val = change.value;
      const changeField = (change.field ?? "messages").trim() || "messages";
      const bizPhone = val?.metadata?.display_phone_number?.trim() ?? "";
      const phoneNumberId = val?.metadata?.phone_number_id?.trim() ?? "";

      // Authoritative asset lookup: never trust slug alone or sender-supplied tenant claims
      const assetTenant = phoneNumberId
        ? await findTenantByWhatsAppMetadata({ phoneNumberId })
        : bizPhone
          ? ((await findTenantByWhatsAppMetadata({ displayPhone: bizPhone })) ??
            (await lookupTenantByPhoneFromSupabasePostgres(bizPhone)))
          : entryWabaId && changeField !== "messages"
            ? await findTenantByWhatsAppMetadata({ wabaId: entryWabaId })
            : null;

      let matched: {
        userId: string;
        slug: string;
        channels: TenantSocialChannels | null;
      } | null = null;

      if (scopedTenant) {
        const scopedWa = scopedTenant.channels?.whatsapp;
        const scopedPhoneId = scopedWa?.phoneNumberId?.trim() || "";
        const scopedWabaId = scopedWa?.wabaId?.trim() || "";
        const phoneIdMatches = Boolean(phoneNumberId && scopedPhoneId === phoneNumberId);
        const displayPhoneMatches =
          !phoneNumberId &&
          Boolean(bizPhone) &&
          phoneTail10(scopedWa?.displayPhone) !== "" &&
          phoneTail10(scopedWa?.displayPhone) === phoneTail10(bizPhone);
        const wabaLevelEventMatches =
          !phoneNumberId &&
          !bizPhone &&
          changeField !== "messages" &&
          Boolean(entryWabaId && scopedWabaId && entryWabaId === scopedWabaId);
        let wabaMismatch = Boolean(entryWabaId && scopedWabaId && entryWabaId !== scopedWabaId);
        const crossTenantOwner = Boolean(assetTenant && assetTenant.userId !== scopedTenant.userId);

        // When phone_number_id authoritatively matches this tenant and entryWabaId does not belong
        // to another tenant, accept (and self-heal stale businessId saved as wabaId).
        if (wabaMismatch && phoneIdMatches && !crossTenantOwner && entryWabaId) {
          const wabaOwner = await findTenantByWhatsAppMetadata({ wabaId: entryWabaId });
          if (!wabaOwner || wabaOwner.userId === scopedTenant.userId) {
            wabaMismatch = false;
            const scopedBizId = scopedWa?.businessId?.trim() || "";
            if (scopedWabaId === scopedBizId) {
              await upsertTenantChannels(scopedTenant.userId, (cur) => ({
                ...cur,
                whatsapp: cur.whatsapp ? { ...cur.whatsapp, wabaId: entryWabaId } : cur.whatsapp,
              })).catch(() => undefined);
            }
          }
        }

        if (
          !scopedWa?.connected ||
          crossTenantOwner ||
          wabaMismatch ||
          (!phoneIdMatches && !displayPhoneMatches && !wabaLevelEventMatches)
        ) {
          await recordWebhookSecurityReject({
            endpoint: endpointName,
            reason: "tenant_mismatch",
            detail: `slug=${scopedTenant.slug} target mismatch`,
          });
          await recordWebhookEvent({
            provider: "whatsapp",
            eventType: "tenant_mismatch",
            tenantUserId: scopedTenant.userId,
            tenantSlug: scopedTenant.slug,
            status: "failed",
            httpStatus: 403,
            signatureVerified: true,
            payloadSummary: `Blocked cross-tenant/unauthorized WhatsApp asset event on slug=${scopedTenant.slug}`,
            rawPayload: "",
          });
          return {
            itemsToEnqueue,
            ignoredCount,
            errorResponse: jsonResponse(
              {
                error: "Webhook asset does not belong to this business endpoint.",
                code: "webhook_tenant_mismatch",
              },
              403,
            ),
          };
        }
        matched = scopedTenant;
      } else {
        if (!assetTenant) {
          await recordWebhookEvent({
            provider: "whatsapp",
            eventType: "whatsapp_unmatched_asset",
            status: "skipped",
            httpStatus: 200,
            signatureVerified: true,
            payloadSummary: `Ignored ${endpointName} webhook for unmatched WhatsApp asset phone_number_id=${phoneNumberId || "none"} waba=${entryWabaId || "none"}`,
            rawPayload: "",
          }).catch(() => undefined);
          ignoredCount++;
          continue;
        }
        const channels =
          "channels" in assetTenant
            ? assetTenant.channels
            : await getTenantChannels(assetTenant.userId);
        const boundWabaId = channels?.whatsapp?.wabaId?.trim() || "";
        if (entryWabaId && boundWabaId && entryWabaId !== boundWabaId) {
          if (!phoneNumberId) {
            await recordWebhookEvent({
              provider: "whatsapp",
              eventType: "whatsapp_waba_mismatch",
              tenantUserId: assetTenant.userId,
              tenantSlug: assetTenant.slug,
              status: "skipped",
              httpStatus: 200,
              signatureVerified: true,
              payloadSummary: `Skipped WhatsApp event: entry WABA ${entryWabaId} does not match bound WABA`,
              rawPayload: "",
            }).catch(() => undefined);
            ignoredCount++;
            continue;
          }
          const wabaOwner = await findTenantByWhatsAppMetadata({ wabaId: entryWabaId });
          if (wabaOwner && wabaOwner.userId !== assetTenant.userId) {
            await recordWebhookEvent({
              provider: "whatsapp",
              eventType: "whatsapp_waba_mismatch",
              tenantUserId: assetTenant.userId,
              tenantSlug: assetTenant.slug,
              status: "skipped",
              httpStatus: 200,
              signatureVerified: true,
              payloadSummary: `Skipped WhatsApp event: entry WABA ${entryWabaId} belongs to another workspace`,
              rawPayload: "",
            }).catch(() => undefined);
            ignoredCount++;
            continue;
          }
          const boundBizId = channels?.whatsapp?.businessId?.trim() || "";
          if (!wabaOwner && boundWabaId === boundBizId) {
            await upsertTenantChannels(assetTenant.userId, (cur) => ({
              ...cur,
              whatsapp: cur.whatsapp ? { ...cur.whatsapp, wabaId: entryWabaId } : cur.whatsapp,
            })).catch(() => undefined);
          }
        }
        if (
          appIdParam &&
          channels?.whatsapp?.appId?.trim() &&
          channels.whatsapp.appId.trim() !== appIdParam
        ) {
          await recordWebhookSecurityReject({
            endpoint: endpointName,
            reason: "unauthorized_app",
            detail: `WhatsApp asset app mismatch for app_id=${appIdParam}`,
          });
          await recordWebhookEvent({
            provider: "whatsapp",
            eventType: "whatsapp_app_mismatch",
            tenantUserId: assetTenant.userId,
            tenantSlug: assetTenant.slug,
            status: "skipped",
            httpStatus: 200,
            signatureVerified: true,
            payloadSummary: `Skipped WhatsApp event: webhook app_id=${appIdParam} does not match bound app`,
            rawPayload: "",
          }).catch(() => undefined);
          ignoredCount++;
          continue;
        }
        matched = { userId: assetTenant.userId, slug: assetTenant.slug, channels };
      }

      if (viaMetaEndpoint) {
        const waCfg = matched.channels?.whatsapp;
        const metaAppId = process.env["META_APP_ID"]?.trim() || "";
        const rawExpectedMetaAppId = appIdParam || verifiedSecret.appId || metaAppId;
        const expectedMetaAppId =
          rawExpectedMetaAppId && !rawExpectedMetaAppId.endsWith("_default")
            ? rawExpectedMetaAppId
            : "";
        const waAppId = waCfg?.appId?.trim() || "";
        const usesStandaloneSecret =
          Boolean(waCfg?.appSecret?.trim()) && waCfg?.connectionMode !== "oauth";
        const appMismatch = Boolean(
          waAppId && expectedMetaAppId && waAppId !== expectedMetaAppId,
        );
        if (!waCfg?.connected || usesStandaloneSecret || appMismatch) {
          await recordWebhookSecurityReject({
            endpoint: "meta",
            reason: "unauthorized_app",
            detail: `Rejected WhatsApp event on /api/webhooks/meta (standalone/mismatched app)`,
          });
          await recordWebhookEvent({
            provider: "whatsapp",
            eventType: "whatsapp_meta_app_mismatch",
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            status: "skipped",
            httpStatus: 200,
            signatureVerified: true,
            payloadSummary: `Skipped WhatsApp event on /api/webhooks/meta (${usesStandaloneSecret ? "standalone secret" : appMismatch ? "app_id mismatch" : "disconnected"})`,
            rawPayload: "",
          }).catch(() => undefined);
          if (scopedTenant) {
            return {
              itemsToEnqueue,
              ignoredCount,
              errorResponse: jsonResponse(
                {
                  error: "WhatsApp asset is not configured for this Meta app webhook.",
                  code: "webhook_unauthorized_app",
                },
                403,
              ),
            };
          }
          ignoredCount++;
          continue;
        }
      }

      if (await isWorkspaceSuspended(matched.userId)) {
        ignoredCount++;
        continue;
      }

      const observedAssetId =
        phoneNumberId || matched.channels?.whatsapp?.phoneNumberId?.trim() || entryWabaId || "wa";
      const effectiveAppId =
        appIdParam ||
        matched.channels?.whatsapp?.appId?.trim() ||
        verifiedSecret.appId ||
        "whatsapp_default";

      const contactMap = new Map(
        (val?.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? "WhatsApp Customer"]),
      );

      const messages = val?.messages ?? [];
      if (messages.length > 0) {
        for (const msg of messages) {
          const senderName = contactMap.get(msg.from ?? "") || msg.from || "WhatsApp Customer";
          itemsToEnqueue.push({
            provider: "whatsapp_waba",
            endpoint: endpointName,
            appId: effectiveAppId,
            assetId: observedAssetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "wa.message",
            field: changeField,
            remoteEventId: msg.id?.trim() || undefined,
            fallbackFingerprintSource: {
              from: msg.from ?? "",
              timestamp: msg.timestamp ?? "",
              type: msg.type ?? "",
              text: msg.text?.body ?? "",
              button: msg.button?.text ?? "",
              interactive: msg.interactive ?? null,
              imageId: msg.image?.id ?? "",
              audioId: msg.audio?.id ?? "",
              document: msg.document?.filename ?? "",
            },
            conversationKey: `${matched.userId}:whatsapp:${
              msg.from?.trim()
                ? `peer_${crypto.createHash("sha256").update(msg.from.trim()).digest("hex").slice(0, 16)}`
                : observedAssetId
            }`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: {
              msg,
              senderName,
              wabaId: entryWabaId || matched.channels?.whatsapp?.wabaId || "",
            },
            payloadSummary: `whatsapp.message asset=${observedAssetId} type=${msg.type || "text"}`,
          });
        }
      } else {
        itemsToEnqueue.push({
          provider: "whatsapp_waba",
          endpoint: endpointName,
          appId: effectiveAppId,
          assetId: observedAssetId,
          tenantUserId: matched.userId,
          tenantSlug: matched.slug,
          eventKind: "wa.change",
          field: changeField,
          fallbackFingerprintSource: {
            entryWabaId,
            observedAssetId,
            changeField,
            statuses: val?.statuses ?? null,
            templateEvent: val?.["event"] ?? null,
            templateId: val?.["message_template_id"] ?? null,
            templateName: val?.["message_template_name"] ?? null,
            templateReason: val?.["reason"] ?? null,
          },
          conversationKey: `${matched.userId}:whatsapp:change:${observedAssetId}`,
          verifiedSecretSource: verifiedSecret.source,
          itemPayload: {
            wabaId: entryWabaId || matched.channels?.whatsapp?.wabaId || "",
            ...(val?.statuses ? { statuses: val.statuses } : {}),
            ...(val ? { rawValue: val } : {}),
          },
          payloadSummary: `whatsapp.${changeField} asset=${observedAssetId}`,
        });
      }
    }
  }

  return { itemsToEnqueue, ignoredCount };
}

export async function handleWhatsAppWebhookPost(
  request: Request,
  tenantSlug?: string,
  explicitAppId?: string,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const appIdParam = (explicitAppId ?? reqUrl.searchParams.get("app_id") ?? "").trim() || undefined;

  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.whatsappWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "paused_kill_switch",
      detail: "WhatsApp webhooks paused by platform kill switch.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "message.paused",
      ...(tenantSlug ? { tenantSlug } : {}),
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: "WhatsApp webhooks paused by platform kill switch",
      rawPayload: "",
    });
    return jsonResponse({ error: "WhatsApp webhooks are paused by platform operations." }, 503);
  }

  if (!validateWebhookContentType(request)) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "unsupported_content_type",
      detail: "Unsupported Content-Type header on WhatsApp webhook.",
    });
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse(
      { error: "Webhook payload exceeds maximum allowed size.", code: "webhook_payload_too_large" },
      413,
    );
  }

  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      await recordWebhookSecurityReject({
        endpoint: "whatsapp",
        reason: "tenant_not_found",
        detail: "Unknown WhatsApp tenant webhook route.",
      });
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  // Fail closed: select ONLY dedicated WhatsApp secret (no silent cross-provider fallback)
  const secretResolution = resolveExpectedWebhookSecrets({
    endpoint: "whatsapp",
    explicitAppId: appIdParam,
    tenantSecrets: scopedTenant?.channels?.whatsapp?.appSecret
      ? [
          {
            secret: scopedTenant.channels.whatsapp.appSecret,
            appId: scopedTenant.channels.whatsapp.appId,
            label: "tenant.whatsapp.appSecret",
          },
        ]
      : [],
  });

  if (!secretResolution.ok) {
    const isBadAppId = secretResolution.errorCode === "invalid_app_id";
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: isBadAppId ? "unauthorized_app" : "missing_secret",
      detail: secretResolution.errorMessage || "Missing WhatsApp webhook signing secret.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: isBadAppId ? "invalid_app_id" : "missing_secret",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: isBadAppId ? 400 : 503,
      signatureVerified: false,
      payloadSummary: secretResolution.errorMessage || "Missing WhatsApp webhook secret",
      rawPayload: "",
    });
    return jsonResponse(
      {
        error: secretResolution.errorMessage || "WhatsApp webhook signing secret not configured.",
        code: isBadAppId ? "webhook_invalid_app_id" : "webhook_secret_missing",
      },
      isBadAppId ? 400 : 503,
    );
  }

  // Verify HMAC-SHA256 over exact raw bytes BEFORE any JSON parsing
  const sigCheck = verifyXHubSignature256RawBytes(
    bodyRead.bytes,
    request.headers.get("x-hub-signature-256"),
    secretResolution.candidates,
  );
  if (!sigCheck.ok || !sigCheck.matched) {
    const reason = sigCheck.reason ?? "invalid_signature";
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason,
      detail: `WhatsApp webhook failed signature check (${reason}).`,
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "signature_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: `Rejected WhatsApp webhook (${reason})`,
      rawPayload: "",
    });
    return jsonResponse(
      { error: "Invalid WhatsApp webhook signature.", code: `webhook_${reason}` },
      401,
    );
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(rawBody);
  } catch (err) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "malformed_json",
      detail: "Invalid JSON after WhatsApp signature verification.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "parse_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: "Invalid WhatsApp webhook JSON",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Invalid JSON",
    });
    return jsonResponse({ error: "Invalid WhatsApp webhook JSON." }, 400);
  }

  const schemaParsed = StrictWhatsAppWebhookPayloadSchema.safeParse(rawParsed);
  if (!schemaParsed.success) {
    const issueMsg = schemaParsed.error.issues[0]?.message || "WhatsApp webhook schema validation failed.";
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "invalid_schema",
      detail: issueMsg,
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "invalid_schema",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: `WhatsApp schema validation failed: ${issueMsg}`,
      rawPayload: "",
      errorMessage: issueMsg,
    });
    return jsonResponse(
      { error: "Invalid WhatsApp webhook payload schema.", code: "webhook_invalid_schema" },
      400,
    );
  }

  const verifiedSecret = sigCheck.matched;
  const built = await enqueueWhatsAppWebhookEntries({
    schemaData: schemaParsed.data,
    scopedTenant,
    appIdParam,
    verifiedSecret,
    rawBytesSha256,
    viaMetaEndpoint: false,
  });
  if (built.errorResponse) {
    return built.errorResponse;
  }
  const { itemsToEnqueue, ignoredCount } = built;

  // Durably persist verified batch BEFORE returning HTTP 2xx
  let batch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
  try {
    batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint: "whatsapp",
      rawBytesSha256,
      items: itemsToEnqueue,
      ignoredCount,
    });
    if (!batch.durablyCommitted) {
      throw new WebhookDurabilityError("webhook_queue_jobs", "batch commit flag was not confirmed");
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably persist webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const jobIds = batch.enqueuedJobs.map((j) => j.id);
  const asyncMode = isAsyncWebhookMode(request);
  const eventTenant = resolveWebhookEventTenant(scopedTenant, itemsToEnqueue);

  if (asyncMode) {
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "message.queued",
      ...(eventTenant
        ? { tenantUserId: eventTenant.tenantUserId, tenantSlug: eventTenant.tenantSlug }
        : {}),
      status: "ok",
      httpStatus: 202,
      signatureVerified: true,
      receiptId: batch.receiptId,
      payloadSummary: `WhatsApp queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
      rawPayload: redactWebhookAuditPayload(rawBody, 2000),
    });
    return jsonResponse(
      {
        ok: true,
        accepted: jobIds.length,
        ingested: 0,
        queued: jobIds.length,
        duplicates: batch.duplicateCount,
        ignored: ignoredCount,
        receiptId: batch.receiptId,
        durable: batch.durablyCommitted,
        storage: batch.storageBackend,
        jobIds,
      },
      202,
    );
  }

  const drained =
    jobIds.length > 0
      ? await drainWebhookQueue({ jobIds })
      : { ingested: 0, completed: 0, retried: 0, deadLettered: 0, crashed: 0 };

  await recordWebhookEvent({
    provider: "whatsapp",
    eventType: "message",
    ...(eventTenant
      ? { tenantUserId: eventTenant.tenantUserId, tenantSlug: eventTenant.tenantSlug }
      : {}),
    status: "ok",
    httpStatus: 200,
    signatureVerified: true,
    receiptId: batch.receiptId,
    payloadSummary: `WhatsApp ingested=${drained.ingested} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
    rawPayload: redactWebhookAuditPayload(rawBody, 2000),
  });

  return jsonResponse({
    ok: true,
    ingested: drained.ingested,
    queued: jobIds.length,
    duplicates: batch.duplicateCount,
    ignored: ignoredCount,
    receiptId: batch.receiptId,
    durable: batch.durablyCommitted,
    storage: batch.storageBackend,
    jobIds,
  });
}

export async function handleMetaWebhookGet(
  request: Request,
  tenantSlug?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken =
    process.env["META_VERIFY_TOKEN"]?.trim() || process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() || "";
  if (tenantSlug) {
    const tenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!tenant) return new Response("Unknown business webhook endpoint", { status: 404 });
    expectedToken =
      tenant.channels?.instagram?.verifyToken?.trim() ||
      tenant.channels?.facebook?.verifyToken?.trim() ||
      expectedToken;
  }

  if (!expectedToken) {
    return new Response("Verify token not configured", { status: 503 });
  }
  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }
  return new Response("Verification failed", { status: 403 });
}

export async function handleInstagramWebhookGet(
  request: Request,
  tenantSlug?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken =
    process.env["INSTAGRAM_VERIFY_TOKEN"]?.trim() || process.env["META_VERIFY_TOKEN"]?.trim() || "";
  if (tenantSlug) {
    const tenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!tenant) return new Response("Unknown business webhook endpoint", { status: 404 });
    expectedToken = tenant.channels?.instagram?.verifyToken?.trim() || expectedToken;
  }

  if (!expectedToken) {
    return new Response("INSTAGRAM_VERIFY_TOKEN not configured", { status: 503 });
  }
  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }
  return new Response("Verification failed", { status: 403 });
}

export async function handleMetaWebhookPost(
  request: Request,
  endpoint: "meta" | "instagram" = "meta",
  tenantSlug?: string,
  explicitAppId?: string,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const appIdParam = (explicitAppId ?? reqUrl.searchParams.get("app_id") ?? "").trim() || undefined;

  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.metaWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "paused_kill_switch",
      detail: `${endpoint} webhooks paused by platform kill switch.`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: `${endpoint}.paused`,
      ...(tenantSlug ? { tenantSlug } : {}),
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: `${endpoint} webhooks paused by platform kill switch`,
      rawPayload: "",
    });
    return jsonResponse({ error: "Meta webhooks are paused by platform operations." }, 503);
  }

  if (!validateWebhookContentType(request)) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "unsupported_content_type",
      detail: `Unsupported Content-Type on ${endpoint} webhook.`,
    });
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse(
      { error: "Webhook payload exceeds maximum allowed size.", code: "webhook_payload_too_large" },
      413,
    );
  }

  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      await recordWebhookSecurityReject({
        endpoint,
        reason: "tenant_not_found",
        detail: `Unknown ${endpoint} tenant webhook route.`,
      });
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  // Strictly select secrets ONLY for this provider endpoint (never WHATSAPP_APP_SECRET; never mix Meta & Direct IG!)
  const tenantSecrets: Array<{
    secret?: string | undefined;
    appId?: string | undefined;
    label: string;
  }> = [];
  if (scopedTenant?.channels) {
    if (endpoint === "instagram") {
      if (
        scopedTenant.channels.instagram?.authProvider === "instagram_login" &&
        scopedTenant.channels.instagram.appSecret
      ) {
        tenantSecrets.push({
          secret: scopedTenant.channels.instagram.appSecret,
          appId: scopedTenant.channels.instagram.appId,
          label: "tenant.instagram_direct.appSecret",
        });
      }
    } else {
      if (scopedTenant.channels.facebook?.appSecret) {
        tenantSecrets.push({
          secret: scopedTenant.channels.facebook.appSecret,
          appId: scopedTenant.channels.facebook.appId,
          label: "tenant.facebook.appSecret",
        });
      }
      if (
        scopedTenant.channels.instagram?.authProvider !== "instagram_login" &&
        scopedTenant.channels.instagram?.appSecret
      ) {
        tenantSecrets.push({
          secret: scopedTenant.channels.instagram.appSecret,
          appId: scopedTenant.channels.instagram.appId,
          label: "tenant.instagram_meta.appSecret",
        });
      }
    }
  }

  const secretResolution = resolveExpectedWebhookSecrets({
    endpoint,
    explicitAppId: appIdParam,
    tenantSecrets,
  });

  if (!secretResolution.ok) {
    const isBadAppId = secretResolution.errorCode === "invalid_app_id";
    await recordWebhookSecurityReject({
      endpoint,
      reason: isBadAppId ? "unauthorized_app" : "missing_secret",
      detail: secretResolution.errorMessage || `Missing ${endpoint} webhook signing secret.`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: isBadAppId ? "invalid_app_id" : "missing_secret",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: isBadAppId ? 400 : 503,
      signatureVerified: false,
      payloadSummary: secretResolution.errorMessage || `Missing ${endpoint} webhook secret`,
      rawPayload: "",
    });
    return jsonResponse(
      {
        error:
          secretResolution.errorMessage || `${endpoint} webhook signing secret not configured.`,
        code: isBadAppId ? "webhook_invalid_app_id" : "webhook_secret_missing",
      },
      isBadAppId ? 400 : 503,
    );
  }

  // Verify HMAC-SHA256 over exact raw bytes BEFORE parsing JSON
  const sigCheck = verifyXHubSignature256RawBytes(
    bodyRead.bytes,
    request.headers.get("x-hub-signature-256"),
    secretResolution.candidates,
  );
  if (!sigCheck.ok || !sigCheck.matched) {
    const reason = sigCheck.reason ?? "invalid_signature";
    await recordWebhookSecurityReject({
      endpoint,
      reason,
      detail: `${endpoint} webhook failed signature check (${reason}).`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: "signature_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: `Rejected ${endpoint} webhook (${reason})`,
      rawPayload: "",
    });
    return jsonResponse(
      { error: "Invalid Meta webhook signature.", code: `webhook_${reason}` },
      401,
    );
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(rawBody);
  } catch {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "malformed_json",
      detail: `Invalid JSON after ${endpoint} signature verification.`,
    });
    return jsonResponse({ error: "Invalid Meta webhook JSON." }, 400);
  }

  // When a single Meta App handles WhatsApp Cloud API via /api/webhooks/meta (already verified
  // against META_APP_SECRET), route whatsapp_business_account payloads to OAuth-connected tenants.
  if (
    endpoint === "meta" &&
    rawParsed &&
    typeof rawParsed === "object" &&
    (rawParsed as { object?: unknown }).object === "whatsapp_business_account"
  ) {
    const waSchema = StrictWhatsAppWebhookPayloadSchema.safeParse(rawParsed);
    if (!waSchema.success) {
      const issueMsg =
        waSchema.error.issues[0]?.message || "WhatsApp webhook schema validation failed.";
      await recordWebhookSecurityReject({
        endpoint: "meta",
        reason: "invalid_schema",
        detail: issueMsg,
      });
      await recordWebhookEvent({
        provider: "whatsapp",
        eventType: "invalid_schema",
        ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
        status: "failed",
        httpStatus: 400,
        signatureVerified: true,
        payloadSummary: `meta/whatsapp schema validation failed: ${issueMsg}`,
        rawPayload: "",
        errorMessage: issueMsg,
      });
      return jsonResponse(
        { error: "Invalid Meta webhook payload schema.", code: "webhook_invalid_schema" },
        400,
      );
    }

    const builtWa = await enqueueWhatsAppWebhookEntries({
      schemaData: waSchema.data,
      scopedTenant,
      appIdParam,
      verifiedSecret: sigCheck.matched,
      rawBytesSha256,
      viaMetaEndpoint: true,
    });
    if (builtWa.errorResponse) {
      return builtWa.errorResponse;
    }

    let waBatch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
    try {
      waBatch = await enqueueVerifiedWebhookBatch({
        signatureVerified: true,
        endpoint: "meta",
        rawBytesSha256,
        items: builtWa.itemsToEnqueue,
        ignoredCount: builtWa.ignoredCount,
      });
      if (!waBatch.durablyCommitted) {
        throw new WebhookDurabilityError("webhook_queue_jobs", "batch commit flag was not confirmed");
      }
    } catch (err) {
      const isDurability = err instanceof WebhookDurabilityError;
      return jsonResponse(
        {
          error: "Could not durably persist webhook receipt; please retry.",
          code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
          durable: false,
          detail: err instanceof Error ? err.message : "Persistence error",
        },
        isDurability ? 503 : 500,
        isDurability ? { "Retry-After": "30" } : undefined,
      );
    }

    const waJobIds = waBatch.enqueuedJobs.map((j) => j.id);
    const waEventTenant = resolveWebhookEventTenant(scopedTenant, builtWa.itemsToEnqueue);
    if (isAsyncWebhookMode(request)) {
      await recordWebhookEvent({
        provider: "whatsapp",
        eventType: "meta.whatsapp_business_account.queued",
        ...(waEventTenant
          ? { tenantUserId: waEventTenant.tenantUserId, tenantSlug: waEventTenant.tenantSlug }
          : {}),
        status: "ok",
        httpStatus: 202,
        signatureVerified: true,
        receiptId: waBatch.receiptId,
        payloadSummary: `meta/whatsapp queued=${waJobIds.length} duplicates=${waBatch.duplicateCount} ignored=${builtWa.ignoredCount}`,
        rawPayload: redactWebhookAuditPayload(rawBody, 2000),
      });
      return jsonResponse(
        {
          ok: true,
          accepted: waJobIds.length,
          ingested: 0,
          queued: waJobIds.length,
          duplicates: waBatch.duplicateCount,
          ignored: builtWa.ignoredCount,
          receiptId: waBatch.receiptId,
          durable: waBatch.durablyCommitted,
          storage: waBatch.storageBackend,
          jobIds: waJobIds,
        },
        202,
      );
    }

    const waDrained =
      waJobIds.length > 0
        ? await drainWebhookQueue({ jobIds: waJobIds })
        : { ingested: 0, completed: 0, retried: 0, deadLettered: 0, crashed: 0 };

    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "meta.whatsapp_business_account",
      ...(waEventTenant
        ? { tenantUserId: waEventTenant.tenantUserId, tenantSlug: waEventTenant.tenantSlug }
        : {}),
      status: "ok",
      httpStatus: 200,
      signatureVerified: true,
      receiptId: waBatch.receiptId,
      payloadSummary: `meta/whatsapp ingested=${waDrained.ingested} queued=${waJobIds.length} duplicates=${waBatch.duplicateCount} ignored=${builtWa.ignoredCount}`,
      rawPayload: redactWebhookAuditPayload(rawBody, 2000),
    });

    return jsonResponse({
      ok: true,
      ingested: waDrained.ingested,
      queued: waJobIds.length,
      duplicates: waBatch.duplicateCount,
      ignored: builtWa.ignoredCount,
      receiptId: waBatch.receiptId,
      durable: waBatch.durablyCommitted,
      storage: waBatch.storageBackend,
      jobIds: waJobIds,
    });
  }

  const schemaResult =
    endpoint === "instagram"
      ? StrictInstagramDirectWebhookPayloadSchema.safeParse(rawParsed)
      : StrictMetaWebhookPayloadSchema.safeParse(rawParsed);

  if (!schemaResult.success) {
    const issueMsg =
      schemaResult.error.issues[0]?.message || `${endpoint} schema validation failed.`;
    await recordWebhookSecurityReject({
      endpoint,
      reason: "invalid_schema",
      detail: issueMsg,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: "invalid_schema",
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: `Rejected ${endpoint} webhook payload: ${issueMsg}`,
      rawPayload: "",
      errorMessage: issueMsg,
    }).catch(() => undefined);
    return jsonResponse(
      { error: "Invalid Meta webhook payload schema.", code: "webhook_invalid_schema" },
      400,
    );
  }

  const payload = schemaResult.data;
  const channelKind: "Instagram" | "Facebook" =
    payload.object === "instagram" ? "Instagram" : "Facebook";
  const storeChannelKey: "instagram" | "facebook" =
    payload.object === "instagram" ? "instagram" : "facebook";
  const verifiedSecret = sigCheck.matched;

  const itemsToEnqueue: EnqueueVerifiedWebhookItemInput[] = [];
  let ignoredCount = 0;

  for (const entry of payload.entry) {
    const targetId = entry.id.trim();
    const assetTenant = await findTenantByMetaChannelId(storeChannelKey, targetId);

    const providerMatchesEndpoint = (channels: TenantSocialChannels | null): boolean => {
      if (storeChannelKey === "facebook") {
        return endpoint === "meta" && Boolean(channels?.facebook?.connected);
      }
      if (!channels?.instagram?.connected) return false;
      const isDirect = channels.instagram.authProvider === "instagram_login";
      return endpoint === "instagram" ? isDirect : !isDirect;
    };

    let matched: {
      userId: string;
      slug: string;
      channels: TenantSocialChannels | null;
    } | null = null;

    if (scopedTenant) {
      const scopedAssetId =
        storeChannelKey === "instagram"
          ? scopedTenant.channels?.instagram?.accountId?.trim() || ""
          : scopedTenant.channels?.facebook?.pageId?.trim() || "";
      const crossTenantOwner = Boolean(assetTenant && assetTenant.userId !== scopedTenant.userId);
      const assetOwnedByScoped = Boolean(scopedAssetId && scopedAssetId === targetId);
      const modeMatches = providerMatchesEndpoint(scopedTenant.channels);

      if (crossTenantOwner || !assetOwnedByScoped || !modeMatches) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "tenant_mismatch",
          detail: `slug=${scopedTenant.slug} ${storeChannelKey} target mismatch`,
        });
        await recordWebhookEvent({
          provider: "meta",
          eventType: "tenant_mismatch",
          tenantUserId: scopedTenant.userId,
          tenantSlug: scopedTenant.slug,
          status: "failed",
          httpStatus: 403,
          signatureVerified: true,
          payloadSummary: `Blocked cross-tenant/unauthorized ${endpoint} asset event on slug=${scopedTenant.slug}`,
          rawPayload: "",
        });
        return jsonResponse(
          {
            error: "Webhook asset does not belong to this business endpoint.",
            code: "webhook_tenant_mismatch",
          },
          403,
        );
      }
      matched = scopedTenant;
    } else {
      if (!assetTenant) {
        await recordWebhookEvent({
          provider: "meta",
          eventType: `${storeChannelKey}_unmatched_asset`,
          status: "skipped",
          httpStatus: 200,
          signatureVerified: true,
          payloadSummary: `Ignored ${endpoint} webhook for unmatched ${storeChannelKey} asset ${targetId}`,
          rawPayload: "",
        }).catch(() => undefined);
        ignoredCount++;
        continue;
      }
      if (!providerMatchesEndpoint(assetTenant.channels)) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "unauthorized_app",
          detail: `Cross-mode Instagram event ignored on /api/webhooks/${endpoint}`,
        });
        await recordWebhookEvent({
          provider: "meta",
          eventType: `${storeChannelKey}_cross_mode_skip`,
          tenantUserId: assetTenant.userId,
          tenantSlug: assetTenant.slug,
          status: "skipped",
          httpStatus: 200,
          signatureVerified: true,
          payloadSummary: `Skipped cross-mode ${storeChannelKey} event on /api/webhooks/${endpoint}`,
          rawPayload: "",
        }).catch(() => undefined);
        ignoredCount++;
        continue;
      }
      const boundAppId =
        storeChannelKey === "instagram"
          ? assetTenant.channels.instagram?.appId?.trim()
          : assetTenant.channels.facebook?.appId?.trim();
      if (appIdParam && boundAppId && boundAppId !== appIdParam) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "unauthorized_app",
          detail: `Asset app mismatch for app_id=${appIdParam}`,
        });
        await recordWebhookEvent({
          provider: "meta",
          eventType: `${storeChannelKey}_app_mismatch`,
          tenantUserId: assetTenant.userId,
          tenantSlug: assetTenant.slug,
          status: "skipped",
          httpStatus: 200,
          signatureVerified: true,
          payloadSummary: `Skipped ${storeChannelKey} event: webhook app_id=${appIdParam} does not match bound app`,
          rawPayload: "",
        }).catch(() => undefined);
        ignoredCount++;
        continue;
      }
      matched = assetTenant;
    }

    if (await isWorkspaceSuspended(matched.userId)) {
      ignoredCount++;
      continue;
    }

    const matchedChannels = matched.channels ?? (await getTenantChannels(matched.userId));
    const providerKey: "facebook_page" | "instagram_via_meta" | "instagram_direct" =
      storeChannelKey === "instagram"
        ? endpoint === "instagram"
          ? "instagram_direct"
          : "instagram_via_meta"
        : "facebook_page";
    const effectiveAppId =
      appIdParam ||
      (storeChannelKey === "instagram"
        ? matchedChannels?.instagram?.appId?.trim()
        : matchedChannels?.facebook?.appId?.trim()) ||
      verifiedSecret.appId ||
      `${endpoint}_default`;

    let entryQueuedAny = false;

    for (const ev of entry.messaging ?? []) {
      const recipientId = ev.recipient?.id?.trim() ?? "";
      // Verify recipient matches entry.id on non-echo messages to block forged cross-asset injection
      if (!ev.message?.is_echo && recipientId && recipientId !== targetId) {
        if (scopedTenant) {
          await recordWebhookSecurityReject({
            endpoint,
            reason: "tenant_mismatch",
            detail: `slug=${scopedTenant.slug} recipient mismatch`,
          });
          return jsonResponse(
            {
              error: "Webhook message recipient does not match bound asset.",
              code: "webhook_tenant_mismatch",
            },
            403,
          );
        }
        ignoredCount++;
        continue;
      }
      if (ev.message?.is_echo && !ev.optin) continue;
      const hasDeliveryOrRead = Boolean(ev.delivery || ev.read);
      const senderId = ev.sender?.id?.trim() ?? "";
      if (!ev.optin && !hasDeliveryOrRead && (!senderId || senderId === targetId)) continue;

      const remoteMid =
        ev.message?.mid?.trim() ||
        ev.postback?.mid?.trim() ||
        (ev.reaction?.mid?.trim()
          ? `react:${ev.reaction.action || "react"}:${ev.reaction.mid.trim()}:${ev.reaction.emoji || ev.reaction.reaction || ""}`
          : undefined) ||
        (ev.delivery?.mids?.[0]?.trim() ? `deliv:${ev.delivery.mids[0].trim()}` : undefined) ||
        (ev.read?.watermark ? `read:${senderId || targetId}:${ev.read.watermark}` : undefined);
      const eventField = ev.delivery
        ? "message_deliveries"
        : ev.read
          ? "message_reads"
          : ev.optin
            ? "messaging_optins"
            : ev.postback
              ? "messaging_postbacks"
              : ev.reaction
                ? "message_reactions"
                : "messages";
      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.dm",
        field: eventField,
        remoteEventId: remoteMid,
        fallbackFingerprintSource: {
          senderId,
          recipientId,
          timestamp: ev.timestamp ?? entry.time ?? 0,
          text: ev.message?.text ?? "",
          postbackPayload: ev.postback?.payload ?? "",
          postbackTitle: ev.postback?.title ?? "",
          reactionMid: ev.reaction?.mid ?? "",
          reactionAction: ev.reaction?.action ?? "",
          reactionEmoji: ev.reaction?.emoji ?? ev.reaction?.reaction ?? "",
          attachments: (ev.message?.attachments ?? []).map((a) => ({
            type: a.type ?? "",
            url: a.payload?.url ?? "",
          })),
          optinRef: ev.optin?.ref ?? "",
          deliveryMids: ev.delivery?.mids ?? [],
          deliveryWatermark: ev.delivery?.watermark ?? 0,
          readWatermark: ev.read?.watermark ?? 0,
        },
        conversationKey: `${matched.userId}:${storeChannelKey}:${senderId || targetId}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: { ev },
        payloadSummary: `${storeChannelKey}.${eventField} asset=${targetId}`,
      });
      entryQueuedAny = true;
    }

    for (const change of entry.changes ?? []) {
      const field = change.field.trim().toLowerCase();
      const val = change.value;
      if (!val) continue;

      if (field === "message_template_status_update") {
        const tplId = val.message_template_id ? String(val.message_template_id) : "";
        itemsToEnqueue.push({
          provider: providerKey,
          endpoint,
          appId: effectiveAppId,
          assetId: targetId,
          tenantUserId: matched.userId,
          tenantSlug: matched.slug,
          eventKind: "meta.template_status",
          field,
          fallbackFingerprintSource: {
            tplId,
            name: val.message_template_name ?? "",
            event: val.event ?? "",
            time: entry.time ?? 0,
          },
          conversationKey: `${matched.userId}:${storeChannelKey}:template:${tplId || val.message_template_name || targetId}`,
          verifiedSecretSource: verifiedSecret.source,
          itemPayload: { val },
          payloadSummary: `${storeChannelKey}.template_status asset=${targetId}`,
        });
        entryQueuedAny = true;
        continue;
      }

      if (field === "leadgen") {
        if (val.page_id && val.page_id.trim() !== targetId) {
          if (scopedTenant) {
            await recordWebhookSecurityReject({
              endpoint,
              reason: "tenant_mismatch",
              detail: `slug=${scopedTenant.slug} leadgen page_id mismatch`,
            });
            return jsonResponse(
              {
                error: "Webhook leadgen page_id does not match bound asset.",
                code: "webhook_tenant_mismatch",
              },
              403,
            );
          }
          ignoredCount++;
          continue;
        }
        if (val.leadgen_id) {
          itemsToEnqueue.push({
            provider: providerKey,
            endpoint,
            appId: effectiveAppId,
            assetId: targetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "meta.leadgen",
            field,
            remoteEventId: val.leadgen_id.trim(),
            fallbackFingerprintSource: {
              formId: val.form_id ?? "",
              adId: val.ad_id ?? "",
              time: entry.time ?? 0,
            },
            conversationKey: `${matched.userId}:${storeChannelKey}:leadgen:${val.form_id || targetId}`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: { val },
            payloadSummary: `${storeChannelKey}.leadgen asset=${targetId}`,
          });
          entryQueuedAny = true;
        }
        continue;
      }

      if (field === "mention") {
        if (val.post_id || val.message) {
          itemsToEnqueue.push({
            provider: providerKey,
            endpoint,
            appId: effectiveAppId,
            assetId: targetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "meta.mention",
            field,
            remoteEventId: val.post_id?.trim() || undefined,
            fallbackFingerprintSource: {
              senderId: val.sender_id ?? "",
              message: val.message ?? "",
              permalink: val.permalink_url ?? "",
              time: entry.time ?? 0,
            },
            conversationKey: `${matched.userId}:${storeChannelKey}:mention:${val.post_id || targetId}`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: {
              val,
              pageName: matchedChannels?.facebook?.pageName || "Connected Page",
            },
            payloadSummary: `${storeChannelKey}.mention asset=${targetId}`,
          });
          entryQueuedAny = true;
        }
        continue;
      }

      const isIgComment = storeChannelKey === "instagram" && field === "comments";
      const isFbComment =
        storeChannelKey === "facebook" &&
        field === "feed" &&
        val.item === "comment" &&
        (!val.verb || val.verb === "add");

      if (!isIgComment && !isFbComment) continue;

      const commentText = (val.text ?? val.message ?? "").trim();
      if (!commentText) continue;

      const senderId = (val.from?.id ?? "").trim();
      const ownAccountId =
        storeChannelKey === "instagram"
          ? matchedChannels?.instagram?.accountId
          : matchedChannels?.facebook?.pageId;
      if (senderId && (senderId === targetId || (ownAccountId && senderId === ownAccountId))) {
        continue;
      }

      const explicitCommentId = (
        (val.id !== undefined ? String(val.id) : "") ||
        val.comment_id ||
        ""
      ).trim();
      const postId = (val.media?.id ?? val.post_id ?? "general").trim();
      const rawHandle =
        val.from?.username?.trim() ||
        val.from?.name?.trim() ||
        `${channelKind.toLowerCase()}_${senderId.slice(-6) || "buyer"}`;
      const createdNum =
        typeof val.created_time === "number"
          ? val.created_time
          : typeof val.created_time === "string" && Number.isFinite(Number(val.created_time))
            ? Number(val.created_time)
            : undefined;
      const fallbackCommentId =
        explicitCommentId ||
        `meta_c_${sha256Hex(`${targetId}:${postId}:${senderId}:${createdNum ?? entry.time ?? 0}:${commentText}`).slice(0, 20)}`;

      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.comment",
        field,
        remoteEventId: explicitCommentId || undefined,
        fallbackFingerprintSource: {
          postId,
          senderId,
          created: createdNum ?? entry.time ?? 0,
          commentText,
        },
        conversationKey: `${matched.userId}:${storeChannelKey}:post:${postId}:${senderId || "anon"}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: {
          leadArgs: {
            userId: matched.userId,
            platform: storeChannelKey,
            postId,
            postCaption: val.media?.caption ?? "",
            postMediaUrl: val.media?.media_url ?? val.photo_url,
            postTimestamp: createdNum
              ? new Date(createdNum * 1000).toISOString()
              : entry.time
                ? new Date(entry.time * 1000).toISOString()
                : undefined,
            commentId: fallbackCommentId,
            parentId: val.parent_id?.trim() || undefined,
            commenterHandle: rawHandle,
            commenterName: val.from?.name?.trim() || rawHandle,
            commenterId: senderId || undefined,
            commentText,
          },
        },
        payloadSummary: `${storeChannelKey}.comment asset=${targetId} field=${field}`,
      });
      entryQueuedAny = true;
    }

    if (
      !entryQueuedAny &&
      ((entry.messaging?.length ?? 0) > 0 || (entry.changes?.length ?? 0) > 0)
    ) {
      const firstField =
        (entry.messaging?.length ?? 0) > 0
          ? "messages"
          : entry.changes?.[0]?.field?.trim() ||
            (storeChannelKey === "instagram" ? "comments" : "feed");
      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.change_ping",
        field: firstField,
        fallbackFingerprintSource: { targetId, firstField, time: entry.time ?? 0, rawBytesSha256 },
        conversationKey: `${matched.userId}:${storeChannelKey}:ping:${targetId}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: {},
        payloadSummary: `${storeChannelKey}.${firstField} ping asset=${targetId}`,
      });
    }
  }

  // Durably persist verified batch BEFORE returning HTTP 2xx
  let batch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
  try {
    batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint,
      rawBytesSha256,
      items: itemsToEnqueue,
      ignoredCount,
    });
    if (!batch.durablyCommitted) {
      throw new WebhookDurabilityError("webhook_queue_jobs", "batch commit flag was not confirmed");
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably persist webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const jobIds = batch.enqueuedJobs.map((j) => j.id);
  const asyncMode = isAsyncWebhookMode(request);

  if (asyncMode) {
    await recordWebhookEvent({
      provider: "meta",
      eventType: `${endpoint}.queued`,
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "ok",
      httpStatus: 202,
      signatureVerified: true,
      receiptId: batch.receiptId,
      payloadSummary: `${endpoint} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
      rawPayload: redactWebhookAuditPayload(rawBody, 2000),
    });
    return jsonResponse(
      {
        ok: true,
        accepted: jobIds.length,
        ingested: 0,
        queued: jobIds.length,
        duplicates: batch.duplicateCount,
        ignored: ignoredCount,
        receiptId: batch.receiptId,
        durable: batch.durablyCommitted,
        storage: batch.storageBackend,
        jobIds,
      },
      202,
    );
  }

  const drained =
    jobIds.length > 0
      ? await drainWebhookQueue({ jobIds })
      : { ingested: 0, completed: 0, retried: 0, deadLettered: 0, crashed: 0 };

  await recordWebhookEvent({
    provider: "meta",
    eventType: `${endpoint}.${payload.object}`,
    ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
    status: "ok",
    httpStatus: 200,
    signatureVerified: true,
    receiptId: batch.receiptId,
    payloadSummary: `${endpoint} ingested=${drained.ingested} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
    rawPayload: redactWebhookAuditPayload(rawBody, 2000),
  });

  return jsonResponse({
    ok: true,
    ingested: drained.ingested,
    queued: jobIds.length,
    duplicates: batch.duplicateCount,
    ignored: ignoredCount,
    receiptId: batch.receiptId,
    durable: batch.durablyCommitted,
    storage: batch.storageBackend,
    jobIds,
  });
}

export function handleTikTokWebhookGet(request: Request): Response {
  const reqUrl = new URL(request.url);
  const challenge =
    reqUrl.searchParams.get("challenge") || reqUrl.searchParams.get("hub.challenge") || "";
  if (challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return jsonResponse({ ok: true, webhook: "tiktok" });
}

export async function handleTikTokWebhookPost(request: Request): Promise<Response> {
  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.tiktokWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "paused_kill_switch",
      detail: "TikTok webhooks paused by platform kill switch.",
    });
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: "tiktok.paused",
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: "TikTok webhooks paused by platform kill switch",
      rawPayload: "",
    });
    return jsonResponse({ error: "TikTok webhooks are paused by platform operations." }, 503);
  }
  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse({ error: "Webhook payload too large." }, 413);
  }
  const ttCfg = getTikTokRuntimeConfig();
  if (!ttCfg.businessAppSecret) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "missing_secret",
      detail: "TIKTOK_BUSINESS_APP_SECRET is not configured.",
    });
    return jsonResponse({ error: "TikTok Business webhooks not configured." }, 503);
  }
  const rawBody = bodyRead.bytes.toString("utf8");
  const sigHeader = request.headers.get("tiktok-signature") ?? "";
  if (!verifyTikTokBusinessWebhookSignature(sigHeader, rawBody)) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: sigHeader ? "invalid_signature" : "missing_signature",
      detail: "Invalid TikTok Business webhook signature.",
    });
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: "signature_error",
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: "Invalid TikTok webhook signature",
      rawPayload: "",
    });
    return jsonResponse({ error: "Invalid TikTok webhook signature." }, 401);
  }

  let payload: {
    event?: string;
    event_type?: string;
    challenge?: string;
    user_openid?: string;
    user_id?: string;
    business_id?: string;
    open_id?: string;
    content?: unknown;
    data?: unknown;
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return jsonResponse({ error: "Invalid TikTok webhook JSON." }, 400);
  }

  if (typeof payload.challenge === "string" && payload.challenge) {
    return jsonResponse({ challenge: payload.challenge });
  }

  const event = (payload.event || payload.event_type || "").trim().toLowerCase();
  if (!/(message|msg|comment|direct_message)/.test(event)) {
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: event ? `ignored_${event.slice(0, 48)}` : "ignored_unknown",
      status: "skipped",
      httpStatus: 200,
      signatureVerified: true,
      payloadSummary: `Ignored TikTok event "${event || "unknown"}" (keys: ${Object.keys(payload).slice(0, 10).join(", ")})`,
      rawPayload: "",
    }).catch(() => undefined);
    return jsonResponse({ ok: true, ingested: 0 });
  }

  const rawContent = payload.content !== undefined ? payload.content : payload.data;
  let content: Record<string, unknown> = {};
  if (typeof rawContent === "string") {
    try {
      content = JSON.parse(rawContent) as Record<string, unknown>;
    } catch {
      content = { text: rawContent };
    }
  } else if (rawContent && typeof rawContent === "object" && !Array.isArray(rawContent)) {
    content = rawContent as Record<string, unknown>;
  }

  const pickStr = (...vals: unknown[]): string => {
    for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
    return "";
  };
  const nested = (key: string) =>
    content[key] && typeof content[key] === "object"
      ? (content[key] as Record<string, unknown>)
      : {};

  const targetAccountId = pickStr(
    payload.business_id,
    payload.user_openid,
    payload.open_id,
    payload.user_id,
    content["business_id"],
    content["user_openid"],
    content["open_id"],
    content["recipient_id"],
    nested("to_user")["id"],
    nested("recipient")["recipient_id"],
    nested("recipient")["id"],
  );
  // Business comment/message webhooks match Business accounts strictly
  const matched = await findTenantByTikTokOpenId(targetAccountId, "business");
  if (!matched || (await isWorkspaceSuspended(matched.userId))) {
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: matched ? "workspace_suspended" : "unmatched_account",
      ...(matched ? { tenantUserId: matched.userId, tenantSlug: matched.slug } : {}),
      status: "skipped",
      httpStatus: 200,
      signatureVerified: true,
      payloadSummary: matched
        ? `Skipped TikTok ${event} event for suspended workspace`
        : `Ignored TikTok ${event} event for unmatched account ${targetAccountId || "missing_id"}`,
      rawPayload: "",
    }).catch(() => undefined);
    return jsonResponse({ ok: true, ingested: 0 });
  }
  const bizTikTok = getTenantBusinessTikTok(matched.channels);
  if (!bizTikTok) return jsonResponse({ ok: true, ingested: 0 });

  const isCommentEvent = event.includes("comment");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);
  const remoteTikTokId = pickStr(content["comment_id"], content["message_id"], content["id"]);
  const ttIdemKey = `tiktok:${targetAccountId || "default"}:${event}:${remoteTikTokId || rawBytesSha256.slice(0, 40)}`;
  try {
    const ttReceipt = await claimDurableWebhookEventIdempotency({
      endpoint: "tiktok",
      provider: "tiktok",
      idempotencyKey: ttIdemKey,
      rawBytesSha256,
      tenantUserId: matched.userId,
      tenantSlug: matched.slug,
    });
    if (ttReceipt.duplicate) {
      return jsonResponse({
        ok: true,
        ingested: 0,
        duplicate: true,
        receiptId: ttReceipt.receiptId,
        durable: ttReceipt.durablyCommitted,
        storage: ttReceipt.storageBackend,
      });
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably commit TikTok webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const commentId = pickStr(content["comment_id"], content["id"]) || `tt_c_${crypto.randomUUID()}`;
  const postId =
    pickStr(content["video_id"], content["item_id"], content["object_id"]) || "general";
  let postCaption = pickStr(content["video_title"], content["title"], content["caption"]);
  let postMediaUrl = pickStr(content["cover_image_url"], content["thumbnail_url"]);

  let text = pickStr(
    content["text"],
    content["message"],
    nested("message")["text"],
    content["comment"],
  );
  const sender = nested("sender");
  let senderId = pickStr(
    content["from_user_id"],
    content["user_id"],
    content["sender_id"],
    sender["id"],
    content["conversation_id"],
  );
  let customerName = pickStr(
    content["from_user_name"],
    content["display_name"],
    sender["display_name"],
    sender["name"],
  );
  let commenterHandle = pickStr(content["from_username"], content["username"], sender["username"]);
  let commenterAvatar = pickStr(content["profile_image"], sender["profile_image"]);
  const parentCommentId = pickStr(content["parent_comment_id"]);
  const isReplyEvent = Boolean(parentCommentId && parentCommentId !== "0");
  let isReply = isReplyEvent;

  if (!isCommentEvent) {
    const dm = parseTikTokDirectMessageEvent(event, content);
    if (dm.skip) {
      await recordWebhookEvent({
        provider: "tiktok",
        eventType: `${event || "tiktok"}_${dm.skip}`,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        status: "skipped",
        httpStatus: 200,
        signatureVerified: true,
        payloadSummary: `Skipped TikTok ${event || "dm"} event (${dm.skip})`,
        rawPayload: "",
      }).catch(() => undefined);
      return jsonResponse({ ok: true, ingested: 0 });
    }
    text = dm.text;
    senderId = dm.conversationId || dm.userId || senderId;
    if (dm.displayName) customerName = dm.displayName;
    if (dm.avatar) commenterAvatar = dm.avatar;
  }

  // TikTok comment.update webhooks often omit text — fetch comment body from Business API if needed
  if (isCommentEvent && !text && postId !== "general") {
    const hydrated = await findTikTokCommentFromVideo({
      channel: bizTikTok,
      videoId: postId,
      commentId,
    });
    if (hydrated.updatedChannel) {
      await upsertTenantChannels(matched.userId, (cur) => ({
        ...cur,
        tiktokBusiness: hydrated.updatedChannel,
        ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
          ? { tiktok: hydrated.updatedChannel }
          : {}),
      }));
    }
    if (hydrated.comment) {
      text = hydrated.comment.commentText;
      if (!postCaption) postCaption = hydrated.comment.postCaption;
      if (!postMediaUrl && hydrated.comment.postMediaUrl) {
        postMediaUrl = hydrated.comment.postMediaUrl;
      }
      if (!commenterHandle) commenterHandle = hydrated.comment.commenterHandle;
      if (!customerName) customerName = hydrated.comment.commenterName;
      if (!senderId && hydrated.comment.commenterId) senderId = hydrated.comment.commenterId;
      if (!commenterAvatar && hydrated.comment.commenterAvatar) {
        commenterAvatar = hydrated.comment.commenterAvatar;
      }
      isReply = hydrated.comment.isReply;
    }
  }

  if (!text) {
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: `${event || "tiktok"}_empty_text`,
      tenantUserId: matched.userId,
      tenantSlug: matched.slug,
      status: "skipped",
      httpStatus: 200,
      signatureVerified: true,
      payloadSummary: `Skipped TikTok ${event} event without message/comment text`,
      rawPayload: "",
    }).catch(() => undefined);
    return jsonResponse({ ok: true, ingested: 0 });
  }
  if (isReply && senderId && senderId === bizTikTok.openId) {
    return jsonResponse({ ok: true, ingested: 0 });
  }
  if (!isCommentEvent && senderId && senderId === bizTikTok.openId) {
    return jsonResponse({ ok: true, ingested: 0 });
  }

  const resolvedCustomerName = customerName || `TikTok ${senderId.slice(-6) || "buyer"}`;
  const resolvedHandle = commenterHandle || resolvedCustomerName;

  const identity = senderId
    ? await saveTenantExternalContactIdentity({
        userId: matched.userId,
        channelOrProvider: "tiktok",
        assetId: bizTikTok.openId,
        providerScopedId: senderId,
        displayName: resolvedCustomerName,
        handle: commenterHandle || undefined,
      })
    : null;

  if (isCommentEvent) {
    if (isReply) return jsonResponse({ ok: true, ingested: 0 });
    const leadOutcome = await ingestSocialCommentWebhook({
      userId: matched.userId,
      platform: "tiktok",
      assetId: bizTikTok.openId,
      postId,
      postCaption,
      postMediaUrl: postMediaUrl || undefined,
      commentId,
      commenterHandle: resolvedHandle,
      commenterName: resolvedCustomerName,
      commenterAvatar: commenterAvatar || undefined,
      commenterId: senderId || undefined,
      commentText: text.slice(0, 2000),
    });

    if (!leadOutcome.stored) {
      return jsonResponse({ ok: true, ingested: 0, suppressed: leadOutcome.suppressedReason });
    }
  }

  const inquiry: PendingStorefrontInquiry = {
    id: `tiktok_${crypto.randomUUID()}`,
    slug: matched.slug,
    userId: matched.userId,
    customerName: resolvedCustomerName,
    ...(identity
      ? {
          customerIdentityId: identity.id,
          provider: identity.provider,
          assetId: identity.assetId,
          externalCustomerId: identity.providerScopedId,
          ...(commenterHandle ? { customerHandle: commenterHandle } : {}),
        }
      : {}),
    channel: "TikTok",
    sectionTitle: isCommentEvent ? "TikTok comment" : "TikTok message",
    body: text.slice(0, 4000),
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
  await addPendingInquiry(inquiry);
  if (inquiry.conversationId) {
    await updateTenantThreadMeta(matched.userId, inquiry.conversationId, {
      lastCustomerMessageAt: inquiry.createdAt,
      statusLabel: "needs_action",
    }).catch(() => undefined);
  }
  await recordWebhookEvent({
    provider: "tiktok",
    eventType: isCommentEvent ? "comment" : "direct_message",
    tenantUserId: matched.userId,
    tenantSlug: matched.slug,
    status: inquiry.syncedToSupabase ? "ok" : "failed",
    httpStatus: 200,
    signatureVerified: true,
    payloadSummary: inquiry.syncedToSupabase
      ? `Ingested TikTok ${isCommentEvent ? "comment" : "DM"} from ${resolvedHandle}`
      : `TikTok ${isCommentEvent ? "comment" : "DM"} queued (inbox mirror failed — queued for sync retry)`,
    rawPayload: "",
    ...(inquiry.syncedToSupabase
      ? {}
      : { errorMessage: "Could not mirror TikTok message directly into inbox messages table." }),
  }).catch(() => undefined);
  return jsonResponse({ ok: true, ingested: 1, synced: inquiry.syncedToSupabase });
}

/** Cron-only queue drain; the caller proves itself with CRON_SECRET. */
export async function handleWebhookDrain(request: Request): Promise<Response> {
  const cronSecret = process.env["CRON_SECRET"]?.trim();
  if (!cronSecret) {
    return jsonResponse({ error: "CRON_SECRET is not configured." }, 503);
  }
  const authHeader = (request.headers.get("authorization") ?? "").trim();
  const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!provided || !safeTimingEqual(provided, cronSecret)) {
    return jsonResponse({ error: "Unauthorized worker drain request." }, 401);
  }
  const url = new URL(request.url);
  const limit = drainLimit(url.searchParams.get("limit"));
  try {
    const recovered = await recoverStuckWebhookJobs();
    const drained = await drainWebhookQueue({
      limit,
      trigger: "cron",
      recoverStuck: false,
      recoveredCountOverride: recovered.recoveredIds.length,
    });
    return jsonResponse({ ok: true, recovered, drained });
  } catch (err) {
    if (err instanceof WebhookDurabilityError) {
      return jsonResponse({ error: err.message, code: err.code, durable: false }, 503, {
        "Retry-After": "30",
      });
    }
    console.error("[webhooks/drain] unexpected error:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "Failed to drain webhook queue." }, 500);
  }
}
