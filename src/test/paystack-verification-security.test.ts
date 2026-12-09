import { describe, expect, it } from "vitest";
import {
  validatePaystackTransactionForIntent,
  type PaystackPaymentIntent,
  type PaystackVerificationData,
} from "../lib/paystack-verification";

const intent: PaystackPaymentIntent = {
  merchantId: "merchant-a",
  key: "ord:order-a",
  orderId: "order-a",
  orderNumber: 1042,
  orderAmount: 25000,
  expectedAmount: 25425,
  currency: "NGN",
  subaccountCode: "ACCT_merchant_a",
  reference: "OJA-1042-ABC123",
};

function validTransaction(): PaystackVerificationData {
  return {
    status: "success",
    reference: intent.reference,
    amount: 2542500,
    currency: "NGN",
    subaccount: { subaccount_code: "ACCT_merchant_a" },
    metadata: {
      userId: "merchant-a",
      orderKey: "ord:order-a",
      orderId: "order-a",
      orderNumber: 1042,
      orderAmount: 25000,
    },
  };
}

function expectRejected(data: PaystackVerificationData, message: string) {
  const result = validatePaystackTransactionForIntent(data, intent);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toBe(message);
}

describe("Paystack payment intent validation", () => {
  it("accepts a provider transaction matching every persisted intent field", () => {
    expect(validatePaystackTransactionForIntent(validTransaction(), intent)).toEqual({ ok: true });
  });

  it("rejects a reference different from the internal payment intent", () => {
    expectRejected(
      { ...validTransaction(), reference: "OJA-1042-OTHER" },
      "Paystack returned a different payment reference.",
    );
  });

  it("rejects another merchant's transaction", () => {
    const data = validTransaction();
    data.metadata = { ...data.metadata, userId: "merchant-b" };
    expectRejected(data, "Transaction does not belong to your workspace.");
  });

  it("rejects a missing internal payment intent in provider metadata", () => {
    const data = validTransaction();
    data.metadata = { ...data.metadata, orderKey: "" };
    expectRejected(data, "Paystack transaction is missing its payment intent.");
  });

  it("rejects a different order ID", () => {
    const data = validTransaction();
    data.metadata = { ...data.metadata, orderId: "order-b" };
    expectRejected(data, "Payment reference belongs to a different order.");
  });

  it("rejects an unexpected settlement amount", () => {
    expectRejected(
      { ...validTransaction(), amount: 2500000 },
      "Paystack amount does not match the expected payment.",
    );
  });

  it("rejects an unexpected currency", () => {
    expectRejected(
      { ...validTransaction(), currency: "USD" },
      "Paystack currency does not match this payment.",
    );
  });

  it("rejects an unexpected settlement destination", () => {
    expectRejected(
      { ...validTransaction(), subaccount: { subaccount_code: "ACCT_merchant_b" } },
      "Paystack settlement destination does not match this payment.",
    );
  });

  it("rejects a split settlement when the intent expects the main account", () => {
    const mainAccountIntent = { ...intent, subaccountCode: "" };
    const result = validatePaystackTransactionForIntent(validTransaction(), mainAccountIntent);
    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "Paystack settlement destination does not match this payment.",
    });
  });
});
