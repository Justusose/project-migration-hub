export interface PaystackVerificationData {
  status?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  channel?: string;
  paid_at?: string;
  subaccount_code?: string;
  subaccount?: string | { subaccount_code?: string };
  metadata?: Record<string, unknown>;
}

export interface PaystackPaymentIntent {
  merchantId: string;
  key: string;
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  orderAmount: number;
  expectedAmount: number;
  currency: string;
  subaccountCode: string;
  reference: string;
}

export type PaystackIntentValidation =
  { ok: true } | { ok: false; status: 403 | 409; error: string };

function metadataString(metadata: Record<string, unknown>, key: string): string {
  const value = metadata[key];
  return typeof value === "string" ? value.trim() : "";
}

function metadataNumber(metadata: Record<string, unknown>, key: string): number | null {
  const value = metadata[key];
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return null;
}

/**
 * Validates provider-owned evidence against the locally persisted payment intent.
 * Callers must run this before creating or modifying any financial record.
 */
export function validatePaystackTransactionForIntent(
  data: PaystackVerificationData,
  intent: PaystackPaymentIntent,
): PaystackIntentValidation {
  if (!data.reference || data.reference !== intent.reference) {
    return { ok: false, status: 409, error: "Paystack returned a different payment reference." };
  }

  const metadata = data.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return { ok: false, status: 409, error: "Paystack transaction metadata is missing." };
  }

  const providerMerchantId = metadataString(metadata, "userId");
  if (providerMerchantId && providerMerchantId !== intent.merchantId) {
    return { ok: false, status: 403, error: "Transaction does not belong to your workspace." };
  }

  const providerKey = metadataString(metadata, "orderKey");
  if (providerKey && providerKey !== intent.key) {
    return {
      ok: false,
      status: 409,
      error: "Payment reference belongs to a different payment intent.",
    };
  }
  if (intent.key.startsWith("ord:") && providerKey !== intent.key) {
    return { ok: false, status: 409, error: "Paystack transaction is missing its payment intent." };
  }

  const providerOrderId = metadataString(metadata, "orderId");
  if (intent.orderId && providerOrderId !== intent.orderId) {
    return { ok: false, status: 409, error: "Payment reference belongs to a different order." };
  }

  if (
    intent.orderNumber !== undefined &&
    metadataNumber(metadata, "orderNumber") !== intent.orderNumber
  ) {
    return { ok: false, status: 409, error: "Paystack order number does not match this payment." };
  }

  if (metadataNumber(metadata, "orderAmount") !== intent.orderAmount) {
    return { ok: false, status: 409, error: "Paystack order amount does not match this payment." };
  }

  if (
    !Number.isInteger(data.amount) ||
    !Number.isInteger(intent.expectedAmount) ||
    data.amount !== intent.expectedAmount * 100
  ) {
    return {
      ok: false,
      status: 409,
      error: "Paystack amount does not match the expected payment.",
    };
  }

  if ((data.currency || "").toUpperCase() !== intent.currency.toUpperCase()) {
    return { ok: false, status: 409, error: "Paystack currency does not match this payment." };
  }

  const providerSubaccount = (
    (typeof data.subaccount === "string"
      ? data.subaccount
      : data.subaccount?.subaccount_code) ||
    data.subaccount_code ||
    ""
  ).trim();
  if (providerSubaccount !== intent.subaccountCode.trim()) {
    return {
      ok: false,
      status: 409,
      error: "Paystack settlement destination does not match this payment.",
    };
  }

  return { ok: true };
}
