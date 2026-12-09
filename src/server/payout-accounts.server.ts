import { randomUUID } from "node:crypto";
import type {
  MerchantPayoutAccount,
  MerchantPayoutChange,
  MerchantPayoutState,
  MerchantSecurityNotification,
  PayoutCurrency,
  VerifiedPaystackSubaccount,
} from "../lib/payout-security";
import type { PaymentsSetupConfig, TenantSettingsWorkspace } from "../lib/storefront-types";
import { isStrictPostgresRequired, isUuid } from "./postgres-db.server";
import {
  findLocalVerifiedSubaccountOwner,
  getSupabaseAdminClient,
  getTenantSettingsWorkspace,
  updateTenantSettingsWorkspace,
} from "./storefront-store.server";

export class PayoutAccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function mapAccount(row: Record<string, unknown>): MerchantPayoutAccount {
  return {
    id: stringValue(row["id"]),
    userId: stringValue(row["user_id"]),
    provider: "paystack",
    subaccountCode: stringValue(row["subaccount_code"]),
    businessName: stringValue(row["business_name"]),
    bankName: stringValue(row["bank_name"]),
    bankCode: stringValue(row["bank_code"]),
    accountNumberMasked: stringValue(row["account_number_masked"]),
    accountName: stringValue(row["account_name"]),
    currency: stringValue(row["currency"]) as PayoutCurrency,
    status: stringValue(row["status"]) === "disabled" ? "disabled" : "verified",
    verifiedAt: stringValue(row["verified_at"]),
    lastRemoteCheckAt: stringValue(row["last_remote_check_at"]),
    createdAt: stringValue(row["created_at"]),
    updatedAt: stringValue(row["updated_at"]),
  };
}

function localAccount(userId: string, payments: PaymentsSetupConfig): MerchantPayoutAccount | null {
  const code = payments.subaccountCode.trim();
  if (
    payments.verificationStatus !== "verified" ||
    !payments.verifiedAt ||
    !/^ACCT_[A-Za-z0-9]+$/.test(code)
  ) {
    return null;
  }
  const now = payments.verifiedAt;
  return {
    id: `local:${userId}`,
    userId,
    provider: "paystack",
    subaccountCode: code,
    businessName: payments.accountName,
    bankName: payments.bankName,
    bankCode: "",
    accountNumberMasked: payments.accountNumber
      ? `••••••${payments.accountNumber.replace(/\D/g, "").slice(-4)}`
      : "",
    accountName: payments.accountName,
    currency: payments.checkoutCurrency,
    status: "verified",
    verifiedAt: payments.verifiedAt,
    lastRemoteCheckAt: payments.lastRemoteCheckAt || payments.verifiedAt,
    createdAt: now,
    updatedAt: now,
  };
}

export async function getMerchantPayoutState(userId: string): Promise<MerchantPayoutState> {
  const admin = getSupabaseAdminClient();
  if (admin && isUuid(userId)) {
    const [accountRes, historyRes, notificationRes] = await Promise.all([
      admin.from("merchant_payout_accounts").select("*").eq("user_id", userId).maybeSingle(),
      admin
        .from("merchant_payout_account_history")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(30),
      admin
        .from("merchant_security_notifications")
        .select("*")
        .eq("user_id", userId)
        .eq("kind", "payout_account_changed")
        .order("created_at", { ascending: false })
        .limit(10),
    ]);
    const failure = accountRes.error || historyRes.error || notificationRes.error;
    if (failure) {
      throw new PayoutAccountError(
        "Verified payout status is temporarily unavailable. Online checkout remains disabled.",
        503,
        "PAYOUT_VERIFICATION_UNAVAILABLE",
      );
    }
    const history: MerchantPayoutChange[] = (historyRes.data ?? []).map((row) => ({
      id: row.id,
      action: row.action as MerchantPayoutChange["action"],
      previousSubaccountCode: row.previous_subaccount_code,
      newSubaccountCode: row.new_subaccount_code,
      previousDetails: asRecord(row.previous_details),
      verifiedDetails: asRecord(row.verified_details),
      stepUpMethod: "password",
      stepUpVerifiedAt: row.step_up_verified_at,
      createdAt: row.created_at,
    }));
    const notifications: MerchantSecurityNotification[] = (notificationRes.data ?? []).map(
      (row) => ({
        id: row.id,
        kind: "payout_account_changed",
        title: row.title,
        body: row.body,
        metadata: asRecord(row.metadata),
        readAt: row.read_at,
        createdAt: row.created_at,
      }),
    );
    return {
      account: accountRes.data ? mapAccount(accountRes.data) : null,
      history,
      notifications,
    };
  }

  if (isStrictPostgresRequired()) {
    throw new PayoutAccountError(
      "Secure payout storage is unavailable. Online checkout remains disabled.",
      503,
      "PAYOUT_VERIFICATION_UNAVAILABLE",
    );
  }
  const settings = await getTenantSettingsWorkspace(userId);
  return {
    account: localAccount(userId, settings.payments),
    history: settings.payments.payoutHistory,
    notifications: settings.payments.payoutNotifications,
  };
}

export async function getVerifiedMerchantPayoutAccount(
  userId: string,
): Promise<MerchantPayoutAccount | null> {
  const state = await getMerchantPayoutState(userId);
  const account = state.account;
  if (
    !account ||
    account.status !== "verified" ||
    !account.verifiedAt ||
    !/^ACCT_[A-Za-z0-9]+$/.test(account.subaccountCode)
  ) {
    return null;
  }
  return account;
}

export async function findMerchantUserIdBySubaccountCode(
  subaccountCode: string,
): Promise<string | null> {
  const cleanCode = subaccountCode.trim();
  if (!/^ACCT_[A-Za-z0-9]+$/i.test(cleanCode)) return null;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin
      .from("merchant_payout_accounts")
      .select("user_id")
      .ilike("subaccount_code", cleanCode)
      .eq("status", "verified")
      .limit(1)
      .maybeSingle();
    if (!error && data?.user_id) {
      return String(data.user_id);
    }
  }

  if (isStrictPostgresRequired()) return null;
  return findLocalVerifiedSubaccountOwner(cleanCode);
}

export async function assertSubaccountNotOwnedByAnotherMerchant(params: {
  userId: string;
  subaccountCode: string;
}): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin || !isUuid(params.userId)) return;
  const { data, error } = await admin
    .from("merchant_payout_accounts")
    .select("user_id")
    .ilike("subaccount_code", params.subaccountCode)
    .limit(2);
  if (error) {
    throw new PayoutAccountError(
      "Could not validate subaccount ownership. No payout changes were saved.",
      503,
      "PAYOUT_OWNERSHIP_UNAVAILABLE",
    );
  }
  if ((data ?? []).some((row) => row.user_id !== params.userId)) {
    throw new PayoutAccountError(
      "This Paystack subaccount is already linked to another Selliboo merchant.",
      409,
      "PAYOUT_SUBACCOUNT_ALREADY_LINKED",
    );
  }
}

export async function verifyMerchantPasswordStepUp(params: {
  userId: string;
  email?: string | undefined;
  impersonated: boolean;
  password: string;
  supabaseUrl: string;
  supabaseKey: string;
}): Promise<string> {
  if (params.impersonated) {
    throw new PayoutAccountError(
      "Payout account changes are not allowed during admin impersonation.",
      403,
      "PAYOUT_IMPERSONATION_FORBIDDEN",
    );
  }
  if (!params.email) {
    throw new PayoutAccountError(
      "Your account email is required to confirm this payout change.",
      400,
      "PAYOUT_STEP_UP_REQUIRED",
    );
  }

  let response: Response;
  try {
    response = await fetch(`${params.supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: params.supabaseKey, "content-type": "application/json" },
      body: JSON.stringify({ email: params.email, password: params.password }),
    });
  } catch {
    throw new PayoutAccountError(
      "Could not confirm your identity. No payout changes were saved.",
      503,
      "PAYOUT_STEP_UP_UNAVAILABLE",
    );
  }
  if (!response.ok) {
    throw new PayoutAccountError(
      "Password confirmation failed. No payout changes were saved.",
      401,
      "PAYOUT_STEP_UP_FAILED",
    );
  }
  const payload = (await response.json()) as { user?: { id?: string } };
  if (payload.user?.id !== params.userId) {
    throw new PayoutAccountError(
      "The confirmed identity does not own this merchant workspace.",
      403,
      "PAYOUT_ACTOR_MISMATCH",
    );
  }
  return new Date().toISOString();
}

export async function activateVerifiedMerchantPayoutAccount(params: {
  userId: string;
  verified: VerifiedPaystackSubaccount;
  stepUpVerifiedAt: string;
  currentSettings: TenantSettingsWorkspace;
  payoutSchedule?: PaymentsSetupConfig["payoutSchedule"] | undefined;
  autoSendReceipt?: boolean | undefined;
}): Promise<TenantSettingsWorkspace> {
  const now = new Date().toISOString();
  const remoteEvidence = {
    subaccount_code: params.verified.subaccountCode,
    active: true,
    account_number_masked: params.verified.accountNumberMasked,
    business_name: params.verified.businessName,
    settlement_bank: params.verified.bankCode,
    currency: params.verified.currency,
  };
  const admin = getSupabaseAdminClient();

  if (admin && isUuid(params.userId)) {
    const { data, error } = await admin.rpc("selliboo_activate_merchant_payout_account", {
      p_user_id: params.userId,
      p_actor_user_id: params.userId,
      p_subaccount_code: params.verified.subaccountCode,
      p_business_name: params.verified.businessName,
      p_bank_name: params.verified.bankName,
      p_bank_code: params.verified.bankCode,
      p_account_number_masked: params.verified.accountNumberMasked,
      p_account_name: params.verified.accountName,
      p_currency: params.verified.currency,
      p_step_up_verified_at: params.stepUpVerifiedAt,
      p_remote_evidence: remoteEvidence,
    });
    if (error) {
      const message = error.message || "";
      if (message.includes("PAYOUT_SUBACCOUNT_ALREADY_LINKED") || error.code === "23505") {
        throw new PayoutAccountError(
          "This Paystack subaccount is already linked to another Selliboo merchant.",
          409,
          "PAYOUT_SUBACCOUNT_ALREADY_LINKED",
        );
      }
      if (message.includes("PAYOUT_STEP_UP_EXPIRED")) {
        throw new PayoutAccountError(
          "Identity confirmation expired. Confirm your password and try again.",
          401,
          "PAYOUT_STEP_UP_EXPIRED",
        );
      }
      throw new PayoutAccountError(
        "Could not save the verified payout account. Online checkout remains disabled.",
        503,
        "PAYOUT_ACTIVATION_FAILED",
      );
    }
    if (!asRecord(data)["accountId"]) {
      throw new PayoutAccountError(
        "Paystack verification could not be activated. Online checkout remains disabled.",
        503,
        "PAYOUT_ACTIVATION_FAILED",
      );
    }
  } else if (isStrictPostgresRequired()) {
    throw new PayoutAccountError(
      "Secure payout storage is unavailable. Online checkout remains disabled.",
      503,
      "PAYOUT_ACTIVATION_FAILED",
    );
  }

  try {
    return await updateTenantSettingsWorkspace(params.userId, (current) => {
      const previousCode = current.payments.subaccountCode;
      const action = !previousCode
        ? "linked"
        : previousCode.toLowerCase() === params.verified.subaccountCode.toLowerCase()
          ? "reverified"
          : "changed";
      const change: MerchantPayoutChange = {
        id: randomUUID(),
        action,
        previousSubaccountCode: previousCode || null,
        newSubaccountCode: params.verified.subaccountCode,
        previousDetails: previousCode
          ? {
              subaccountCode: previousCode,
              bankName: current.payments.bankName,
              accountNumberMasked: current.payments.accountNumber
                ? `••••••${current.payments.accountNumber.slice(-4)}`
                : "",
            }
          : {},
        verifiedDetails: {
          subaccountCode: params.verified.subaccountCode,
          businessName: params.verified.businessName,
          bankName: params.verified.bankName,
          accountNumberMasked: params.verified.accountNumberMasked,
          currency: params.verified.currency,
          verifiedAt: now,
        },
        stepUpMethod: "password",
        stepUpVerifiedAt: params.stepUpVerifiedAt,
        createdAt: now,
      };
      const notification: MerchantSecurityNotification = {
        id: randomUUID(),
        kind: "payout_account_changed",
        title: "Payout account verified",
        body: `Your Paystack payout destination ending ${params.verified.accountNumber.slice(-4)} was verified and activated. If you did not make this change, contact Selliboo support immediately.`,
        metadata: {
          subaccountCode: params.verified.subaccountCode,
          accountNumberMasked: params.verified.accountNumberMasked,
          action,
          verifiedAt: now,
        },
        readAt: null,
        createdAt: now,
      };
      return {
        ...current,
        payments: {
          ...current.payments,
          provider: "paystack",
          subaccountCode: params.verified.subaccountCode,
          bankName: params.verified.bankName,
          accountNumber: params.verified.accountNumber,
          accountName: params.verified.accountName,
          checkoutCurrency: params.verified.currency,
          payoutSchedule: params.payoutSchedule ?? current.payments.payoutSchedule,
          autoSendReceipt: params.autoSendReceipt ?? current.payments.autoSendReceipt,
          verificationStatus: "verified",
          verifiedAt: now,
          lastRemoteCheckAt: now,
          stepUpVerifiedAt: params.stepUpVerifiedAt,
          payoutHistory: [change, ...current.payments.payoutHistory].slice(0, 30),
          payoutNotifications: [notification, ...current.payments.payoutNotifications].slice(0, 10),
        },
      };
    });
  } catch (error) {
    if (admin && isUuid(params.userId)) {
      console.error("[payout/activate] verified account saved; settings mirror failed", error);
      return {
        ...params.currentSettings,
        payments: {
          ...params.currentSettings.payments,
          subaccountCode: params.verified.subaccountCode,
          bankName: params.verified.bankName,
          accountNumber: params.verified.accountNumber,
          accountName: params.verified.accountName,
          checkoutCurrency: params.verified.currency,
          verificationStatus: "verified",
          verifiedAt: now,
          lastRemoteCheckAt: now,
          stepUpVerifiedAt: params.stepUpVerifiedAt,
        },
      };
    }
    throw error;
  }
}
