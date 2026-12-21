import {
  formatNaira,
  type OrderRefundFlag,
  type PaymentConfirmationStatus,
  type PaymentRecord,
  type PaymentSettlementStatus,
} from "./storefront-types";

export const DEFAULT_PLATFORM_FEE_PERCENT = 1.5;

export interface SharedFeeBreakdown {
  orderAmount: number;
  platformFee: number;
  providerFee: number;
  totalFees: number;
  customerFeeShare: number;
  sellerFeeShare: number;
  checkoutAmount: number;
  netSettlement: number;
}

/**
 * Shared sub-account split pricing:
 * - Platform fee: 1.5% of orderAmount
 * - Paystack provider fee (NGN): 1.5% + ₦100 (₦100 waived under ₦2,500, capped at ₦2,000)
 * - Combined charges are shared 50/50 between customer and business owner:
 *   - customerFeeShare is added to Paystack checkoutAmount
 *   - sellerFeeShare is deducted from gross orderAmount for netSettlement
 */
export function computeSharedFeeSplit(
  orderAmountInput: number,
  platformFeePercent = DEFAULT_PLATFORM_FEE_PERCENT,
): SharedFeeBreakdown {
  const orderAmount = Math.max(0, Math.round(orderAmountInput || 0));
  if (orderAmount === 0) {
    return {
      orderAmount: 0,
      platformFee: 0,
      providerFee: 0,
      totalFees: 0,
      customerFeeShare: 0,
      sellerFeeShare: 0,
      checkoutAmount: 0,
      netSettlement: 0,
    };
  }

  const platformFee = Math.round(orderAmount * (platformFeePercent / 100));
  const rawProvider = Math.round(orderAmount * 0.015) + (orderAmount >= 2500 ? 100 : 0);
  const providerFee = Math.min(2000, rawProvider);
  const totalFees = platformFee + providerFee;
  const customerFeeShare = Math.round(totalFees * 0.5);
  const sellerFeeShare = totalFees - customerFeeShare;
  const checkoutAmount = orderAmount + customerFeeShare;
  const netSettlement = Math.max(0, orderAmount - sellerFeeShare);

  return {
    orderAmount,
    platformFee,
    providerFee,
    totalFees,
    customerFeeShare,
    sellerFeeShare,
    checkoutAmount,
    netSettlement,
  };
}

export function matchPaymentStatus(params: {
  amountPaid: number;
  expectedCheckoutAmount: number;
  orderAmount: number;
  paystackStatus?: string | undefined;
  expiresAt?: string | undefined;
  hasPaymentLink?: boolean | undefined;
  supabaseOrderStatus?: string | undefined;
  nowMs?: number | undefined;
}): {
  status: PaymentConfirmationStatus;
  balanceDue: number;
  overpaidBy: number;
} {
  const now = params.nowMs ?? Date.now();
  const paid = Math.max(0, Math.round(params.amountPaid || 0));
  const expected = Math.max(
    0,
    Math.round(params.expectedCheckoutAmount || params.orderAmount || 0),
  );
  const tolerance = 5;

  if (paid > 0) {
    // Compare against expected checkoutAmount OR orderAmount (in case customer paid before fee share existed)
    const isExactOrderMatch =
      params.orderAmount > 0 && Math.abs(paid - params.orderAmount) <= tolerance;
    const isExactCheckoutMatch = expected > 0 && Math.abs(paid - expected) <= tolerance;

    if (isExactCheckoutMatch || isExactOrderMatch) {
      return { status: "confirmed", balanceDue: 0, overpaidBy: 0 };
    }

    if (paid < expected - tolerance) {
      return {
        status: "part-paid",
        balanceDue: Math.max(0, expected - paid),
        overpaidBy: 0,
      };
    }

    return {
      status: "overpaid",
      balanceDue: 0,
      overpaidBy: Math.max(0, paid - expected),
    };
  }

  // Fallback if legacy Supabase order already marked paid/delivery/delivered manually
  const supa = (params.supabaseOrderStatus || "").toLowerCase();
  if (supa === "paid" || supa === "delivery" || supa === "delivered") {
    return { status: "confirmed", balanceDue: 0, overpaidBy: 0 };
  }

  const ps = (params.paystackStatus || "").toLowerCase();
  const canExpireByTime = params.hasPaymentLink !== false;
  const expiredByTime =
    canExpireByTime && params.expiresAt ? now > new Date(params.expiresAt).getTime() : false;
  if (ps === "abandoned" || ps === "failed" || expiredByTime) {
    return {
      status: "expired",
      balanceDue: expected,
      overpaidBy: 0,
    };
  }

  return {
    status: "awaiting",
    balanceDue: expected,
    overpaidBy: 0,
  };
}

export type CanonicalSettlementStatus =
  "pending" | "payment_confirmed" | "scheduled" | "processing" | "completed" | "failed";

export function mapPaystackSettlementStatus(
  rawStatus?: string | null,
): Exclude<CanonicalSettlementStatus, "pending" | "payment_confirmed"> {
  const s = (rawStatus || "").trim().toLowerCase();
  if (s === "success" || s === "completed" || s === "settled") return "completed";
  if (s === "processing") return "processing";
  if (s === "failed") return "failed";
  return "scheduled";
}

export function isConfirmedSettlementStatus(status?: string | null): boolean {
  const s = (status || "").trim().toLowerCase();
  return s === "completed" || s === "settled" || s === "success";
}

/**
 * Settlement lifecycle strictly follows Paystack settlement evidence:
 * - "pending": buyer payment has not completed yet.
 * - "payment_confirmed": buyer payment succeeded; awaiting Paystack settlement batch.
 * - "scheduled": assigned to a Paystack settlement batch (Paystack status "pending").
 * - "processing": Paystack is actively transferring the batch to the merchant's bank.
 * - "completed": Paystack confirmed settlement "success".
 * - "failed": Paystack reported settlement "failed".
 *
 * Elapsed time since payment NEVER advances a settlement to completed.
 */
export function computeSettlementStatus(params: {
  paymentStatus: PaymentConfirmationStatus;
  explicitStatus?: PaymentSettlementStatus | undefined;
  settlementBatchId?: string | undefined;
  settledAt?: string | undefined;
  providerSettlementStatus?: string | undefined;
}): CanonicalSettlementStatus {
  if (params.paymentStatus !== "confirmed" && params.paymentStatus !== "overpaid") {
    return "pending";
  }

  if (params.providerSettlementStatus) {
    return mapPaystackSettlementStatus(params.providerSettlementStatus);
  }

  const hasBatchId = Boolean(params.settlementBatchId?.trim());
  const hasSettledAt = Boolean(params.settledAt?.trim());

  switch (params.explicitStatus) {
    case "failed":
      return "failed";
    case "completed":
    case "settled":
      // Never honor a legacy or time-estimated "settled"/"completed" without batch/provider proof.
      return hasBatchId || hasSettledAt ? "completed" : "payment_confirmed";
    case "processing":
      return hasBatchId ? "processing" : "payment_confirmed";
    case "scheduled":
      return hasBatchId ? "scheduled" : "payment_confirmed";
    case "payment_confirmed":
    case "pending":
    default:
      return "payment_confirmed";
  }
}

export function isPaymentCompletedStatus(
  status: PaymentConfirmationStatus,
  supabaseOrderStatus?: string | undefined,
): boolean {
  if (status === "confirmed" || status === "overpaid") return true;
  const supa = (supabaseOrderStatus || "").trim().toLowerCase();
  return supa === "paid" || supa === "delivery" || supa === "delivered";
}

export function buildPaymentNudgeMessage(params: {
  businessName: string;
  customerName: string;
  orderNumber?: number | undefined;
  itemsSummary: string;
  status: PaymentConfirmationStatus;
  checkoutAmount: number;
  amountPaid: number;
  paymentUrl?: string | undefined;
  invoiceUrl?: string | undefined;
}): string {
  const firstName = params.customerName.trim().split(" ")[0] || params.customerName;
  const tag = params.orderNumber ? `#${params.orderNumber}` : "your order";
  const shop = params.businessName.trim() || "us";
  const parts: string[] = [];
  if (params.paymentUrl) parts.push(`Pay securely here: ${params.paymentUrl}`);
  if (params.invoiceUrl) parts.push(`View invoice: ${params.invoiceUrl}`);
  const linkLine = parts.length > 0 ? `\n\n${parts.join("\n")}` : "";

  if (params.status === "part-paid") {
    const balance = Math.max(0, params.checkoutAmount - params.amountPaid);
    return `Hi ${firstName}, we confirmed your partial payment of ${formatNaira(params.amountPaid)} for ${tag} (${params.itemsSummary}) with ${shop}. Remaining balance is ${formatNaira(balance)}.${linkLine}`;
  }

  if (params.status === "expired") {
    return `Hi ${firstName}, your previous payment link for ${tag} (${params.itemsSummary}, ${formatNaira(params.checkoutAmount)}) expired. We can send a fresh Paystack link right now so we can dispatch your order!${linkLine}`;
  }

  return `Hi ${firstName}, quick reminder from ${shop}: order ${tag} (${params.itemsSummary}) for ${formatNaira(params.checkoutAmount)} is still awaiting payment confirmation.${linkLine}`;
}

export function buildAutomaticReceiptMessage(params: {
  businessName: string;
  customerName: string;
  orderNumber?: number | undefined;
  itemsSummary: string;
  orderAmount: number;
  customerFeeShare: number;
  amountPaid: number;
  reference?: string | undefined;
  paystackChannel?: string | undefined;
  paidAt?: string | undefined;
  receiptUrl?: string | undefined;
}): string {
  const tag = params.orderNumber ? `#${params.orderNumber}` : "Order";
  const shop = params.businessName.trim() || "selliboo Store";
  const paidDate = params.paidAt
    ? new Date(params.paidAt).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Confirmed";

  return [
    `PAYMENT RECEIPT — ${shop}`,
    `Order: ${tag}`,
    `Customer: ${params.customerName}`,
    `Items: ${params.itemsSummary || "Order items"}`,
    `Order amount: ${formatNaira(params.orderAmount)}`,
    params.customerFeeShare > 0
      ? `Shared processing fee: ${formatNaira(params.customerFeeShare)}`
      : "",
    `Total paid: ${formatNaira(params.amountPaid)}`,
    params.paystackChannel ? `Method: Paystack (${params.paystackChannel})` : "Method: Paystack",
    params.reference ? `Ref: ${params.reference}` : "",
    `Date: ${paidDate}`,
    params.receiptUrl ? `Official receipt: ${params.receiptUrl}` : "",
    `Thank you for shopping with ${shop}!`,
  ]
    .filter(Boolean)
    .join("\n");
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildReconciliationCsv(rows: PaymentRecord[]): string {
  const headers = [
    "Order #",
    "Customer",
    "Phone",
    "Channel",
    "Payment Reference",
    "Status",
    "Order Amount (NGN)",
    "Platform Fee (NGN)",
    "Provider Fee (NGN)",
    "Customer Fee Share (NGN)",
    "Seller Fee Share (NGN)",
    "Total Checkout (NGN)",
    "Amount Paid (NGN)",
    "Net Seller Settlement (NGN)",
    "Subaccount Code",
    "Settlement Status",
    "Settlement Batch ID",
    "Settled At",
    "Refund Status",
    "Refund Amount (NGN)",
    "Receipt Sent",
    "Paid At",
    "Created At",
  ];

  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((r) =>
      [
        r.orderNumber ? `#${r.orderNumber}` : r.key,
        r.customerName,
        r.customerPhone,
        r.channel,
        r.reference,
        r.status,
        r.orderAmount,
        r.platformFee,
        r.providerFee,
        r.customerFeeShare,
        r.sellerFeeShare,
        r.checkoutAmount,
        r.amountPaid,
        r.netSettlement,
        r.subaccountCode,
        r.settlementStatus,
        r.settlementBatchId || "",
        r.settledAt || "",
        r.refundStatus,
        r.refundAmount,
        r.receiptSent ? "Yes" : "No",
        r.paidAt || "",
        r.createdAt,
      ]
        .map(escapeCsvCell)
        .join(","),
    ),
  ];

  return lines.join("\n");
}

export interface PaystackBankOption {
  name: string;
  code: string;
}

export const NIGERIAN_BANK_DIRECTORY: PaystackBankOption[] = [
  { name: "Access Bank", code: "044" },
  { name: "First Bank of Nigeria", code: "011" },
  { name: "Guaranty Trust Bank (GTBank)", code: "058" },
  { name: "Kuda Microfinance Bank", code: "50211" },
  { name: "Moniepoint Microfinance Bank", code: "50515" },
  { name: "OPay Digital Services", code: "999992" },
  { name: "PalmPay", code: "999991" },
  { name: "Providus Bank", code: "101" },
  { name: "Stanbic IBTC Bank", code: "221" },
  { name: "Sterling Bank", code: "232" },
  { name: "United Bank for Africa (UBA)", code: "033" },
  { name: "Wema Bank", code: "035" },
  { name: "Zenith Bank", code: "057" },
];

export const PAYSTACK_BANK_ALIASES_BY_CODE: Record<string, readonly string[]> = {
  "011": ["First Bank of Nigeria", "First Bank"],
  "033": ["United Bank for Africa", "United Bank for Africa (UBA)", "United Bank For Africa", "UBA"],
  "035": ["Wema Bank", "Wema Bank PLC"],
  "044": ["Access Bank", "Access Bank PLC"],
  "057": ["Zenith Bank", "Zenith Bank PLC"],
  "058": ["Guaranty Trust Bank", "Guaranty Trust Bank (GTBank)", "GTBank", "GTCO"],
  "101": ["Providus Bank"],
  "221": ["Stanbic IBTC Bank", "Stanbic IBTC"],
  "232": ["Sterling Bank", "Sterling Bank PLC"],
  "50211": ["Kuda Bank", "Kuda Microfinance Bank", "Kuda MFB"],
  "50515": ["Moniepoint MFB", "Moniepoint Microfinance Bank"],
  "999991": ["PalmPay", "PalmPay Limited"],
  "999992": ["OPay Digital Services Limited (OPay)", "OPay Digital Services", "OPay", "Paycom"],
};

export function getKnownBankNamesForCode(bankCode: string): string[] {
  const code = bankCode.trim();
  const directoryName = NIGERIAN_BANK_DIRECTORY.find((bank) => bank.code === code)?.name;
  const aliases = PAYSTACK_BANK_ALIASES_BY_CODE[code] ?? [];
  return Array.from(new Set([...(directoryName ? [directoryName] : []), ...aliases]));
}

export interface HydratedPaymentRow extends PaymentRecord {
  balanceDue: number;
  overpaidBy: number;
  supabaseOrderStatus: string;
  waDigits: string;
  whatsappNudgeUrl: string | null;
  whatsappReceiptUrl: string | null;
  documentToken: string;
  invoicePath: string;
  receiptPath: string;
}

export interface PublicDocumentLineItem {
  name: string;
  size?: string | undefined;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface PublicOrderDocument {
  token: string;
  /** Types this link may show; owners see both. */
  allowedTypes?: Array<"invoice" | "receipt"> | undefined;
  ownerView?: boolean | undefined;
  orderNumber?: number | undefined;
  reference: string;
  status: PaymentConfirmationStatus;
  isPaid: boolean;
  channel: string;
  issuedAt: string;
  paidAt?: string | undefined;
  expiresAt?: string | undefined;
  business: {
    name: string;
    tagline: string;
    city: string;
    phone: string;
    email: string;
    logoUrl: string | null;
    slug?: string | undefined;
  };
  customer: {
    name: string;
    phone: string;
    email: string;
    deliveryMethod: "delivery" | "pickup";
    deliveryArea: string;
    deliveryAddress: string;
  };
  items: PublicDocumentLineItem[];
  itemsSummary: string;
  subtotal: number;
  deliveryFee: number;
  discount: number;
  orderAmount: number;
  customerFeeShare: number;
  checkoutAmount: number;
  amountPaid: number;
  balanceDue: number;
  overpaidBy: number;
  currency: string;
  paymentUrl: string;
  paystackChannel: string;
  refundStatus: OrderRefundFlag;
  refundAmount: number;
  refundReference: string;
  platform: {
    name: string;
    supportPhone: string;
    supportEmail: string;
  };
}

export interface PaystackSettlementItem {
  id: string;
  status: string;
  normalizedStatus?: CanonicalSettlementStatus | undefined;
  totalAmount: number;
  settledAmount: number;
  deductions: number;
  settlementDate: string;
  subaccountCode: string;
  bankAccount: string;
  failureReason?: string | undefined;
}

export interface PaymentsWorkspaceSummary {
  confirmedNetTotal: number;
  confirmedGrossTotal: number;
  awaitingTotal: number;
  awaitingCount: number;
  partPaidRemainingTotal: number;
  partPaidCount: number;
  overpaidTotal: number;
  overpaidCount: number;
  expiredCount: number;
  refundsTotal: number;
  refundsCount: number;
  settlementConfirmedPendingTotal: number;
  settlementScheduledTotal: number;
  settlementProcessingTotal: number;
  settlementSettledTotal: number;
  settlementFailedTotal: number;
  settlementFailedCount: number;
  receiptsPendingCount: number;
}
