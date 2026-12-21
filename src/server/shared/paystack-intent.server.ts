// Extracted from api.server.ts — behaviour unchanged.
import { type PaystackVerificationData, validatePaystackTransactionForIntent } from "../../lib/paystack-verification";
import { type PaymentRecord } from "../../lib/storefront-types";
import { getVerifiedMerchantPayoutAccount } from "../payout-accounts.server";
import { getPendingOrderByReference, getTenantPaymentsWorkspace, getTenantSettingsWorkspace } from "../storefront-store.server";

export type PaystackIntentCheck =
  | { ok: true; userId: string; record: PaymentRecord; data: PaystackVerificationData }
  | { ok: false; status: 403 | 404 | 409 | 502; error: string };

/** Stored intent lookup shared by every Paystack entry point; never creates records. */
export async function loadPaystackIntentForReference(params: {
  reference: string;
  expectedUserId?: string | undefined;
  expectedKey?: string | undefined;
}): Promise<
  | { ok: true; userId: string; record: PaymentRecord; expectedAmount: number; currency: string }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const ref = params.reference.trim();
  const bound = await getPendingOrderByReference(ref);
  if (!bound) return { ok: false, status: 404, error: "Order reference not found." };
  if (params.expectedUserId && bound.userId !== params.expectedUserId) {
    return { ok: false, status: 403, error: "Transaction does not belong to your workspace." };
  }
  const [pws, settingsWs, verifiedPayout] = await Promise.all([
    getTenantPaymentsWorkspace(bound.userId),
    getTenantSettingsWorkspace(bound.userId),
    getVerifiedMerchantPayoutAccount(bound.userId).catch(() => null),
  ]);
  const record = Object.values(pws.transactions).find(
    (t) => t.reference?.trim().toLowerCase() === ref.toLowerCase(),
  );
  if (!record) {
    return { ok: false, status: 409, error: "No payment intent exists for this reference." };
  }
  if (params.expectedKey && record.key !== params.expectedKey) {
    return { ok: false, status: 409, error: "Payment reference belongs to a different payment intent." };
  }
  if (
    record.orderNumber !== undefined &&
    bound.orderNumber > 0 &&
    bound.orderNumber !== record.orderNumber
  ) {
    return { ok: false, status: 409, error: "Payment reference belongs to a different order." };
  }
  const expectedAmount =
    record.status === "part-paid"
      ? Math.max(0, record.checkoutAmount - record.amountPaid)
      : record.checkoutAmount;
  if (!Number.isInteger(expectedAmount) || expectedAmount <= 0) {
    return { ok: false, status: 409, error: "Payment intent has an invalid expected amount." };
  }
  return {
    ok: true,
    userId: bound.userId,
    record,
    expectedAmount,
    currency: verifiedPayout?.currency || settingsWs.payments.checkoutCurrency || "NGN",
  };
}

/**
 * The single financial-integrity gate for authenticated verification, public checkout
 * callbacks and webhooks: stored intent + live Paystack evidence + full intent validation.
 */
export async function verifyPaystackReferenceAgainstIntent(params: {
  reference: string;
  paystackKey: string;
  expectedUserId?: string | undefined;
  expectedKey?: string | undefined;
}): Promise<PaystackIntentCheck> {
  const intent = await loadPaystackIntentForReference(params);
  if (!intent.ok) return intent;
  const res = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(intent.record.reference)}`,
    { headers: { Authorization: `Bearer ${params.paystackKey}` } },
  );
  const json = (await res.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: PaystackVerificationData;
  } | null;
  if (!res.ok || !json?.status || !json.data) {
    return { ok: false, status: 502, error: json?.message || "Paystack verification failed." };
  }
  const rec = intent.record;
  const keyOrderId = rec.key.startsWith("ord:") ? rec.key.slice(4) : "";
  const validation = validatePaystackTransactionForIntent(json.data, {
    merchantId: intent.userId,
    key: rec.key,
    orderId: rec.orderId || keyOrderId || undefined,
    orderNumber: rec.orderNumber,
    orderAmount: rec.orderAmount,
    expectedAmount: intent.expectedAmount,
    currency: intent.currency,
    subaccountCode: rec.subaccountCode,
    reference: rec.reference,
  });
  if (!validation.ok) return validation;
  return { ok: true, userId: intent.userId, record: rec, data: json.data };
}
