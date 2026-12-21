import { describe, expect, it } from "vitest";
import {
  maskPayoutAccountNumber,
  validatePaystackSubaccountEvidence,
  type PaystackSubaccountEvidence,
} from "../lib/payout-security";

const expected = {
  subaccountCode: "ACCT_merchant123",
  accountNumber: "0123456789",
  businessName: "Adanna Beauty Store",
  bankCode: "057",
  bankName: "Zenith Bank",
};

function evidence(): PaystackSubaccountEvidence {
  return {
    active: true,
    subaccount_code: expected.subaccountCode,
    account_number: expected.accountNumber,
    business_name: expected.businessName,
    settlement_bank: expected.bankCode,
    currency: "NGN",
  };
}

describe("Paystack payout ownership evidence", () => {
  it("accepts only an active remote subaccount with exact merchant details", () => {
    const result = validatePaystackSubaccountEvidence(evidence(), expected);
    expect(result).toMatchObject({
      ok: true,
      value: {
        subaccountCode: expected.subaccountCode,
        accountNumber: expected.accountNumber,
        accountNumberMasked: "••••••6789",
        currency: "NGN",
      },
    });
  });

  it.each([
    ["inactive account", { ...evidence(), active: false }],
    ["different account number", { ...evidence(), account_number: "9876543210" }],
    ["different business", { ...evidence(), business_name: "Another Merchant" }],
    ["different subaccount", { ...evidence(), subaccount_code: "ACCT_someone_else" }],
    ["different bank", { ...evidence(), settlement_bank: "011" }],
  ])("rejects %s", (_label, data) => {
    expect(validatePaystackSubaccountEvidence(data, expected).ok).toBe(false);
  });

  it("rejects incomplete provider evidence instead of filling it from browser input", () => {
    const incomplete = evidence();
    delete incomplete.account_number;
    delete incomplete.business_name;
    expect(validatePaystackSubaccountEvidence(incomplete, expected).ok).toBe(false);
  });

  it("stores only a masked account number in verified evidence", () => {
    expect(maskPayoutAccountNumber("0123456789")).toBe("••••••6789");
    expect(maskPayoutAccountNumber("0123456789")).not.toContain("012345");
  });

  it("accepts Paystack's official settlement_bank name when it matches allowedBankNames for the selected code", () => {
    const result = validatePaystackSubaccountEvidence(
      { ...evidence(), settlement_bank: "Guaranty Trust Bank" },
      {
        ...expected,
        bankCode: "058",
        bankName: "Guaranty Trust Bank (GTBank)",
        allowedBankNames: ["Guaranty Trust Bank", "Guaranty Trust Bank (GTBank)", "GTBank"],
      },
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        bankCode: "058",
        bankName: "Guaranty Trust Bank",
      },
    });
  });

  it("still rejects a different bank name even when allowedBankNames is provided", () => {
    const result = validatePaystackSubaccountEvidence(
      { ...evidence(), settlement_bank: "First Bank of Nigeria" },
      {
        ...expected,
        bankCode: "058",
        bankName: "Guaranty Trust Bank (GTBank)",
        allowedBankNames: ["Guaranty Trust Bank", "Guaranty Trust Bank (GTBank)", "GTBank"],
      },
    );
    expect(result).toMatchObject({
      ok: false,
      ownershipMismatch: true,
    });
  });
});
