// Extracted from api.server.ts — behaviour unchanged.
import { createTimelineEvent } from "../../../lib/orders-pipeline";
import { DEFAULT_PLATFORM_FEE_PERCENT, NIGERIAN_BANK_DIRECTORY, buildAutomaticReceiptMessage, buildPaymentNudgeMessage, computeSettlementStatus, computeSharedFeeSplit, getKnownBankNamesForCode, isConfirmedSettlementStatus, isPaymentCompletedStatus, matchPaymentStatus, type HydratedPaymentRow, type PaymentsWorkspaceSummary, type PaystackBankOption } from "../../../lib/payments-ledger";
import { type PaystackSubaccountEvidence, validatePaystackSubaccountEvidence } from "../../../lib/payout-security";
import { type PaystackSettlementApiRecord } from "../../../lib/paystack-settlements";
import { validateRefundRequest } from "../../../lib/refunds";
import { extractStoreSlugFromHost, formatNaira, normalizeNigerianWhatsApp, type PaymentRecord, type PendingStorefrontOrder } from "../../../lib/storefront-types";
import { retypeDocumentToken } from "../../document-links.server";
import { getEffectiveMerchantFeePolicy, recordWebhookEvent } from "../../enterprise-store.server";
import { enqueueAndDispatchIgConversionEvent } from "../../meta-platform.server";
import { activateVerifiedMerchantPayoutAccount, assertSubaccountNotOwnedByAnotherMerchant, getMerchantPayoutState, getVerifiedMerchantPayoutAccount, verifyMerchantPasswordStepUp } from "../../payout-accounts.server";
import { reconcilePaystackSettlementWebhook, reconcilePaystackSettlementsForMerchant } from "../../paystack-settlements.server";
import { getRefundLedgerStore, type ReserveRefundResult } from "../../refund-ledger.server";
import { ackPendingItemsForUser, addPendingOrder, findConversationIdForCustomerIdentity, getConnectedChannelAssetId, getNextOrderNumberForUser, getPaymentDocumentKeyByReference, getPendingItemsForUser, getPendingOrderByReference, getStorefrontByUserId, getSupabaseAdminClient, getTenantChannels, getTenantCustomerIdentityById, getTenantOrdersWorkspace, getTenantPaymentsWorkspace, getTenantSettingsWorkspace, recordPaystackVerificationOutcome, resolveTenantExternalContact, updateTenantOrdersWorkspace, updateTenantPaymentsWorkspace } from "../../storefront-store.server";
import { WebhookDurabilityError, claimDurableWebhookEventIdempotency, enqueueVerifiedWebhookBatch, readBoundedRawBodyBytes, recordWebhookSecurityReject, sha256Hex } from "../../webhook-reliability.server";
import crypto from "node:crypto";
import { z } from "zod";
import { getSupabasePublicConfig, getUserScopedSupabaseClient, verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse, safeTimingEqual } from "../../shared/http.server";
import { fetchAllRowsPaged } from "../../shared/query.server";
import { loadPaystackIntentForReference, verifyPaystackReferenceAgainstIntent } from "../../shared/paystack-intent.server";
import { resolveAuthorizedMerchantWhatsAppCredentials } from "../../merchant-whatsapp.server";
import { recordMerchantSecurityNotification, requireMfaAssurance } from "../../mfa-assurance.server";
import {
  checkWhatsAppConsentEligibility,
  enforceWhatsApp24hWindowForText,
  sendMerchantWhatsAppTemplate,
} from "../../whatsapp-templates.server";
import { applyPaystackRefundEvent, buildPaystackSubaccountFields, checkRateLimit, createDocumentToken, isAsyncWebhookMode, markRefundAttemptFailed, parseOrderNumberFromReference, payoutAccountErrorResponse, reconcileOpenRefunds, requireVerifiedPayoutDestination, resolvePublicPayerEmail, sendWhatsAppCloudTextForUser, syncPaymentOutcomeToSupabaseAndReceipt, tryMirrorOrderToSupabaseAdmin, updateRefundAttempt } from "../../api.server";
import { applyRefundOutcome, duplicateRefundReply, refundIdempotencyKey } from "./service";
import { GeneratePaymentLinkSchema, VerifyOrderPaymentSchema, SendPaymentNudgeSchema, ConnectPaystackSubaccountSchema, IssuePaymentRefundSchema } from "./schemas";

export async function handleVerifyPayment(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const reference = (url.searchParams.get("reference") || url.searchParams.get("trxref"))?.trim();
  if (!reference) {
    return jsonResponse({ error: "Missing payment reference." }, 400);
  }

  const hostHeader = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  const slugHint =
    url.searchParams.get("slug")?.trim().toLowerCase() ||
    extractStoreSlugFromHost(hostHeader) ||
    "";

  const existing = await getPendingOrderByReference(reference);
  if (existing?.status === "paid") {
    const resolvedKey =
      (await getPaymentDocumentKeyByReference(existing.userId, reference)) || `ref:${existing.id}`;
    const docToken = createDocumentToken({
      userId: existing.userId,
      key: resolvedKey,
      orderNumber: existing.orderNumber,
    });
    return jsonResponse({
      status: "paid",
      paymentStatus: "confirmed",
      documentToken: docToken,
      invoicePath: `/doc/${encodeURIComponent(docToken)}?type=invoice`,
      receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(docToken, "receipt"))}?type=receipt`,
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference: existing.paymentReference,
      },
    });
  }

  if (!existing) {
    // Never recover or create an order from a caller-supplied reference.
    return jsonResponse({ error: "Order reference not found." }, 404);
  }
  if (slugHint && existing.slug && existing.slug !== slugHint) {
    return jsonResponse({ error: "Order reference not found." }, 404);
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  try {
    const check = await verifyPaystackReferenceAgainstIntent({
      reference,
      paystackKey,
      expectedUserId: existing.userId,
    });
    if (!check.ok) {
      if (check.status === 502) {
        return jsonResponse({ error: "Could not verify payment with Paystack." }, 502);
      }
      return jsonResponse({ error: check.error }, check.status);
    }
    const paystackStatus = check.data.status || "pending";
    const amountPaidNaira = Math.round((check.data.amount ?? 0) / 100);
    const metaOrderNum = parseOrderNumberFromReference(reference);
    {
      const outcome = await recordPaystackVerificationOutcome({
        reference,
        expectedUserId: check.userId,
        expectedPaymentKey: check.record.key,
        amountPaidNaira: paystackStatus === "success" ? amountPaidNaira : 0,
        paystackStatus,
        paystackChannel: check.data.channel,
        paidAt: check.data.paid_at,
      });

      if (outcome) {
        if (outcome.pendingOrder && outcome.pendingOrder.status === "paid") {
          const mirrored = await tryMirrorOrderToSupabaseAdmin(outcome.pendingOrder);
          if (mirrored && !outcome.pendingOrder.syncedToSupabase) {
            await ackPendingItemsForUser(outcome.userId, [outcome.pendingOrder.id], []);
          }
        }
        const finalRec = await syncPaymentOutcomeToSupabaseAndReceipt({
          userId: outcome.userId,
          paymentRecord: outcome.paymentRecord,
          autoSendReceipt: outcome.autoSendReceipt,
          origin: url.origin,
        });
        const orderNumber =
          existing.orderNumber ??
          outcome.pendingOrder?.orderNumber ??
          finalRec.orderNumber ??
          metaOrderNum ??
          0;
        const finalToken = createDocumentToken({
          userId: outcome.userId,
          key: finalRec.orderId ? `ord:${finalRec.orderId}` : finalRec.key,
          orderNumber,
        });
        const isConfirmed = finalRec.status === "confirmed" || finalRec.status === "overpaid";
        return jsonResponse({
          status: isConfirmed ? "paid" : finalRec.status,
          paymentStatus: finalRec.status,
          amountPaid: finalRec.amountPaid,
          receiptSent: finalRec.receiptSent,
          documentToken: finalToken,
          invoicePath: `/doc/${encodeURIComponent(finalToken)}?type=invoice`,
          receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(finalToken, "receipt"))}?type=receipt`,
          order: {
            orderNumber,
            customerName:
              existing.customerName || outcome.pendingOrder?.customerName || finalRec.customerName,
            itemsSummary:
              existing.itemsSummary || outcome.pendingOrder?.itemsSummary || finalRec.itemsSummary,
            total: existing.total ?? outcome.pendingOrder?.total ?? finalRec.orderAmount,
            reference,
          },
        });
      }
    }

    const docToken = createDocumentToken({
      userId: existing.userId,
      key: `ref:${existing.id}`,
      orderNumber: existing.orderNumber,
    });
    return jsonResponse({
      status: paystackStatus || "awaiting",
      paymentStatus: "awaiting",
      documentToken: docToken,
      invoicePath: `/doc/${encodeURIComponent(docToken)}?type=invoice`,
      receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(docToken, "receipt"))}?type=receipt`,
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference,
      },
    });
  } catch (err) {
    console.error("[payments/verify]", err);
    return jsonResponse({ error: "Could not verify payment with Paystack." }, 502);
  }
}

/**
 * Writes a provider refund outcome onto the payment and order. Callers pass only outcomes the
 * refund ledger has applied exactly once (or legacy refunds the ledger has never seen).
 */
export async function applyRefundOutcomeToPayment(p: {
  reference: string;
  kind: "processed" | "failed";
  amount: number;
  providerRefundId: string;
  failure?: string | undefined;
}): Promise<string | undefined> {
  let userId: string | undefined;
    const pending = await getPendingOrderByReference(p.reference);
    if (pending) {
      userId = pending.userId;
      let reconciled: PaymentRecord | undefined;
      await updateTenantPaymentsWorkspace(pending.userId, (cur) => {
        const entry = Object.values(cur.transactions).find(
          (t) => t.reference?.trim().toLowerCase() === p.reference.trim().toLowerCase(),
        );
        if (!entry) return cur;
        const next = applyRefundOutcome(entry, p, new Date().toISOString());
        if (!next) return cur;
        reconciled = next;

        return {
          ...cur,
          transactions: { ...cur.transactions, [entry.key]: next },
        };
      });

      if (reconciled) {
        const finalRefund = reconciled;
        await updateTenantOrdersWorkspace(pending.userId, (cur) => {
          const ordRec = cur.records[finalRefund.key];
          if (!ordRec) return cur;
          const now = new Date().toISOString();
          const confirmed =
            finalRefund.refundStatus === "partial" || finalRefund.refundStatus === "refunded";
          return {
            ...cur,
            records: {
              ...cur.records,
              [finalRefund.key]: {
                ...ordRec,
                refundFlag: finalRefund.refundStatus,
                refundAmount: confirmed ? finalRefund.refundAmount : ordRec.refundAmount,
                refundNote: finalRefund.refundReason,
                timeline: [
                  createTimelineEvent(
                    "refund",
                    confirmed
                      ? `Paystack confirmed ${finalRefund.refundStatus} refund; cumulative confirmed refund ${formatNaira(finalRefund.refundAmount)}.`
                      : `Paystack refund failed: ${finalRefund.refundFailureReason}`,
                    "auto",
                    now,
                  ),
                  ...ordRec.timeline,
                ].slice(0, 120),
                updatedAt: now,
              },
            },
          };
        });

        if (finalRefund.refundStatus === "refunded" && finalRefund.orderId) {
          const admin = getSupabaseAdminClient();
          if (admin) {
            await admin
              .from("orders")
              .update({ status: "refunded" })
              .eq("id", finalRefund.orderId)
              .eq("user_id", pending.userId);
          }
        }
      }
    }
  return userId;
}

export async function processPaystackWebhookPayload(rawBody: string): Promise<{
  status: "ok" | "failed";
  eventType: string;
  tenantUserId?: string;
  summary: string;
  errorMessage?: string;
}> {
  const payload = JSON.parse(rawBody) as {
    event?: string;
    data?: {
      id?: number | string;
      reference?: string;
      transaction_reference?: string;
      transaction?: { reference?: string };
      amount?: number;
      status?: string;
      channel?: string;
      paid_at?: string;
      reason?: string;
      message?: string;
    };
  };

  const eventType = payload.event || "unknown";
  if (eventType.trim().toLowerCase().startsWith("settlement.")) {
    const settlementResult = await reconcilePaystackSettlementWebhook({
      eventType,
      settlement: (payload.data ?? {}) as PaystackSettlementApiRecord,
      paystackKey: process.env["PAYSTACK_SECRET_KEY"]?.trim() || "",
    });
    return settlementResult;
  }

  const ref =
    payload.data?.reference ||
    payload.data?.transaction_reference ||
    payload.data?.transaction?.reference ||
    "";
  if (!ref) {
    return { status: "ok", eventType, summary: `${eventType} (no reference)` };
  }

  let tenantUserId: string | undefined;
  if (payload.event === "charge.success") {
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim() || "";
    if (!paystackKey) {
      return { status: "failed", eventType, summary: `${eventType} ${ref}`, errorMessage: "PAYSTACK_SECRET_KEY is not configured." };
    }
    // The webhook body is only a hint: re-read the transaction and apply the same gate
    // as authenticated and public verification before any financial write.
    const check = await verifyPaystackReferenceAgainstIntent({ reference: ref, paystackKey });
    if (!check.ok) {
      if (check.status === 502) {
        return { status: "failed", eventType, summary: `${eventType} ${ref}`, errorMessage: check.error };
      }
      return { status: "ok", eventType, summary: `${eventType} ${ref} rejected: ${check.error}` };
    }
    const verifiedStatus = check.data.status || "pending";
    const outcome = await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: check.userId,
      expectedPaymentKey: check.record.key,
      amountPaidNaira: verifiedStatus === "success" ? Math.round((check.data.amount ?? 0) / 100) : 0,
      paystackStatus: verifiedStatus,
      paystackChannel: check.data.channel,
      paidAt: check.data.paid_at,
    });
    if (outcome) {
      tenantUserId = outcome.userId;
      if (outcome.pendingOrder && outcome.pendingOrder.status === "paid") {
        const mirrored = await tryMirrorOrderToSupabaseAdmin(outcome.pendingOrder);
        if (mirrored && !outcome.pendingOrder.syncedToSupabase) {
          await ackPendingItemsForUser(outcome.userId, [outcome.pendingOrder.id], []);
        }
      }
      await syncPaymentOutcomeToSupabaseAndReceipt({
        userId: outcome.userId,
        paymentRecord: outcome.paymentRecord,
        autoSendReceipt: outcome.autoSendReceipt,
      });
      if (
        (outcome.paymentRecord.status === "confirmed" ||
          outcome.paymentRecord.status === "overpaid") &&
        outcome.paymentRecord.channel.toLowerCase().includes("instagram")
      ) {
        const tenantCh = await getTenantChannels(outcome.userId);
        const igRes = await resolveTenantExternalContact({
          userId: outcome.userId,
          channelOrProvider: "instagram",
          assetId:
            outcome.paymentRecord.assetId || getConnectedChannelAssetId(tenantCh, "instagram"),
          customerIdentityId: outcome.paymentRecord.customerIdentityId,
          conversationId: outcome.paymentRecord.conversationId,
          explicitRecipientId: outcome.paymentRecord.externalCustomerId,
          customerName: outcome.paymentRecord.customerName,
        });
        const igSid = igRes.status === "resolved" ? igRes.recipientId : undefined;
        await enqueueAndDispatchIgConversionEvent({
          userId: outcome.userId,
          eventName: "Purchase",
          eventId: `sb_purchase_${outcome.paymentRecord.reference}`,
          orderId: outcome.paymentRecord.orderId,
          orderNumber: outcome.paymentRecord.orderNumber,
          psidOrIgSid: igSid,
          valueNgn: outcome.paymentRecord.amountPaid || outcome.paymentRecord.orderAmount,
          currency: "NGN",
        }).catch(() => undefined);
      }
    }
  } else if (payload.event === "charge.failed" || payload.event === "charge.abandoned") {
    const intent = await loadPaystackIntentForReference({ reference: ref });
    if (!intent.ok) {
      return { status: "ok", eventType, summary: `${eventType} ${ref} ignored: ${intent.error}` };
    }
    tenantUserId = intent.userId;
    if (
      intent.record.paystackStatus === "success" ||
      intent.record.status === "confirmed" ||
      intent.record.status === "overpaid"
    ) {
      return {
        status: "ok",
        eventType,
        tenantUserId,
        summary: `${eventType} ${ref} ignored: payment already confirmed`,
      };
    }
    await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: intent.userId,
      expectedPaymentKey: intent.record.key,
      amountPaidNaira: 0,
      paystackStatus: payload.event === "charge.abandoned" ? "abandoned" : "failed",
    });
  } else if (
    payload.event === "refund.processed" ||
    payload.event === "refund.failed" ||
    payload.event === "refund.pending"
  ) {
    const applied = await applyPaystackRefundEvent({
      reference: ref,
      providerRefundId: payload.data?.id ? String(payload.data.id) : "",
      amount: Math.round((payload.data?.amount ?? 0) / 100),
      status:
        payload.event === "refund.processed"
          ? "processed"
          : payload.event === "refund.failed"
            ? "failed"
            : "pending",
      failure: payload.data?.reason || payload.data?.message,
    });
    tenantUserId = applied.userId;
  }

  return {
    status: "ok",
    eventType,
    ...(tenantUserId ? { tenantUserId } : {}),
    summary: `${eventType} ref=${ref}`,
  };
}

export async function handlePaystackWebhook(request: Request): Promise<Response> {
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: "missing_secret",
      detail: "PAYSTACK_SECRET_KEY is not configured.",
    });
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: "oversized_body",
      detail: `Payload exceeded ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse({ error: "Webhook payload too large." }, 413);
  }

  const signature = (request.headers.get("x-paystack-signature") ?? "").trim();
  const expected = crypto.createHmac("sha512", paystackKey).update(bodyRead.bytes).digest("hex");

  if (!signature || !safeTimingEqual(signature, expected)) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: signature ? "invalid_signature" : "missing_signature",
      detail: "Invalid Paystack HMAC-SHA512 signature.",
    });
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "signature_error",
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: "Invalid Paystack signature",
      rawPayload: "",
      errorMessage: "Signature verification failed",
    });
    return jsonResponse({ error: "Invalid Paystack signature." }, 401);
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);
  let parsedPaystack: {
    event?: unknown;
    data?: { id?: unknown; reference?: unknown; metadata?: { userId?: unknown } };
  };
  try {
    parsedPaystack = JSON.parse(rawBody) as typeof parsedPaystack;
  } catch (err) {
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "parse_error",
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: "Invalid webhook JSON",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Invalid JSON",
    });
    return jsonResponse({ error: "Invalid webhook JSON." }, 400);
  }

  const psEvent =
    typeof parsedPaystack?.event === "string" ? parsedPaystack.event.trim() : "unknown";
  const psEventId =
    parsedPaystack?.data?.id !== undefined && parsedPaystack?.data?.id !== null
      ? String(parsedPaystack.data.id).trim()
      : "";
  const psRef =
    typeof parsedPaystack?.data?.reference === "string" ? parsedPaystack.data.reference.trim() : "";
  const psTenantId =
    typeof parsedPaystack?.data?.metadata?.userId === "string"
      ? parsedPaystack.data.metadata.userId.trim()
      : "";
  const psIdemKey = `paystack:${psEvent}:${psEventId || psRef || rawBytesSha256.slice(0, 40)}`;

  let receipt: Awaited<ReturnType<typeof claimDurableWebhookEventIdempotency>>;
  try {
    receipt = await claimDurableWebhookEventIdempotency({
      endpoint: "paystack",
      provider: "paystack",
      idempotencyKey: psIdemKey,
      rawBytesSha256,
      ...(psTenantId ? { tenantUserId: psTenantId } : {}),
    });
  } catch (err) {
    const status = err instanceof WebhookDurabilityError ? 503 : 500;
    const code =
      err instanceof WebhookDurabilityError
        ? "webhook_storage_unavailable"
        : "webhook_persist_failed";
    return jsonResponse(
      {
        error: "Could not durably commit Paystack webhook receipt; please retry.",
        code,
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      status,
      status === 503 ? { "Retry-After": "30" } : undefined,
    );
  }

  if (receipt.duplicate) {
    return jsonResponse({
      received: true,
      duplicate: true,
      receiptId: receipt.receiptId,
      durable: receipt.durablyCommitted,
      storage: receipt.storageBackend,
    });
  }

  if (isAsyncWebhookMode(request)) {
    let batch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
    try {
      batch = await enqueueVerifiedWebhookBatch({
        signatureVerified: true,
        endpoint: "paystack",
        rawBytesSha256,
        items: [
          {
            provider: "paystack",
            endpoint: "paystack",
            appId: "paystack",
            assetId: psRef || psEvent,
            tenantUserId: psTenantId || "",
            tenantSlug: "",
            eventKind: `paystack.${psEvent}`,
            field: psEvent,
            ...(psEventId || psRef ? { remoteEventId: psEventId || psRef } : {}),
            fallbackFingerprintSource: { psEvent, psRef, rawBytesSha256 },
            conversationKey: `paystack:${psRef || psEventId || rawBytesSha256.slice(0, 16)}`,
            verifiedSecretSource: "paystack_secret",
            itemPayload: { rawBody },
            payloadSummary: `Paystack ${psEvent} (${psRef ? `ref:${psRef.slice(0, 12)}…` : "no-ref"})`,
          },
        ],
      });
    } catch (err) {
      const status = err instanceof WebhookDurabilityError ? 503 : 500;
      const code =
        err instanceof WebhookDurabilityError
          ? "webhook_storage_unavailable"
          : "webhook_persist_failed";
      return jsonResponse(
        {
          error: "Could not durably commit Paystack webhook receipt; please retry.",
          code,
          durable: false,
          detail: err instanceof Error ? err.message : "Persistence error",
        },
        status,
        status === 503 ? { "Retry-After": "30" } : undefined,
      );
    }
    const jobIds = batch.enqueuedJobs.map((j) => j.id);
    await recordWebhookEvent({
      provider: "paystack",
      eventType: `${psEvent}.queued`,
      ...(psTenantId ? { tenantUserId: psTenantId } : {}),
      status: "ok",
      httpStatus: 202,
      signatureVerified: true,
      receiptId: batch.receiptId,
      payloadSummary: `Paystack ${psEvent} queued=${jobIds.length} duplicates=${batch.duplicateCount}`,
      rawPayload: rawBody,
    });
    return jsonResponse(
      {
        ok: true,
        received: true,
        accepted: jobIds.length,
        queued: jobIds.length,
        duplicates: batch.duplicateCount,
        receiptId: batch.receiptId,
        durable: batch.durablyCommitted,
        storage: batch.storageBackend,
        jobIds,
      },
      202,
    );
  }

  try {
    const result = await processPaystackWebhookPayload(rawBody);
    const failed = result.status === "failed";
    await recordWebhookEvent({
      provider: "paystack",
      eventType: result.eventType,
      ...(result.tenantUserId ? { tenantUserId: result.tenantUserId } : {}),
      status: failed ? "failed" : "ok",
      httpStatus: failed ? 500 : 200,
      signatureVerified: true,
      receiptId: receipt.receiptId,
      payloadSummary: result.summary,
      rawPayload: rawBody,
      ...(failed && result.errorMessage ? { errorMessage: result.errorMessage } : {}),
    });
    if (failed) {
      return jsonResponse(
        {
          error: result.errorMessage || "Failed to verify Paystack webhook.",
          receiptId: receipt.receiptId,
          durable: receipt.durablyCommitted,
          storage: receipt.storageBackend,
        },
        500,
      );
    }
    return jsonResponse({
      received: true,
      duplicate: false,
      receiptId: receipt.receiptId,
      durable: receipt.durablyCommitted,
      storage: receipt.storageBackend,
    });
  } catch (err) {
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "processing_error",
      status: "failed",
      httpStatus: 500,
      signatureVerified: true,
      receiptId: receipt.receiptId,
      payloadSummary: "Paystack webhook processing failed",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Processing error",
    });
    return jsonResponse({ error: "Failed to process Paystack webhook." }, 500);
  }
}

const MAX_PENDING_PAYSTACK_RECONCILES = 10;

interface PaystackReconcileResult {
  reconciledCount: number;
  issues: Array<{ reference: string; reason: string }>;
}

async function reconcilePendingPaystackTransactions(params: {
  userId: string;
  paystackKey: string;
  transactions: PaymentRecord[];
  origin: string;
}): Promise<PaystackReconcileResult> {
  const candidates = params.transactions
    .filter((tx) => {
      const ref = tx.reference?.trim() || "";
      if (!ref) return false;
      if (tx.paystackStatus === "success" && (tx.amountPaid ?? 0) > 0) return false;
      if (tx.status === "confirmed" || tx.status === "overpaid") return false;
      return true;
    })
    .sort((a, b) => {
      const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return tb - ta;
    })
    .slice(0, MAX_PENDING_PAYSTACK_RECONCILES);

  if (candidates.length === 0) return { reconciledCount: 0, issues: [] };

  let reconciledCount = 0;
  const issues: Array<{ reference: string; reason: string }> = [];
  for (const tx of candidates) {
    const ref = tx.reference.trim();
    try {
      const check = await verifyPaystackReferenceAgainstIntent({
        reference: ref,
        paystackKey: params.paystackKey,
        expectedUserId: params.userId,
      });
      if (!check.ok) {
        if (issues.length < 5) {
          issues.push({ reference: ref, reason: check.error });
        }
        console.warn("[payments/reconcile] rejected", {
          reference: ref,
          status: check.status,
          error: check.error,
        });
        continue;
      }
      const verifiedStatus = check.data.status || "pending";
      if (verifiedStatus !== "success") {
        if (tx.status === "expired" && issues.length < 5) {
          issues.push({
            reference: ref,
            reason: `Paystack reports status "${verifiedStatus}".`,
          });
        }
        continue;
      }
      const outcome = await recordPaystackVerificationOutcome({
        reference: ref,
        expectedUserId: check.userId,
        expectedPaymentKey: check.record.key,
        amountPaidNaira: Math.round((check.data.amount ?? 0) / 100),
        paystackStatus: verifiedStatus,
        paystackChannel: check.data.channel,
        paidAt: check.data.paid_at,
      });
      if (!outcome) {
        if (issues.length < 5) {
          issues.push({
            reference: ref,
            reason: "Could not save the verified payment outcome.",
          });
        }
        continue;
      }
      reconciledCount += 1;
      if (outcome.pendingOrder && outcome.pendingOrder.status === "paid") {
        const mirrored = await tryMirrorOrderToSupabaseAdmin(outcome.pendingOrder);
        if (mirrored && !outcome.pendingOrder.syncedToSupabase) {
          await ackPendingItemsForUser(outcome.userId, [outcome.pendingOrder.id], []);
        }
      }
      await syncPaymentOutcomeToSupabaseAndReceipt({
        userId: outcome.userId,
        paymentRecord: outcome.paymentRecord,
        autoSendReceipt: outcome.autoSendReceipt,
        origin: params.origin,
      }).catch(() => undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Verification error.";
      console.warn("[payments/reconcile] error", { reference: ref, error: msg });
      if (issues.length < 5) {
        issues.push({ reference: ref, reason: "Could not complete Paystack verification right now." });
      }
    }
  }
  return { reconciledCount, issues };
}

function rankTransaction(tx: PaymentRecord): number {
  let score = 0;
  if (tx.status === "confirmed" || tx.status === "overpaid") score += 100;
  else if (tx.status === "part-paid" || (tx.amountPaid ?? 0) > 0) score += 60;
  if (tx.paystackStatus === "success") score += 40;
  if (tx.reference?.trim()) score += 20;
  if (tx.paymentUrl?.trim()) score += 10;
  return score;
}

function pickBetterTx(
  a: PaymentRecord | undefined,
  b: PaymentRecord | undefined,
): PaymentRecord | undefined {
  if (!a) return b;
  if (!b) return a;
  const ra = rankTransaction(a);
  const rb = rankTransaction(b);
  if (rb !== ra) return rb > ra ? b : a;
  return new Date(b.updatedAt || b.createdAt || 0).getTime() >=
    new Date(a.updatedAt || a.createdAt || 0).getTime()
    ? b
    : a;
}

export async function handleGetPaymentsWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const [
    initialPaymentWs,
    ordersWs,
    settingsWs,
    payoutState,
    storefront,
    pending,
    ordersRes,
    customersRes,
    profileRes,
  ] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getMerchantPayoutState(user.id),
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
    fetchAllRowsPaged(() => db.from("orders").select("*").order("order_number", { ascending: false })),
    fetchAllRowsPaged(() => db.from("customers").select("id,name,phone").order("created_at", { ascending: false })),
    db.from("profiles").select("business_name").eq("id", user.id).maybeSingle(),
  ]);

  if (ordersRes.error) {
    console.error("[payments/workspace] failed to load orders:", ordersRes.error.message);
    return jsonResponse({ error: "Could not load payments right now." }, 500);
  }

  const businessName = profileRes.data?.business_name || storefront?.businessName || "Oja Store";
  const verifiedPayoutAccount =
    payoutState.account?.status === "verified" ? payoutState.account : null;
  const subaccountCode = verifiedPayoutAccount?.subaccountCode.trim() || "";
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim() || "";

  const reqOrigin = new URL(request.url).origin;

  // Bounded live verification pass for pending or expired Paystack links so missed
  // webhooks or short link windows never leave a completed payment stuck as Expired.
  let paymentWs = initialPaymentWs;
  let activeOrdersRes = ordersRes;
  let reconcileIssues: Array<{ reference: string; reason: string }> = [];
  if (paystackKey) {
    const reconcileResult = await reconcilePendingPaystackTransactions({
      userId: user.id,
      paystackKey,
      transactions: Object.values(initialPaymentWs.transactions),
      origin: reqOrigin,
    }).catch(() => ({ reconciledCount: 0, issues: [] }));
    reconcileIssues = reconcileResult.issues;
    if (reconcileResult.reconciledCount > 0) {
      const [freshPaymentWs, freshOrdersRes] = await Promise.all([
        getTenantPaymentsWorkspace(user.id),
        fetchAllRowsPaged(() => db.from("orders").select("*").order("order_number", { ascending: false })),
      ]);
      paymentWs = freshPaymentWs;
      if (!freshOrdersRes.error) {
        activeOrdersRes = freshOrdersRes;
      }
    }
  }

  // Reconcile actual Paystack settlement batches & transactions before hydrating rows.
  const settlementSync = await reconcilePaystackSettlementsForMerchant({
    userId: user.id,
    subaccountCode,
    paystackKey,
    bankName: settingsWs.payments.bankName,
    accountNumber: settingsWs.payments.accountNumber,
  }).catch(() => ({
    paymentWorkspace: paymentWs,
    settlements: [],
    reconciledCount: 0,
    syncError: "Could not reconcile Paystack settlements right now.",
  }));
  paymentWs = settlementSync.paymentWorkspace;
  const settlements = settlementSync.settlements;

  const customers = customersRes.data ?? [];
  const customerByLowerName = new Map(customers.map((c) => [c.name.trim().toLowerCase(), c]));

  const rankPendingOrder = (p: PendingStorefrontOrder): number => {
    let score = 0;
    if (p.status === "paid") score += 100;
    if (p.paymentReference?.trim()) score += 20;
    if (p.paymentUrl?.trim()) score += 10;
    return score;
  };
  const pendingByOrderNumber = new Map<number, PendingStorefrontOrder>();
  for (const p of pending.orders) {
    const existing = pendingByOrderNumber.get(p.orderNumber);
    if (
      !existing ||
      rankPendingOrder(p) > rankPendingOrder(existing) ||
      (rankPendingOrder(p) === rankPendingOrder(existing) &&
        new Date(p.createdAt || 0).getTime() >= new Date(existing.createdAt || 0).getTime())
    ) {
      pendingByOrderNumber.set(p.orderNumber, p);
    }
  }

  const txByOrderId = new Map<string, PaymentRecord>();
  const txByOrderNumber = new Map<number, PaymentRecord>();
  for (const tx of Object.values(paymentWs.transactions)) {
    if (tx.orderId) {
      const winner = pickBetterTx(txByOrderId.get(tx.orderId), tx)!;
      txByOrderId.set(tx.orderId, winner);
    }
    if (tx.orderNumber) {
      const winner = pickBetterTx(txByOrderNumber.get(tx.orderNumber), tx)!;
      txByOrderNumber.set(tx.orderNumber, winner);
    }
  }

  const hydratedRows: HydratedPaymentRow[] = [];
  const usedTxKeys = new Set<string>();

  for (const ord of activeOrdersRes.data ?? []) {
    const orderKey = `ord:${ord.id}`;
    const storedPipeline = ordersWs.records[orderKey];
    const pendingMatch = pendingByOrderNumber.get(ord.order_number);
    const cust = customerByLowerName.get(ord.customer_name.trim().toLowerCase());
    const storedTx = pickBetterTx(
      pickBetterTx(paymentWs.transactions[orderKey], txByOrderId.get(ord.id)),
      txByOrderNumber.get(ord.order_number),
    );

    if (storedTx) usedTxKeys.add(storedTx.key);

    const documentToken = createDocumentToken({
      userId: user.id,
      key: orderKey,
      orderNumber: ord.order_number,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqOrigin}${invoicePath}`;
    const receiptUrl = `${reqOrigin}${receiptPath}`;

    const orderAmount = Math.max(0, storedTx?.orderAmount || ord.total || 0);
    const feeSplit = computeSharedFeeSplit(orderAmount);
    const checkoutAmount = storedTx?.checkoutAmount || feeSplit.checkoutAmount;
    const customerPhone =
      storedTx?.customerPhone ||
      storedPipeline?.customerPhone ||
      cust?.phone ||
      pendingMatch?.customerPhone ||
      "";
    const itemsSummary =
      storedTx?.itemsSummary ||
      ord.items ||
      pendingMatch?.itemsSummary ||
      `Order #${ord.order_number}`;

    const inferredPaid =
      storedTx?.amountPaid !== undefined && storedTx.amountPaid > 0
        ? storedTx.amountPaid
        : ord.status === "paid" || ord.status === "delivery" || ord.status === "delivered"
          ? orderAmount
          : 0;

    const reference = storedTx?.reference || pendingMatch?.paymentReference || "";
    const paymentUrl = storedTx?.paymentUrl || pendingMatch?.paymentUrl || "";

    const match = matchPaymentStatus({
      amountPaid: inferredPaid,
      expectedCheckoutAmount: checkoutAmount,
      orderAmount,
      paystackStatus: storedTx?.paystackStatus,
      expiresAt: storedTx?.expiresAt,
      hasPaymentLink: Boolean(reference || paymentUrl),
      supabaseOrderStatus: ord.status,
    });

    const paidAt =
      storedTx?.paidAt ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? storedPipeline?.paidAt || ord.updated_at || ord.created_at
        : undefined);

    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      explicitStatus: storedTx?.settlementStatus,
      settlementBatchId: storedTx?.settlementBatchId,
      settledAt: storedTx?.settledAt,
    });

    const nudgeDraft =
      storedTx?.nudgeDraft ||
      buildPaymentNudgeMessage({
        businessName,
        customerName: ord.customer_name,
        orderNumber: ord.order_number,
        itemsSummary,
        status: match.status,
        checkoutAmount,
        amountPaid: inferredPaid,
        paymentUrl,
        invoiceUrl,
      });

    const receiptMessage =
      storedTx?.receiptMessage ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? buildAutomaticReceiptMessage({
            businessName,
            customerName: ord.customer_name,
            orderNumber: ord.order_number,
            itemsSummary,
            orderAmount,
            customerFeeShare: storedTx?.customerFeeShare ?? feeSplit.customerFeeShare,
            amountPaid: inferredPaid || checkoutAmount,
            reference,
            paystackChannel: storedTx?.paystackChannel,
            paidAt,
            receiptUrl,
          })
        : "");

    const waDigits = normalizeNigerianWhatsApp(customerPhone);
    const whatsappNudgeUrl = waDigits
      ? `https://wa.me/${waDigits}?text=${encodeURIComponent(nudgeDraft)}`
      : null;
    const whatsappReceiptUrl =
      waDigits && receiptMessage
        ? `https://wa.me/${waDigits}?text=${encodeURIComponent(receiptMessage)}`
        : null;

    const refundStatus =
      storedTx?.refundStatus && storedTx.refundStatus !== "none"
        ? storedTx.refundStatus
        : ord.status === "refunded"
          ? "refunded"
          : (storedPipeline?.refundFlag ?? (match.status === "overpaid" ? "requested" : "none"));

    const refundAmount =
      storedTx?.refundAmount ??
      (storedPipeline?.refundAmount ||
        (refundStatus === "refunded"
          ? inferredPaid || orderAmount
          : match.status === "overpaid"
            ? match.overpaidBy
            : 0));

    hydratedRows.push({
      key: orderKey,
      orderId: ord.id,
      orderNumber: ord.order_number,
      customerName: ord.customer_name,
      customerPhone,
      customerEmail: storedTx?.customerEmail || pendingMatch?.customerEmail || "",
      channel: storedTx?.channel || ord.channel || "WhatsApp",
      itemsSummary,
      orderAmount,
      platformFee: storedTx?.platformFee ?? feeSplit.platformFee,
      providerFee: storedTx?.providerFee ?? feeSplit.providerFee,
      customerFeeShare: storedTx?.customerFeeShare ?? feeSplit.customerFeeShare,
      sellerFeeShare: storedTx?.sellerFeeShare ?? feeSplit.sellerFeeShare,
      checkoutAmount,
      netSettlement: storedTx?.netSettlement ?? feeSplit.netSettlement,
      subaccountCode: storedTx?.subaccountCode || subaccountCode,
      reference,
      paymentUrl,
      ...(storedTx?.expiresAt ? { expiresAt: storedTx.expiresAt } : {}),
      amountPaid: inferredPaid,
      status: match.status,
      paystackStatus:
        storedTx?.paystackStatus || (match.status === "confirmed" ? "success" : "pending"),
      paystackChannel: storedTx?.paystackChannel || "",
      ...(paidAt ? { paidAt } : {}),
      receiptSent: Boolean(storedTx?.receiptSent),
      ...(storedTx?.receiptSentAt ? { receiptSentAt: storedTx.receiptSentAt } : {}),
      receiptMessage,
      receiptChannel: storedTx?.receiptChannel || "",
      nudgeDraft,
      ...(storedTx?.lastNudgeAt ? { lastNudgeAt: storedTx.lastNudgeAt } : {}),
      settlementStatus,
      settlementBatchId: storedTx?.settlementBatchId || "",
      ...(storedTx?.settlementScheduledAt
        ? { settlementScheduledAt: storedTx.settlementScheduledAt }
        : {}),
      ...(settlementStatus === "completed" && storedTx?.settledAt
        ? { settledAt: storedTx.settledAt }
        : {}),
      ...(settlementStatus === "failed" && storedTx?.settlementFailureReason
        ? { settlementFailureReason: storedTx.settlementFailureReason }
        : {}),
      refundStatus,
      refundAmount,
      refundPendingAmount: storedTx?.refundPendingAmount ?? 0,
      refundReference: storedTx?.refundReference || "",
      refundFailureReason: storedTx?.refundFailureReason || "",
      refundConfirmationIds: storedTx?.refundConfirmationIds ?? [],
      refundReason:
        storedTx?.refundReason ||
        (match.status === "overpaid" ? `Overpaid by ${formatNaira(match.overpaidBy)}` : ""),
      ...(storedTx?.refundedAt ? { refundedAt: storedTx.refundedAt } : {}),
      createdAt: storedTx?.createdAt || ord.created_at,
      updatedAt: storedTx?.updatedAt || ord.updated_at,
      balanceDue: match.balanceDue,
      overpaidBy: match.overpaidBy,
      supabaseOrderStatus: ord.status,
      waDigits,
      whatsappNudgeUrl,
      whatsappReceiptUrl,
      documentToken,
      invoicePath,
      receiptPath,
    });
  }

  // Include storefront Paystack transactions not yet in Supabase orders table
  for (const tx of Object.values(paymentWs.transactions)) {
    if (usedTxKeys.has(tx.key)) continue;
    const documentToken = createDocumentToken({
      userId: user.id,
      key: tx.orderId ? `ord:${tx.orderId}` : tx.key,
      orderNumber: tx.orderNumber,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqOrigin}${invoicePath}`;
    const receiptUrl = `${reqOrigin}${receiptPath}`;

    const match = matchPaymentStatus({
      amountPaid: tx.amountPaid,
      expectedCheckoutAmount: tx.checkoutAmount,
      orderAmount: tx.orderAmount,
      paystackStatus: tx.paystackStatus,
      expiresAt: tx.expiresAt,
      hasPaymentLink: Boolean(tx.reference || tx.paymentUrl),
    });
    const nudgeDraft =
      tx.nudgeDraft ||
      buildPaymentNudgeMessage({
        businessName,
        customerName: tx.customerName,
        orderNumber: tx.orderNumber,
        itemsSummary: tx.itemsSummary,
        status: match.status,
        checkoutAmount: tx.checkoutAmount,
        amountPaid: tx.amountPaid,
        paymentUrl: tx.paymentUrl,
        invoiceUrl,
      });
    const receiptMessage =
      tx.receiptMessage ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? buildAutomaticReceiptMessage({
            businessName,
            customerName: tx.customerName,
            orderNumber: tx.orderNumber,
            itemsSummary: tx.itemsSummary,
            orderAmount: tx.orderAmount,
            customerFeeShare: tx.customerFeeShare,
            amountPaid: tx.amountPaid || tx.checkoutAmount,
            reference: tx.reference,
            paystackChannel: tx.paystackChannel,
            paidAt: tx.paidAt,
            receiptUrl,
          })
        : "");
    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      explicitStatus: tx.settlementStatus,
      settlementBatchId: tx.settlementBatchId,
      settledAt: tx.settledAt,
    });
    const waDigits = normalizeNigerianWhatsApp(tx.customerPhone);
    const hydratedRow: HydratedPaymentRow = {
      ...tx,
      status: match.status,
      settlementStatus,
      nudgeDraft,
      receiptMessage,
      balanceDue: match.balanceDue,
      overpaidBy: match.overpaidBy,
      supabaseOrderStatus:
        match.status === "confirmed" || match.status === "overpaid" ? "paid" : "awaiting",
      waDigits,
      whatsappNudgeUrl: waDigits
        ? `https://wa.me/${waDigits}?text=${encodeURIComponent(nudgeDraft)}`
        : null,
      whatsappReceiptUrl:
        waDigits && receiptMessage
          ? `https://wa.me/${waDigits}?text=${encodeURIComponent(receiptMessage)}`
          : null,
      documentToken,
      invoicePath,
      receiptPath,
    };
    if (settlementStatus !== "completed") {
      delete hydratedRow.settledAt;
    }
    if (settlementStatus !== "failed") {
      delete hydratedRow.settlementFailureReason;
    }
    hydratedRows.push(hydratedRow);
  }

  hydratedRows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const summary: PaymentsWorkspaceSummary = {
    confirmedNetTotal: hydratedRows
      .filter(
        (r) =>
          (r.status === "confirmed" || r.status === "overpaid") && r.refundStatus !== "refunded",
      )
      .reduce((s, r) => s + r.netSettlement, 0),
    confirmedGrossTotal: hydratedRows
      .filter((r) => r.status === "confirmed" || r.status === "overpaid")
      .reduce((s, r) => s + (r.amountPaid || r.checkoutAmount), 0),
    awaitingTotal: hydratedRows
      .filter((r) => r.status === "awaiting")
      .reduce((s, r) => s + r.checkoutAmount, 0),
    awaitingCount: hydratedRows.filter((r) => r.status === "awaiting").length,
    partPaidRemainingTotal: hydratedRows
      .filter((r) => r.status === "part-paid")
      .reduce((s, r) => s + r.balanceDue, 0),
    partPaidCount: hydratedRows.filter((r) => r.status === "part-paid").length,
    overpaidTotal: hydratedRows
      .filter((r) => r.status === "overpaid")
      .reduce((s, r) => s + r.overpaidBy, 0),
    overpaidCount: hydratedRows.filter((r) => r.status === "overpaid").length,
    expiredCount: hydratedRows.filter((r) => r.status === "expired").length,
    refundsTotal: hydratedRows
      .filter((r) => r.refundStatus === "partial" || r.refundStatus === "refunded")
      .reduce((s, r) => s + r.refundAmount, 0),
    refundsCount: hydratedRows.filter((r) => r.refundStatus !== "none").length,
    settlementConfirmedPendingTotal: hydratedRows
      .filter((r) => r.settlementStatus === "payment_confirmed" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementScheduledTotal: hydratedRows
      .filter((r) => r.settlementStatus === "scheduled" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementProcessingTotal: hydratedRows
      .filter((r) => r.settlementStatus === "processing" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementSettledTotal: hydratedRows
      .filter(
        (r) => isConfirmedSettlementStatus(r.settlementStatus) && r.refundStatus !== "refunded",
      )
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementFailedTotal: hydratedRows
      .filter((r) => r.settlementStatus === "failed" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementFailedCount: hydratedRows.filter(
      (r) => r.settlementStatus === "failed" && r.refundStatus !== "refunded",
    ).length,
    receiptsPendingCount: hydratedRows.filter(
      (r) => (r.status === "confirmed" || r.status === "overpaid") && !r.receiptSent,
    ).length,
  };

  return jsonResponse({
    rows: hydratedRows,
    settlements,
    ...(settlementSync.syncError ? { settlementSyncError: settlementSync.syncError } : {}),
    ...(reconcileIssues.length > 0 ? { reconcileIssues } : {}),
    summary,
    settingsPayments: {
      ...settingsWs.payments,
      verificationStatus: verifiedPayoutAccount ? "verified" : "unverified",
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
    subaccountConfigured: Boolean(verifiedPayoutAccount),
    payoutAccount: payoutState.account,
    payoutHistory: payoutState.history,
    payoutNotifications: payoutState.notifications,
    paystackConfigured: Boolean(paystackKey),
    businessName,
  });
}

export async function handleReconcileMerchantSettlements(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  const [verifiedAccount, settingsWs] = await Promise.all([
    getVerifiedMerchantPayoutAccount(user.id),
    getTenantSettingsWorkspace(user.id),
  ]);
  if (!verifiedAccount) {
    return jsonResponse(
      { error: "Connect and verify a Paystack payout subaccount before syncing settlements." },
      409,
    );
  }

  const sync = await reconcilePaystackSettlementsForMerchant({
    userId: user.id,
    subaccountCode: verifiedAccount.subaccountCode,
    paystackKey,
    bankName: verifiedAccount.bankName || settingsWs.payments.bankName,
    accountNumber: settingsWs.payments.accountNumber,
  });

  if (sync.syncError) {
    return jsonResponse(
      {
        error: sync.syncError,
        settlements: sync.settlements,
        reconciledCount: sync.reconciledCount,
      },
      502,
    );
  }

  return jsonResponse({
    ok: true,
    settlements: sync.settlements,
    reconciledCount: sync.reconciledCount,
  });
}

export async function handleGenerateOrderPaymentLink(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = GeneratePaymentLinkSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid payment link request." }, 400);
  }

  const { key, balanceOnly } = parsed.data;
  const payoutCheck = await requireVerifiedPayoutDestination(user.id);
  if (!payoutCheck.ok) return payoutCheck.response;
  const [paymentWs, ordersWs, settingsWs, storefront, profileRes] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getStorefrontByUserId(user.id),
    db.from("profiles").select("business_name").eq("id", user.id).maybeSingle(),
  ]);

  let orderId: string | undefined;
  let orderNumber: number | undefined;
  let customerName = "Customer";
  let customerPhone = "";
  let customerEmail = "";
  let channel = "WhatsApp · Paystack";
  let itemsSummary = "Order payment";
  let orderAmount = 0;
  let supabaseOrderStatus = "";

  let existingTx = paymentWs.transactions[key];
  if (key.startsWith("ord:")) {
    const id = key.slice(4);
    const { data: ord } = await db.from("orders").select("*").eq("id", id).maybeSingle();
    if (!ord) return jsonResponse({ error: "Order not found." }, 404);
    orderId = ord.id;
    orderNumber = ord.order_number;
    customerName = ord.customer_name;
    channel = ord.channel || channel;
    itemsSummary = ord.items || itemsSummary;
    orderAmount = ord.total;
    supabaseOrderStatus = ord.status;

    if (!existingTx || !existingTx.reference?.trim()) {
      let best = existingTx;
      for (const t of Object.values(paymentWs.transactions)) {
        if (t.orderId === ord.id || t.orderNumber === ord.order_number) {
          best = pickBetterTx(best, t);
        }
      }
      existingTx = best;
    }

    const storedPipeline = ordersWs.records[key];
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", ord.customer_name.trim())
      .limit(1)
      .maybeSingle();
    customerPhone = existingTx?.customerPhone || storedPipeline?.customerPhone || cust?.phone || "";
    customerEmail = existingTx?.customerEmail || "";
  } else if (existingTx) {
    orderId = existingTx.orderId;
    orderNumber = existingTx.orderNumber;
    customerName = existingTx.customerName;
    customerPhone = existingTx.customerPhone;
    customerEmail = existingTx.customerEmail;
    channel = existingTx.channel;
    itemsSummary = existingTx.itemsSummary;
    orderAmount = existingTx.orderAmount;
  } else {
    return jsonResponse({ error: "Order not found." }, 404);
  }

  const feePolicy = await getEffectiveMerchantFeePolicy(user.id);
  const feeSplit = computeSharedFeeSplit(orderAmount, feePolicy.feePercent);
  const currentMatch = matchPaymentStatus({
    amountPaid: existingTx?.amountPaid ?? 0,
    expectedCheckoutAmount: existingTx?.checkoutAmount || feeSplit.checkoutAmount,
    orderAmount,
    paystackStatus: existingTx?.paystackStatus,
    expiresAt: existingTx?.expiresAt,
    hasPaymentLink: Boolean(existingTx?.reference || existingTx?.paymentUrl),
    supabaseOrderStatus,
  });

  if (isPaymentCompletedStatus(currentMatch.status, supabaseOrderStatus)) {
    return jsonResponse(
      { error: "This payment is already confirmed and completed. No payment link is needed." },
      409,
    );
  }

  const previousPaid = existingTx?.amountPaid ?? 0;
  const remainingDue = Math.max(100, feeSplit.checkoutAmount - previousPaid);
  const chargeAmount =
    balanceOnly && currentMatch.status === "part-paid" ? remainingDue : feeSplit.checkoutAmount;

  if (chargeAmount < 100) {
    return jsonResponse(
      { error: "Paystack payment links require an order total of at least ₦100." },
      400,
    );
  }

  const slug = storefront?.slug || "shop";
  const orderNum = orderNumber ?? (await getNextOrderNumberForUser(user.id));
  const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const reqUrl = new URL(request.url);
  const callbackUrl = storefront?.published
    ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
    : `${reqUrl.origin}/payments?reference=${encodeURIComponent(reference)}`;

  const payerEmail = resolvePublicPayerEmail(customerEmail, slug, orderNum);
  const subaccountCode = payoutCheck.account.subaccountCode;
  const isPartialCharge = balanceOnly && chargeAmount < feeSplit.checkoutAmount;
  const platformFeeNaira = isPartialCharge
    ? Math.min(
        Math.round(chargeAmount * (DEFAULT_PLATFORM_FEE_PERCENT / 100)),
        feeSplit.platformFee,
      )
    : feeSplit.platformFee;

  const psBody: Record<string, unknown> = {
    email: payerEmail,
    amount: chargeAmount * 100,
    currency: payoutCheck.account.currency,
    reference,
    callback_url: callbackUrl,
    ...buildPaystackSubaccountFields({
      subaccountCode,
      chargeAmountNaira: chargeAmount,
      platformFeeNaira,
    }),
    metadata: {
      slug,
      userId: user.id,
      orderKey: key,
      orderId: orderId ?? "",
      orderNumber: orderNum,
      customerName,
      customerPhone,
      orderAmount,
      customerFeeShare: feeSplit.customerFeeShare,
      sellerFeeShare: feeSplit.sellerFeeShare,
      balanceOnly: Boolean(balanceOnly),
    },
  };

  try {
    const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(psBody),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
      return jsonResponse({ error: psJson.message || "Could not initialize Paystack link." }, 502);
    }

    const paymentUrl = psJson.data.authorization_url;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const businessName = profileRes.data?.business_name || storefront?.businessName || "Oja Store";

    const documentToken = createDocumentToken({
      userId: user.id,
      key: orderId ? `ord:${orderId}` : key,
      orderNumber: orderNum,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqUrl.origin}${invoicePath}`;

    // Store fresh reference on pendingOrders so public callback & webhook resolve immediately
    await addPendingOrder({
      id: `pay_${crypto.randomUUID()}`,
      slug,
      userId: user.id,
      orderNumber: orderNum,
      customerName,
      customerPhone,
      ...(customerEmail ? { customerEmail } : {}),
      deliveryAddress: ordersWs.records[key]?.deliveryAddress || "",
      itemsSummary,
      total: orderAmount,
      status: "awaiting",
      channel,
      paymentReference: reference,
      paymentUrl,
      createdAt: nowIso,
      syncedToSupabase: true,
    });

    const nextStatus = currentMatch.status === "part-paid" ? "part-paid" : "awaiting";
    const savedRec: PaymentRecord = {
      key,
      ...(orderId ? { orderId } : {}),
      orderNumber: orderNum,
      customerName,
      customerPhone,
      customerEmail,
      channel,
      itemsSummary,
      orderAmount,
      platformFee: feeSplit.platformFee,
      providerFee: feeSplit.providerFee,
      customerFeeShare: feeSplit.customerFeeShare,
      sellerFeeShare: feeSplit.sellerFeeShare,
      checkoutAmount: feeSplit.checkoutAmount,
      netSettlement: feeSplit.netSettlement,
      subaccountCode,
      reference,
      paymentUrl,
      expiresAt,
      amountPaid: existingTx?.amountPaid ?? 0,
      status: nextStatus,
      paystackStatus: "pending",
      paystackChannel: existingTx?.paystackChannel || "",
      ...(existingTx?.paidAt ? { paidAt: existingTx.paidAt } : {}),
      receiptSent: existingTx?.receiptSent ?? false,
      ...(existingTx?.receiptSentAt ? { receiptSentAt: existingTx.receiptSentAt } : {}),
      receiptMessage: existingTx?.receiptMessage || "",
      receiptChannel: existingTx?.receiptChannel || "",
      nudgeDraft: buildPaymentNudgeMessage({
        businessName,
        customerName,
        orderNumber: orderNum,
        itemsSummary,
        status: nextStatus,
        checkoutAmount: feeSplit.checkoutAmount,
        amountPaid: existingTx?.amountPaid ?? 0,
        paymentUrl,
        invoiceUrl,
      }),
      ...(existingTx?.lastNudgeAt ? { lastNudgeAt: existingTx.lastNudgeAt } : {}),
      settlementStatus: existingTx?.settlementStatus ?? "pending",
      settlementBatchId: existingTx?.settlementBatchId || "",
      ...(existingTx?.settledAt ? { settledAt: existingTx.settledAt } : {}),
      refundStatus: existingTx?.refundStatus ?? "none",
      refundAmount: existingTx?.refundAmount ?? 0,
      refundReference: existingTx?.refundReference || "",
      refundReason: existingTx?.refundReason || "",
      ...(existingTx?.refundedAt ? { refundedAt: existingTx.refundedAt } : {}),
      createdAt: existingTx?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    await updateTenantPaymentsWorkspace(user.id, (cur) => ({
      ...cur,
      transactions: { ...cur.transactions, [key]: savedRec },
    }));

    return jsonResponse({
      record: savedRec,
      paymentUrl,
      reference,
      documentToken,
      invoicePath,
      receiptPath,
    });
  } catch (err) {
    console.error("[payments/link]", err);
    return jsonResponse({ error: "Could not reach Paystack to generate link." }, 502);
  }
}

export async function handleVerifyOrderPayment(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = VerifyOrderPaymentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid verification request." }, 400);
  }

  // A caller may only verify a persisted intent in their own workspace. Never create
  // a financial record from a caller-supplied reference before this proof exists.
  const pws = await getTenantPaymentsWorkspace(user.id);
  const keyOrderId = parsed.data.key.startsWith("ord:") ? parsed.data.key.slice(4) : "";
  let storedRec = pws.transactions[parsed.data.key];
  let loadedOrder: { id: string; order_number: number; total: number; customer_name: string } | null =
    null;

  if (keyOrderId) {
    const { data: ord, error: orderError } = await db
      .from("orders")
      .select("id,order_number,total,customer_name")
      .eq("id", keyOrderId)
      .maybeSingle();
    if (orderError || !ord) {
      return jsonResponse({ error: "Order not found in your workspace." }, 404);
    }
    loadedOrder = ord;

    // WhatsApp reminder/follow-up links and storefront checkouts persist under `ref:...`
    // while the Payments page merges them onto `ord:<supabase_id>`. Resolve strictly
    // within this merchant's own transactions belonging to this order.
    if (!storedRec || !storedRec.reference?.trim()) {
      const requestedRef = parsed.data.reference?.trim() || "";
      const ordCustomerLower = ord.customer_name.trim().toLowerCase();
      let candidate: PaymentRecord | undefined;
      for (const t of Object.values(pws.transactions)) {
        if (!t.reference?.trim()) continue;
        const belongsToOrder =
          t.orderId === ord.id ||
          ((!t.orderId || t.orderId.startsWith("ord_")) &&
            t.orderNumber === ord.order_number &&
            (!t.customerName?.trim() ||
              t.customerName.trim().toLowerCase() === ordCustomerLower));
        if (!belongsToOrder) continue;
        if (requestedRef && t.reference.trim() !== requestedRef) continue;
        candidate = pickBetterTx(candidate, t);
      }
      if (candidate) {
        storedRec = candidate;
      }
    }
  }

  if (!storedRec || !storedRec.reference) {
    return jsonResponse({ error: "Generate a Paystack payment link first before verifying." }, 409);
  }

  const ref = storedRec.reference;
  if (parsed.data.reference && parsed.data.reference !== ref) {
    return jsonResponse({ error: "Payment reference does not match this payment intent." }, 409);
  }

  const isSyntheticStorefrontOrderId = Boolean(storedRec.orderId?.startsWith("ord_"));
  const orderId = loadedOrder?.id || (!isSyntheticStorefrontOrderId ? storedRec.orderId : "") || keyOrderId;
  if (
    keyOrderId &&
    storedRec.orderId &&
    !isSyntheticStorefrontOrderId &&
    keyOrderId !== storedRec.orderId
  ) {
    return jsonResponse({ error: "Payment intent belongs to a different order." }, 409);
  }

  if (orderId) {
    const ord =
      loadedOrder ??
      (
        await db
          .from("orders")
          .select("id,order_number,total,customer_name")
          .eq("id", orderId)
          .maybeSingle()
      ).data;
    if (!ord) {
      return jsonResponse({ error: "Order not found in your workspace." }, 404);
    }
    loadedOrder = ord;
    if (storedRec.orderNumber !== undefined && ord.order_number !== storedRec.orderNumber) {
      return jsonResponse({ error: "Payment intent belongs to a different order." }, 409);
    }
    if (ord.total !== storedRec.orderAmount) {
      return jsonResponse({ error: "Order total does not match this payment intent." }, 409);
    }
  }

  try {
    const check = await verifyPaystackReferenceAgainstIntent({
      reference: ref,
      paystackKey,
      expectedUserId: user.id,
      expectedKey: storedRec.key,
    });
    if (!check.ok) {
      if (check.status === 404) {
        return jsonResponse({ error: "Transaction does not belong to your workspace." }, 403);
      }
      return jsonResponse({ error: check.error }, check.status);
    }
    const psJson = { data: check.data };

    const paystackStatus = psJson.data.status || "pending";
    const amountPaidNaira = Math.round((psJson.data.amount ?? 0) / 100);
    const outcome = await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: user.id,
      expectedPaymentKey: storedRec.key,
      amountPaidNaira: paystackStatus === "success" ? amountPaidNaira : 0,
      paystackStatus,
      paystackChannel: psJson.data.channel,
      paidAt: psJson.data.paid_at,
    });

    // Defense in depth: the storage layer repeats the owner/key check before writing.
    if (!outcome || outcome.userId !== user.id || outcome.paymentRecord.key !== storedRec.key) {
      return jsonResponse({ error: "Transaction does not belong to your workspace." }, 403);
    }

    const finalRec = await syncPaymentOutcomeToSupabaseAndReceipt({
      userId: user.id,
      paymentRecord: outcome.paymentRecord,
      autoSendReceipt: outcome.autoSendReceipt,
      userDb: db,
      origin: new URL(request.url).origin,
      supabaseOrderId: loadedOrder?.id,
    });

    if (
      (finalRec.status === "confirmed" || finalRec.status === "overpaid") &&
      finalRec.channel.toLowerCase().includes("instagram")
    ) {
      const tenantCh = await getTenantChannels(user.id);
      const igRes = await resolveTenantExternalContact({
        userId: user.id,
        channelOrProvider: "instagram",
        assetId: finalRec.assetId || getConnectedChannelAssetId(tenantCh, "instagram"),
        customerIdentityId: finalRec.customerIdentityId,
        conversationId: finalRec.conversationId,
        explicitRecipientId: finalRec.externalCustomerId,
        customerName: finalRec.customerName,
      });
      const igSid = igRes.status === "resolved" ? igRes.recipientId : undefined;
      await enqueueAndDispatchIgConversionEvent({
        userId: user.id,
        eventName: "Purchase",
        eventId: `sb_purchase_${finalRec.reference}`,
        orderId: finalRec.orderId,
        orderNumber: finalRec.orderNumber,
        psidOrIgSid: igSid,
        valueNgn: finalRec.amountPaid || finalRec.orderAmount,
        currency: (psJson.data.currency || "NGN").toUpperCase(),
      }).catch(() => undefined);
    }

    return jsonResponse({ record: finalRec, paystackStatus });
  } catch (err) {
    console.error("[payments/verify-order]", err);
    return jsonResponse({ error: "Could not reach Paystack verification endpoint." }, 502);
  }
}

export async function handleSendPaymentNudgeOrReceipt(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SendPaymentNudgeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid nudge or receipt payload." }, 400);
  }

  const {
    key,
    kind,
    message: rawMessage,
    conversationId: reqConvoId,
    customerIdentityId: reqIdentityId,
    templatePayload,
  } = parsed.data;
  const pws = await getTenantPaymentsWorkspace(user.id);
  let rec = pws.transactions[key];
  let customerPhone = rec?.customerPhone ?? "";
  let customerName = rec?.customerName ?? "";
  let orderNumber = rec?.orderNumber;
  const effectiveIdentityId = reqIdentityId || rec?.customerIdentityId;

  if (!rec && key.startsWith("ord:")) {
    const id = key.slice(4);
    const { data: ord } = await db.from("orders").select("*").eq("id", id).maybeSingle();
    if (!ord) return jsonResponse({ error: "Order not found." }, 404);
    customerName = ord.customer_name;
    orderNumber = ord.order_number;
    if (effectiveIdentityId) {
      const boundIdentity = await getTenantCustomerIdentityById(user.id, effectiveIdentityId);
      if (boundIdentity?.phone) customerPhone = boundIdentity.phone;
    }
    if (!customerPhone) {
      const { data: custMatches } = await db
        .from("customers")
        .select("phone")
        .ilike("name", ord.customer_name.trim())
        .limit(5);
      const distinctPhones = Array.from(
        new Set(
          (custMatches ?? [])
            .map((c) => normalizeNigerianWhatsApp(c.phone || "") || (c.phone || "").trim())
            .filter(Boolean),
        ),
      );
      if (distinctPhones.length > 1) {
        return jsonResponse(
          {
            error: `Blocked to prevent misrouting: ${distinctPhones.length} distinct phone numbers belong to customers named "${ord.customer_name}". Pass a customerIdentityId or link the payment record directly.`,
            code: "ambiguous_customer_identity",
            candidateCount: distinctPhones.length,
          },
          409,
        );
      }
      customerPhone = distinctPhones[0] ?? "";
    }
  } else if (!rec) {
    return jsonResponse({ error: "Payment record not found." }, 404);
  }

  let targetConvoId =
    reqConvoId ||
    rec?.conversationId ||
    (effectiveIdentityId
      ? await findConversationIdForCustomerIdentity(user.id, effectiveIdentityId)
      : null) ||
    "";
  if (!targetConvoId) {
    const { data: convoMatches } = await db
      .from("conversations")
      .select("id")
      .ilike("customer_name", customerName.trim())
      .order("updated_at", { ascending: false })
      .limit(2);
    if ((convoMatches ?? []).length === 1) {
      targetConvoId = convoMatches![0]!.id;
    }
  }

  if (templatePayload) {
    const tplRes = await sendMerchantWhatsAppTemplate(user.id, {
      templateId: templatePayload.templateId,
      templateName: templatePayload.templateName,
      language: templatePayload.language,
      recipientPhone: customerPhone,
      customerName,
      customerIdentityId: effectiveIdentityId,
      conversationId: targetConvoId || undefined,
      orderId: rec?.orderId ?? (key.startsWith("ord:") ? key.slice(4) : undefined),
      orderNumber,
      paymentKey: key,
      variables: templatePayload.variables,
      contextSource: "payments",
      contextPurpose: kind === "receipt" ? "payment_receipt" : "payment_nudge",
      idempotencyKey: templatePayload.idempotencyKey,
      db,
    });
    if (!tplRes.ok) {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          error: tplRes.error,
          code: tplRes.code,
          missingPermissions: tplRes.missingPermissions,
          declinedPermissions: tplRes.declinedPermissions,
          reconnectUrl: tplRes.reconnectUrl,
          dispatch: tplRes.dispatch ?? null,
        },
        tplRes.httpStatus,
      );
    }

    const renderedMsg = tplRes.rendered?.fullText || rawMessage || templatePayload.templateName || "WhatsApp template";
    try {
      await db.from("follow_ups").insert({
        user_id: user.id,
        customer_name: customerName,
        kind: kind === "receipt" ? "Payment receipt" : "Payment nudge",
        message: renderedMsg,
        status: "sent",
      });
    } catch {
      // Non-fatal mirror
    }
    const latestPws = await getTenantPaymentsWorkspace(user.id);
    return jsonResponse({
      ok: true,
      sentViaCloudApi: true,
      cloudApiConfigured: true,
      wabaMessageId: tplRes.wabaMessageId,
      dispatch: tplRes.dispatch,
      rendered: tplRes.rendered,
      whatsappUrl: null,
      record: latestPws.transactions[key] ?? rec ?? null,
    });
  }

  const message = (rawMessage ?? "").trim();
  const credCheck = await resolveAuthorizedMerchantWhatsAppCredentials(user.id, {
    requireMessagingCapability: true,
  });
  if (!credCheck.ok && credCheck.blocked) {
    return jsonResponse(
      {
        ok: false,
        sentViaCloudApi: false,
        error: credCheck.error,
        code: credCheck.code,
        missingPermissions: credCheck.missingPermissions,
        declinedPermissions: credCheck.declinedPermissions,
        reconnectUrl: credCheck.reconnectUrl,
      },
      403,
    );
  }
  if (credCheck.ok) {
    const consentCheck = await checkWhatsAppConsentEligibility({
      userId: user.id,
      customerPhone,
      customerName,
      category: "UTILITY",
    });
    if (!consentCheck.allowed && consentCheck.code === "WHATSAPP_CONSENT_WITHDRAWN") {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: consentCheck.code,
          error: consentCheck.error,
        },
        403,
      );
    }

    const windowCheck = await enforceWhatsApp24hWindowForText({
      userId: user.id,
      db,
      conversationId: targetConvoId || undefined,
      customerPhone,
      customerName,
    });
    if (!windowCheck.ok) {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: windowCheck.code,
          error: windowCheck.error,
          window: windowCheck.window,
        },
        409,
      );
    }
  }

  const waSend = await sendWhatsAppCloudTextForUser(user.id, customerPhone, message);
  const whatsappUrl = waSend.waDigits
    ? `https://wa.me/${waSend.waDigits}?text=${encodeURIComponent(message)}`
    : null;

  const now = new Date().toISOString();

  // Log in Inbox & follow_ups (prefer bound conversationId/customerIdentityId; never guess among same-name threads)
  try {
    if (targetConvoId) {
      await db.from("messages").insert({
        user_id: user.id,
        conversation_id: targetConvoId,
        sender: "you",
        body: message,
      });
    }

    await db.from("follow_ups").insert({
      user_id: user.id,
      customer_name: customerName,
      kind: kind === "receipt" ? "Payment receipt" : "Payment nudge",
      message,
      status: waSend.sent || Boolean(whatsappUrl) ? "sent" : "draft",
    });
  } catch {
    // Non-fatal mirror
  }

  // Persist update in paymentWorkspaces & ordersWorkspaces
  await updateTenantPaymentsWorkspace(user.id, (cur) => {
    const existing = cur.transactions[key] ?? rec;
    if (!existing) return cur;
    const updated: PaymentRecord =
      kind === "receipt"
        ? {
            ...existing,
            receiptSent: true,
            receiptSentAt: now,
            receiptMessage: message,
            receiptChannel: waSend.sent ? "WhatsApp" : "WhatsApp link",
            updatedAt: now,
          }
        : {
            ...existing,
            nudgeDraft: message,
            lastNudgeAt: now,
            updatedAt: now,
          };
    rec = updated;
    return {
      ...cur,
      transactions: { ...cur.transactions, [key]: updated },
    };
  });

  if (key.startsWith("ord:")) {
    await updateTenantOrdersWorkspace(user.id, (cur) => {
      const ordRec = cur.records[key];
      if (!ordRec) return cur;
      return {
        ...cur,
        records: {
          ...cur.records,
          [key]: {
            ...ordRec,
            lastReminderAt: kind === "nudge" ? now : ordRec.lastReminderAt,
            timeline: [
              createTimelineEvent(
                "follow_up",
                kind === "receipt"
                  ? `Payment receipt sent for ${orderNumber ? `#${orderNumber}` : "order"}`
                  : `Payment nudge sent for ${orderNumber ? `#${orderNumber}` : "order"}`,
                "seller",
                now,
              ),
              ...ordRec.timeline,
            ].slice(0, 120),
            updatedAt: now,
          },
        },
      };
    });
  }

  return jsonResponse({
    ok: true,
    sentViaCloudApi: waSend.sent,
    cloudApiConfigured: waSend.cloudApiConfigured,
    ...(waSend.error ? { cloudApiError: waSend.error } : {}),
    whatsappUrl,
    record: rec ?? null,
  });
}

async function fetchLivePaystackBanks(paystackKey: string): Promise<PaystackBankOption[] | null> {
  try {
    const res = await fetch("https://api.paystack.co/bank?country=nigeria&currency=NGN&perPage=500", {
      headers: { Authorization: `Bearer ${paystackKey}` },
    });
    const json = (await res.json()) as {
      status?: boolean;
      data?: Array<{ name?: string; code?: string; active?: boolean }>;
    };
    if (!res.ok || !json.status || !Array.isArray(json.data) || json.data.length === 0) {
      return null;
    }
    const seen = new Set<string>();
    const banks: PaystackBankOption[] = [];
    for (const item of json.data) {
      const name = item.name?.trim() || "";
      const code = item.code?.trim() || "";
      if (!name || !code || item.active === false) continue;
      const key = `${code}:${name.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      banks.push({ name, code });
    }
    if (banks.length === 0) return null;
    banks.sort((a, b) => a.name.localeCompare(b.name));
    return banks;
  } catch {
    return null;
  }
}

export async function handleGetPaystackBanks(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ banks: NIGERIAN_BANK_DIRECTORY, source: "directory" });
  }

  const liveBanks = await fetchLivePaystackBanks(paystackKey);
  if (liveBanks) {
    return jsonResponse({ banks: liveBanks, source: "paystack" });
  }

  return jsonResponse({ banks: NIGERIAN_BANK_DIRECTORY, source: "directory" });
}

export async function handleConnectPaystackSubaccount(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const mfa = await requireMfaAssurance(request, {
    action: "payout_account_change",
    targetUserId: user.id,
    isImpersonated: Boolean(user.impersonatedBy),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ConnectPaystackSubaccountSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid subaccount setup details." },
      400,
    );
  }

  const input = parsed.data;
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "Paystack must be configured before a payout account can be verified." },
      503,
    );
  }
  if (!(await checkRateLimit(`payout-step-up:${user.id}`, 5, 15 * 60_000))) {
    return jsonResponse(
      { error: "Too many payout change attempts. Wait 15 minutes and try again." },
      429,
    );
  }

  const currentSettings = await getTenantSettingsWorkspace(user.id);
  const { url: supabaseUrl, key: supabaseKey } = getSupabasePublicConfig();
  if (!supabaseUrl || !supabaseKey) {
    return jsonResponse(
      { error: "Authentication service is temporarily unavailable." },
      503,
    );
  }
  let stepUpVerifiedAt: string;
  try {
    stepUpVerifiedAt = await verifyMerchantPasswordStepUp({
      userId: user.id,
      email: user.email,
      impersonated: Boolean(user.impersonatedBy),
      password: input.currentPassword,
      supabaseUrl,
      supabaseKey,
    });
  } catch (error) {
    return payoutAccountErrorResponse(error);
  }

  if (input.mode === "link") {
    const code = (input.existingSubaccountCode || "").trim();
    const accountNumber = (input.accountNumber || "").replace(/\D/g, "");
    const businessName = (input.businessName || "").trim();
    if (!/^ACCT_[A-Za-z0-9]+$/.test(code)) {
      return jsonResponse(
        { error: "Enter a valid Paystack Subaccount code (starts with ACCT_)." },
        400,
      );
    }
    if (!/^\d{10}$/.test(accountNumber) || businessName.length < 2) {
      return jsonResponse(
        {
          error:
            "Enter the exact settlement business name and 10-digit account number registered on this Paystack subaccount.",
        },
        400,
      );
    }

    try {
      await assertSubaccountNotOwnedByAnotherMerchant({ userId: user.id, subaccountCode: code });
    } catch (error) {
      return payoutAccountErrorResponse(error);
    }

    let remoteData: PaystackSubaccountEvidence | undefined;
    try {
      const res = await fetch(`https://api.paystack.co/subaccount/${encodeURIComponent(code)}`, {
        headers: { Authorization: `Bearer ${paystackKey}` },
      });
      const json = (await res.json()) as {
        status?: boolean;
        message?: string;
        data?: PaystackSubaccountEvidence;
      };
      if (!res.ok || !json.status || !json.data) {
        return jsonResponse(
          { error: json.message || "Paystack could not verify this subaccount." },
          res.status === 404 ? 404 : 502,
        );
      }
      remoteData = json.data;
    } catch {
      return jsonResponse(
        {
          error:
            "Paystack verification is unavailable. No payout details were saved and online checkout remains disabled.",
        },
        502,
      );
    }

    const verification = validatePaystackSubaccountEvidence(remoteData, {
      subaccountCode: code,
      accountNumber,
      businessName,
      bankName: input.bankName,
    });
    if (!verification.ok) {
      return jsonResponse(
        { error: verification.error, code: "PAYOUT_OWNERSHIP_MISMATCH" },
        verification.ownershipMismatch ? 409 : 502,
      );
    }

    try {
      const verified = {
        ...verification.value,
        bankName:
          NIGERIAN_BANK_DIRECTORY.find((bank) => bank.code === verification.value.bankCode)?.name ||
          verification.value.bankName,
      };
      const updated = await activateVerifiedMerchantPayoutAccount({
        userId: user.id,
        verified,
        stepUpVerifiedAt,
        currentSettings,
        payoutSchedule: input.payoutSchedule,
        autoSendReceipt: input.autoSendReceipt,
      });
      return jsonResponse({
        payments: updated.payments,
        subaccountCode: verified.subaccountCode,
        verificationStatus: "verified",
        notificationCreated: true,
      });
    } catch (error) {
      return payoutAccountErrorResponse(error);
    }
  }

  const cleanAcctNum = (input.accountNumber || "").replace(/\D/g, "");
  const bizName = (input.businessName || "").trim();
  if (!/^\d{10}$/.test(cleanAcctNum)) {
    return jsonResponse({ error: "Enter a valid 10-digit Nigerian bank account number." }, 400);
  }
  if (!input.bankCode) {
    return jsonResponse({ error: "Select your settlement bank." }, 400);
  }
  if (bizName.length < 2) {
    return jsonResponse({ error: "Enter the settlement business name." }, 400);
  }

  let createdData: PaystackSubaccountEvidence;
  try {
    const psRes = await fetch("https://api.paystack.co/subaccount", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        business_name: bizName,
        settlement_bank: input.bankCode,
        account_number: cleanAcctNum,
        percentage_charge: DEFAULT_PLATFORM_FEE_PERCENT,
        description: `Selliboo merchant subaccount for ${bizName}`,
      }),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: PaystackSubaccountEvidence;
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.subaccount_code) {
      return jsonResponse(
        { error: psJson.message || "Paystack could not verify and create this subaccount." },
        502,
      );
    }
    createdData = psJson.data;
  } catch {
    return jsonResponse(
      { error: "Could not connect to Paystack. No local payout destination was activated." },
      502,
    );
  }

  const code = (createdData.subaccount_code || "").trim();
  const allowedBankNames = getKnownBankNamesForCode(input.bankCode);
  let verification = validatePaystackSubaccountEvidence(createdData, {
    subaccountCode: code,
    accountNumber: cleanAcctNum,
    businessName: bizName,
    bankCode: input.bankCode,
    bankName: input.bankName,
    allowedBankNames,
  });
  if (!verification.ok && verification.ownershipMismatch) {
    const liveBanks = await fetchLivePaystackBanks(paystackKey);
    const liveNamesForCode = (liveBanks ?? [])
      .filter((bank) => bank.code === input.bankCode)
      .map((bank) => bank.name);
    if (liveNamesForCode.length > 0) {
      verification = validatePaystackSubaccountEvidence(createdData, {
        subaccountCode: code,
        accountNumber: cleanAcctNum,
        businessName: bizName,
        bankCode: input.bankCode,
        bankName: input.bankName,
        allowedBankNames: [...allowedBankNames, ...liveNamesForCode],
      });
    }
  }
  if (!verification.ok) {
    return jsonResponse(
      { error: verification.error, code: "PAYOUT_OWNERSHIP_MISMATCH" },
      verification.ownershipMismatch ? 409 : 502,
    );
  }

  try {
    await assertSubaccountNotOwnedByAnotherMerchant({
      userId: user.id,
      subaccountCode: verification.value.subaccountCode,
    });
    const verified = {
      ...verification.value,
      bankName:
        NIGERIAN_BANK_DIRECTORY.find((bank) => bank.code === verification.value.bankCode)?.name ||
        verification.value.bankName,
    };
    const updated = await activateVerifiedMerchantPayoutAccount({
      userId: user.id,
      verified,
      stepUpVerifiedAt,
      currentSettings,
      payoutSchedule: input.payoutSchedule,
      autoSendReceipt: input.autoSendReceipt,
    });
    return jsonResponse({
      payments: updated.payments,
      subaccountCode: verified.subaccountCode,
      verificationStatus: "verified",
      notificationCreated: true,
    });
  } catch (error) {
    return payoutAccountErrorResponse(error);
  }
}

export async function handleIssuePaymentRefund(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const mfa = await requireMfaAssurance(request, {
    action: "refund_issue",
    targetUserId: user.id,
    isImpersonated: Boolean(user.impersonatedBy),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = IssuePaymentRefundSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid refund request." },
      400,
    );
  }

  const { key, refundType, amount, reason } = parsed.data;
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ error: "Paystack is not configured; no refund was recorded." }, 503);
  }

  const ledger = getRefundLedgerStore();
  try {
    await reconcileOpenRefunds(user.id, key, paystackKey);
  } catch (err) {
    console.error("[payments/refund] reconcile", err);
  }

  const pws = await getTenantPaymentsWorkspace(user.id);
  const existing = pws.transactions[key];
  if (!existing) return jsonResponse({ error: "Payment record not found." }, 404);
  if (!existing.reference) {
    return jsonResponse(
      { error: "This payment has no Paystack reference. Use manual order reconciliation instead." },
      409,
    );
  }

  // In-flight states are left to the ledger, which answers duplicates and concurrent attempts.
  const validation = validateRefundRequest(existing, { amount, refundType });
  if (!validation.ok && existing.refundStatus !== "pending" && existing.refundStatus !== "requested") {
    return jsonResponse({ error: validation.error }, 409);
  }

  // Without a client key, identical submissions within the same minute are one request.
  const idempotencyKey = refundIdempotencyKey({
    clientKey: parsed.data.idempotencyKey,
    paymentKey: key,
    amount,
    alreadyRefunded: existing.refundAmount,
    nowMs: Date.now(),
  });

  let reservation: ReserveRefundResult;
  try {
    reservation = await ledger.reserve({
      userId: user.id,
      paymentKey: key,
      amount,
      idempotencyKey,
      reason,
      payment: {
        amountPaid: existing.amountPaid,
        refundAmount: existing.refundAmount,
        reference: existing.reference,
      },
    });
  } catch (err) {
    console.error("[payments/refund] reserve", err);
    return jsonResponse({ error: "Refunds are temporarily unavailable; nothing was submitted." }, 503);
  }

  if (reservation.outcome === "duplicate") {
    const r = reservation.refund;
    const current = (await getTenantPaymentsWorkspace(user.id)).transactions[key];
    if (r.status === "failed") {
      return jsonResponse({ error: r.failureReason || "This refund request failed.", record: current }, 409);
    }
    if (r.status === "reserved") {
      return jsonResponse(
        { error: "This refund is already being submitted.", retrySameRequest: true, record: current },
        409,
      );
    }
    const reply = duplicateRefundReply(r);
    return jsonResponse({ record: current, ...reply.body }, reply.status);
  }

  if (reservation.outcome === "rejected") {
    const messages: Record<typeof reservation.code, string> = {
      PAYMENT_NOT_FOUND: "Payment record not found.",
      REFUND_IN_FLIGHT: "A refund is already awaiting Paystack confirmation.",
      PAYMENT_NOT_REFUNDABLE: "Only provider-confirmed payments can be refunded online.",
      REFUND_EXCEEDS_REMAINING: `Refund amount exceeds the remaining refundable balance of ₦${(reservation.remaining ?? 0).toLocaleString("en-US")}.`,
    };
    return jsonResponse({ error: messages[reservation.code] }, reservation.code === "PAYMENT_NOT_FOUND" ? 404 : 409);
  }

  const reserved = reservation.refund;
  if (refundType === "full" && reservation.remaining !== 0) {
    await ledger.recordSubmission({ refundId: reserved.id, result: "rejected", failure: "Full refund must equal the remaining balance." });
    return jsonResponse(
      { error: `A full refund must equal the remaining balance of ₦${(reservation.remaining + amount).toLocaleString("en-US")}.` },
      409,
    );
  }

  const attemptRef = `RFND-${reserved.id}`;
  const requestedAt = new Date().toISOString();
  const requestedRec: PaymentRecord = {
    ...existing,
    refundStatus: "requested",
    refundPendingAmount: amount,
    refundReference: attemptRef,
    refundReason: reason,
    refundFailureReason: "",
    updatedAt: requestedAt,
  };
  await updateTenantPaymentsWorkspace(user.id, (cur) => ({
    ...cur,
    transactions: { ...cur.transactions, [key]: requestedRec },
  }));

  const addOrderEvent = async (flag: PaymentRecord["refundStatus"], message: string) => {
    await updateTenantOrdersWorkspace(user.id, (cur) => {
      const ordRec = cur.records[key];
      if (!ordRec) return cur;
      return {
        ...cur,
        records: {
          ...cur.records,
          [key]: {
            ...ordRec,
            refundFlag: flag,
            refundAmount: ordRec.refundAmount,
            refundNote: reason,
            timeline: [
              createTimelineEvent("refund", message, "seller", new Date().toISOString()),
              ...ordRec.timeline,
            ].slice(0, 120),
            updatedAt: new Date().toISOString(),
          },
        },
      };
    });
  };
  await addOrderEvent(
    "requested",
    `Refund requested (${formatNaira(amount)}); awaiting Paystack submission: ${reason}`,
  );

  let rRes: Response;
  let rJson: { status?: boolean; message?: string; data?: { id?: number | string; status?: string } } | null;
  try {
    rRes = await fetch("https://api.paystack.co/refund", {
      method: "POST",
      headers: { Authorization: `Bearer ${paystackKey}`, "content-type": "application/json" },
      body: JSON.stringify({ transaction: existing.reference, amount: amount * 100, merchant_note: reason }),
    });
    rJson = (await rRes.json().catch(() => null)) as typeof rJson;
  } catch (err) {
    // The request may or may not have reached Paystack: hold the balance and reconcile later.
    const failure = err instanceof Error ? err.message : "Paystack could not be reached.";
    await ledger.recordSubmission({ refundId: reserved.id, result: "unknown", failure });
    const held = await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({
      ...rec,
      refundStatus: "pending",
      updatedAt: new Date().toISOString(),
    }));
    await addOrderEvent("pending", `Paystack reply lost (${formatNaira(amount)}); refund held for reconciliation.`);
    return jsonResponse(
      {
        record: held ?? (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: false,
        refundReference: attemptRef,
        confirmationStatus: "unknown",
      },
      202,
    );
  }

  const definitiveRejection = rRes.status >= 400 && rRes.status < 500 && rJson?.status === false;
  if (!rRes.ok || !rJson?.status || !rJson.data?.id) {
    const failure = rJson?.message || "Paystack did not accept the refund request.";
    if (definitiveRejection) {
      const row = await ledger.recordSubmission({ refundId: reserved.id, result: "rejected", failure });
      if (row.status === "failed") {
        await markRefundAttemptFailed(user.id, key, reserved.id, failure);
        await addOrderEvent("failed", `Paystack refund not accepted: ${failure}`);
        return jsonResponse(
          { error: failure, record: (await getTenantPaymentsWorkspace(user.id)).transactions[key], paystackSynced: false },
          502,
        );
      }
    } else {
      await ledger.recordSubmission({ refundId: reserved.id, result: "unknown", failure });
      await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({ ...rec, refundStatus: "pending", updatedAt: new Date().toISOString() }));
    }
    return jsonResponse(
      {
        record: (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: false,
        refundReference: attemptRef,
        confirmationStatus: "unknown",
      },
      202,
    );
  }

  const providerRefundId = String(rJson.data.id);
  const row = await ledger.recordSubmission({ refundId: reserved.id, result: "accepted", providerRefundId });
  const refundReference = `PS-RFND-${row.providerRefundId ?? providerRefundId}`;
  if (row.status === "processed" || row.status === "failed") {
    // The webhook won the race and already reconciled this refund.
    return jsonResponse(
      {
        record: (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: true,
        refundReference,
        confirmationStatus: row.status === "processed" ? "processed" : "pending",
      },
      row.status === "processed" ? 200 : 202,
    );
  }
  const pendingRec = await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({
    ...rec,
    refundStatus: "pending",
    refundReference,
    refundPendingAmount: amount,
    updatedAt: new Date().toISOString(),
  }));
  await addOrderEvent(
    "pending",
    `Paystack accepted refund (${formatNaira(amount)}); confirmation pending: ${reason}`,
  );
  await recordMerchantSecurityNotification({
    userId: user.id,
    kind: "refund_issued",
    title: "Refund submitted to Paystack",
    body: `A refund of ${formatNaira(amount)} (${refundReference}) was submitted for ${key}.`,
    metadata: {
      paymentKey: key,
      amount,
      refundType,
      refundReference,
      confirmationStatus: "pending",
    },
  }).catch(() => undefined);
  return jsonResponse(
    {
      record: pendingRec ?? (await getTenantPaymentsWorkspace(user.id)).transactions[key],
      paystackSynced: true,
      refundReference,
      confirmationStatus: "pending",
      remainingRefundable: reservation.remaining,
    },
    202,
  );
}

export async function handleReconcilePaymentRefunds(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) return jsonResponse({ error: "Paystack is not configured." }, 503);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const parsed = z.object({ key: z.string().trim().min(1).max(140) }).safeParse(body);
  if (!parsed.success) return jsonResponse({ error: "Invalid reconcile request." }, 400);
  const record = (await getTenantPaymentsWorkspace(user.id)).transactions[parsed.data.key];
  if (!record) return jsonResponse({ error: "Payment record not found." }, 404);
  try {
    await reconcileOpenRefunds(user.id, parsed.data.key, paystackKey);
    const open = await getRefundLedgerStore().listOpen(user.id, parsed.data.key);
    const after = (await getTenantPaymentsWorkspace(user.id)).transactions[parsed.data.key];
    return jsonResponse({ record: after ?? null, openRefunds: open.length });
  } catch (err) {
    console.error("[payments/refund/reconcile]", err);
    return jsonResponse({ error: "Could not check this refund with Paystack right now." }, 503);
  }
}
