import { z } from "zod";

export const PayoutCurrencySchema = z.enum(["NGN", "GHS", "KES", "ZAR", "USD"]);
export type PayoutCurrency = z.infer<typeof PayoutCurrencySchema>;

export const MerchantPayoutAccountSchema = z.object({
  id: z.string(),
  userId: z.string(),
  provider: z.literal("paystack"),
  subaccountCode: z.string(),
  businessName: z.string(),
  bankName: z.string(),
  bankCode: z.string(),
  accountNumberMasked: z.string(),
  accountName: z.string(),
  currency: PayoutCurrencySchema,
  status: z.enum(["verified", "disabled"]),
  verifiedAt: z.string(),
  lastRemoteCheckAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MerchantPayoutAccount = z.infer<typeof MerchantPayoutAccountSchema>;

export const MerchantPayoutChangeSchema = z.object({
  id: z.string(),
  action: z.enum(["linked", "changed", "reverified", "disabled"]),
  previousSubaccountCode: z.string().nullable(),
  newSubaccountCode: z.string(),
  previousDetails: z.record(z.string(), z.unknown()),
  verifiedDetails: z.record(z.string(), z.unknown()),
  stepUpMethod: z.literal("password"),
  stepUpVerifiedAt: z.string(),
  createdAt: z.string(),
});
export type MerchantPayoutChange = z.infer<typeof MerchantPayoutChangeSchema>;

import { SecurityNotificationKindSchema } from "./mfa-security";

export const MerchantSecurityNotificationSchema = z.object({
  id: z.string(),
  kind: SecurityNotificationKindSchema,
  title: z.string(),
  body: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type MerchantSecurityNotification = z.infer<typeof MerchantSecurityNotificationSchema>;

export interface MerchantPayoutState {
  account: MerchantPayoutAccount | null;
  history: MerchantPayoutChange[];
  notifications: MerchantSecurityNotification[];
}

export interface PaystackSubaccountEvidence {
  subaccount_code?: string;
  business_name?: string;
  settlement_bank?: string;
  bank_name?: string;
  account_number?: string;
  currency?: string;
  active?: boolean;
}

export interface VerifiedPaystackSubaccount {
  subaccountCode: string;
  businessName: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  accountNumberMasked: string;
  accountName: string;
  currency: PayoutCurrency;
}

export function maskPayoutAccountNumber(accountNumber: string): string {
  const digits = accountNumber.replace(/\D/g, "");
  return `••••••${digits.slice(-4)}`;
}

function normalizeBusinessName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function validatePaystackSubaccountEvidence(
  data: PaystackSubaccountEvidence | null | undefined,
  expected: {
    subaccountCode: string;
    accountNumber: string;
    businessName: string;
    bankCode?: string | undefined;
    bankName?: string | undefined;
    allowedBankNames?: readonly string[] | undefined;
  },
):
  | { ok: true; value: VerifiedPaystackSubaccount }
  | { ok: false; error: string; ownershipMismatch: boolean } {
  if (!data || data.active !== true) {
    return {
      ok: false,
      error: "Paystack did not confirm an active subaccount. Online checkout remains disabled.",
      ownershipMismatch: false,
    };
  }

  const subaccountCode = (data.subaccount_code || "").trim();
  const accountNumber = (data.account_number || "").replace(/\D/g, "");
  const businessName = (data.business_name || "").trim();
  const settlementBank = (data.settlement_bank || "").trim();
  const expectedAccountNumber = expected.accountNumber.replace(/\D/g, "");

  if (
    subaccountCode !== expected.subaccountCode ||
    accountNumber !== expectedAccountNumber ||
    normalizeBusinessName(businessName) !== normalizeBusinessName(expected.businessName)
  ) {
    return {
      ok: false,
      error:
        "Paystack's business name, account number, or subaccount code does not match your details. No payout changes were saved.",
      ownershipMismatch: true,
    };
  }

  if (!businessName || !/^\d{10}$/.test(accountNumber) || !settlementBank) {
    return {
      ok: false,
      error: "Paystack returned incomplete settlement details. No payout changes were saved.",
      ownershipMismatch: false,
    };
  }

  if (expected.bankCode) {
    const normalizedSettlementBank = normalizeBusinessName(settlementBank);
    const allowedNames = new Set(
      [expected.bankName, ...(expected.allowedBankNames ?? [])]
        .filter((name): name is string => Boolean(name && name.trim()))
        .map((name) => normalizeBusinessName(name)),
    );
    const bankMatches =
      settlementBank === expected.bankCode ||
      (normalizedSettlementBank.length > 0 && allowedNames.has(normalizedSettlementBank));
    if (!bankMatches) {
      return {
        ok: false,
        error: "Paystack returned a different settlement bank. No payout changes were saved.",
        ownershipMismatch: true,
      };
    }
  }

  const parsedCurrency = PayoutCurrencySchema.safeParse((data.currency || "NGN").toUpperCase());
  if (!parsedCurrency.success) {
    return {
      ok: false,
      error: "Paystack returned an unsupported settlement currency. No payout changes were saved.",
      ownershipMismatch: false,
    };
  }

  const resolvedBankName = (
    data.bank_name ||
    (expected.bankCode && settlementBank !== expected.bankCode ? settlementBank : "") ||
    expected.bankName ||
    settlementBank
  ).trim();

  return {
    ok: true,
    value: {
      subaccountCode,
      businessName,
      bankCode: expected.bankCode || settlementBank,
      bankName: resolvedBankName,
      accountNumber,
      accountNumberMasked: maskPayoutAccountNumber(accountNumber),
      accountName: businessName,
      currency: parsedCurrency.data,
    },
  };
}
