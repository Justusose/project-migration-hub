import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  FileText,
  Mail,
  Phone,
  Printer,
  ReceiptText,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { fetchPublicOrderDocument } from "@/lib/storefront-sync";
import type { PublicOrderDocument } from "@/lib/payments-ledger";
import type { PaymentConfirmationStatus } from "@/lib/storefront-types";
import { supabase } from "@/integrations/supabase/client";

type DocViewType = "invoice" | "receipt";

export const Route = createFileRoute("/doc/$token")({
  validateSearch: (search: Record<string, unknown>): { type?: DocViewType } => {
    const raw = search["type"];
    if (raw === "receipt" || raw === "invoice") {
      return { type: raw };
    }
    return {};
  },
  head: () => ({
    meta: [
      { title: "Official Invoice & Payment Receipt · Oja" },
      {
        name: "description",
        content: "Official merchant invoice and Paystack-verified payment receipt.",
      },
    ],
  }),
  component: PublicOrderDocumentPage,
});

function formatCurrency(amount: number, currency = "NGN"): string {
  const value = Math.round(amount || 0);
  if (currency === "NGN") {
    return "₦" + value.toLocaleString("en-US");
  }
  return `${currency} ${value.toLocaleString("en-US")}`;
}

function formatDocumentDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getBusinessInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  if (words.length === 0) return "OJ";
  return words.map((w) => w[0]?.toUpperCase() ?? "").join("");
}

const STATUS_META: Record<
  PaymentConfirmationStatus,
  { label: string; colorClass: string; icon: typeof CheckCircle2 }
> = {
  confirmed: { label: "Payment confirmed", colorClass: "text-[#0B7A5A]", icon: CheckCircle2 },
  overpaid: { label: "Confirmed (Overpaid)", colorClass: "text-[#0B7A5A]", icon: ArrowUpRight },
  "part-paid": { label: "Part-paid", colorClass: "text-[#B45309]", icon: AlertTriangle },
  awaiting: { label: "Awaiting payment", colorClass: "text-[#8A5300]", icon: Clock },
  expired: { label: "Link expired", colorClass: "text-[#B42318]", icon: XCircle },
};

function MerchantLogo({ business }: { business: PublicOrderDocument["business"] }) {
  const [imgError, setImgError] = useState(false);

  if (business.logoUrl && !imgError) {
    return (
      <img
        src={business.logoUrl}
        alt={`${business.name} logo`}
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="h-14 w-14 shrink-0 rounded-xl border border-[#DCE6E0] bg-white object-cover"
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#08392C] text-lg font-bold tracking-tight text-white"
    >
      {getBusinessInitials(business.name)}
    </div>
  );
}

function PublicOrderDocumentPage() {
  const { token } = Route.useParams();
  const search = Route.useSearch();
  const [viewOverride, setViewOverride] = useState<DocViewType | null>(null);
  const [copied, setCopied] = useState(false);

  const {
    data: doc,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["publicOrderDocument", token],
    queryFn: () => fetchPublicOrderDocument(token),
    retry: false,
  });

  const { data: hasSession = false } = useQuery({
    queryKey: ["publicDocSessionCheck"],
    queryFn: async () => {
      const { data } = await supabase.auth.getSession();
      return Boolean(data.session);
    },
    staleTime: 60_000,
  });

  const activeType: DocViewType =
    viewOverride ?? search.type ?? (doc?.isPaid ? "receipt" : "invoice");

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F4F7F5] px-4 py-10 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
          <div className="h-10 w-48 animate-pulse rounded-lg bg-[#E5ECE8]" />
          <div className="h-[520px] animate-pulse rounded-2xl border border-[#DCE6E0] bg-white" />
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F4F7F5] px-4 py-12 text-[#0E1B16]">
        <div className="w-full max-w-md rounded-2xl border border-[#DCE6E0] bg-white p-7 text-center">
          <FileText size={32} className="mx-auto text-[#4B5B54]" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold tracking-tight">Invoice or receipt unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#4B5B54]">
            {error instanceof Error
              ? error.message
              : "This document link may have changed or could not be verified."}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link
              to={hasSession ? "/payments" : "/"}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A]"
            >
              <ArrowLeft size={15} />
              <span>{hasSession ? "Back to Payments" : "Return home"}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isReceiptView = activeType === "receipt";
  const docPrefix = isReceiptView ? "RCT" : "INV";
  const docCode = doc.orderNumber ? `#${docPrefix}-${doc.orderNumber}` : `${docPrefix}-DOC`;
  const statusInfo = STATUS_META[doc.status];
  const StatusIcon = statusInfo.icon;
  const fulfillmentLabel =
    doc.customer.deliveryMethod === "pickup"
      ? "Store pickup"
      : doc.customer.deliveryArea
        ? `Delivery · ${doc.customer.deliveryArea}`
        : "Delivery";

  return (
    <div className="min-h-screen bg-[#F4F7F5] px-3 py-5 text-[#0E1B16] sm:px-6 sm:py-8 print:min-h-0 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl">
        {/* Action Bar (hidden when printing) */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
          <div className="flex items-center gap-2">
            {hasSession ? (
              <Link
                to="/payments"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Payments</span>
              </Link>
            ) : doc.business.slug ? (
              <Link
                to="/shop/$slug"
                params={{ slug: doc.business.slug }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back to shop</span>
              </Link>
            ) : null}

            {/* Document Mode Switcher */}
            <div
              role="group"
              aria-label="Document mode"
              className="inline-flex rounded-lg border border-[#DCE6E0] bg-white p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewOverride("invoice")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
                  !isReceiptView ? "bg-[#08392C] text-white" : "text-[#4B5B54] hover:text-[#0E1B16]"
                }`}
              >
                <FileText size={13} aria-hidden="true" />
                <span>Invoice</span>
              </button>
              <button
                type="button"
                onClick={() => setViewOverride("receipt")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
                  isReceiptView ? "bg-[#08392C] text-white" : "text-[#4B5B54] hover:text-[#0E1B16]"
                }`}
              >
                <ReceiptText size={13} aria-hidden="true" />
                <span>Receipt</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
            >
              {copied ? (
                <Check size={14} className="text-[#0B7A5A]" aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              <span>{copied ? "Link copied" : "Copy link"}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0B7A5A] px-3.5 text-xs font-semibold text-white hover:bg-[#08614A]"
            >
              <Printer size={14} aria-hidden="true" />
              <span>Print / PDF</span>
            </button>
          </div>
        </div>

        {/* Official Document Sheet */}
        <article className="overflow-hidden rounded-2xl border border-[#DCE6E0] bg-white print:rounded-none print:border-0">
          {/* Top Accent Rule */}
          <div className="h-1.5 w-full bg-[#08392C]" aria-hidden="true" />

          <div className="p-5 sm:p-8 lg:p-10 space-y-7">
            {/* Header: Merchant Identity + Document Metadata */}
            <header className="flex flex-col gap-6 border-b border-[#E5ECE8] pb-6 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-4">
                <MerchantLogo business={doc.business} />
                <div className="min-w-0 space-y-1">
                  <h1 className="font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16] sm:text-2xl">
                    {doc.business.name}
                  </h1>
                  {doc.business.tagline && (
                    <p className="text-xs sm:text-sm text-[#4B5B54]">{doc.business.tagline}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-[#4B5B54]">
                    {doc.business.city && <span>{doc.business.city}</span>}
                    {doc.business.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone size={12} aria-hidden="true" />
                        <span>{doc.business.phone}</span>
                      </span>
                    )}
                    {doc.business.email && (
                      <span className="inline-flex items-center gap-1">
                        <Mail size={12} aria-hidden="true" />
                        <span>{doc.business.email}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="sm:text-right space-y-1.5 shrink-0">
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#0B7A5A]">
                  {isReceiptView ? "Official Payment Receipt" : "Commercial Invoice"}
                </p>
                <p className="font-mono text-lg font-bold tracking-tight text-[#0E1B16] tabular-nums">
                  {docCode}
                </p>
                <div
                  className={`inline-flex items-center gap-1.5 text-xs font-semibold sm:justify-end ${statusInfo.colorClass}`}
                >
                  <StatusIcon size={14} aria-hidden="true" />
                  <span>{statusInfo.label}</span>
                </div>
              </div>
            </header>

            {/* Parties & Transaction Reference Metadata */}
            <section className="grid grid-cols-1 gap-5 rounded-xl border border-[#EEF3F0] bg-[#FAFDFB] p-4 sm:grid-cols-2 sm:p-5">
              <div className="space-y-1.5 text-xs">
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#5A6C63]">
                  Billed To
                </p>
                <p className="text-sm font-bold text-[#0E1B16]">{doc.customer.name}</p>
                {doc.customer.phone && (
                  <p className="text-[#4B5B54]">Phone: {doc.customer.phone}</p>
                )}
                {doc.customer.email && (
                  <p className="text-[#4B5B54]">Email: {doc.customer.email}</p>
                )}
                <p className="text-[#4B5B54]">
                  Fulfillment:{" "}
                  <span className="font-medium text-[#0E1B16]">{fulfillmentLabel}</span>
                </p>
                {doc.customer.deliveryAddress && (
                  <p className="text-[#4B5B54]">Address: {doc.customer.deliveryAddress}</p>
                )}
              </div>

              <div className="space-y-1.5 text-xs sm:text-right">
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#5A6C63]">
                  Document Details
                </p>
                <p className="text-[#4B5B54]">
                  Order:{" "}
                  <span className="font-mono font-semibold text-[#0E1B16]">
                    {doc.orderNumber ? `#${doc.orderNumber}` : "—"}
                  </span>
                </p>
                <p className="text-[#4B5B54]">
                  Issued:{" "}
                  <span className="font-medium text-[#0E1B16]">
                    {formatDocumentDate(doc.issuedAt)}
                  </span>
                </p>
                {doc.paidAt && (
                  <p className="text-[#4B5B54]">
                    Paid:{" "}
                    <span className="font-medium text-[#0E1B16]">
                      {formatDocumentDate(doc.paidAt)}
                    </span>
                  </p>
                )}
                {doc.reference && (
                  <p className="text-[#4B5B54]">
                    Paystack ref:{" "}
                    <span className="font-mono font-semibold text-[#0E1B16]">{doc.reference}</span>
                  </p>
                )}
                <p className="text-[#4B5B54]">
                  Channel:{" "}
                  <span className="font-medium text-[#0E1B16]">
                    {doc.paystackChannel
                      ? `Paystack (${doc.paystackChannel.replace(/_/g, " ")})`
                      : doc.channel}
                  </span>
                </p>
              </div>
            </section>

            {/* Line Items Table */}
            <section>
              <div className="overflow-x-auto rounded-xl border border-[#E5ECE8]">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E5ECE8] bg-[#FAFCFB] text-[11px] font-bold uppercase tracking-[0.06em] text-[#5A6C63]">
                      <th className="px-4 py-3">Item Description</th>
                      <th className="px-3 py-3 text-right">Qty</th>
                      <th className="px-3 py-3 text-right">Unit Price</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF3F0] text-sm">
                    {doc.items.map((item, idx) => (
                      <tr key={`${item.name}-${idx}`}>
                        <td className="px-4 py-3.5">
                          <p className="font-semibold text-[#0E1B16]">{item.name}</p>
                          {item.size && (
                            <p className="mt-0.5 text-xs text-[#5A6C63]">
                              Option / size: {item.size}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums text-[#4B5B54]">
                          {item.qty}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums text-[#4B5B54]">
                          {formatCurrency(item.unitPrice, doc.currency)}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-sm font-semibold tabular-nums text-[#0E1B16]">
                          {formatCurrency(item.lineTotal, doc.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Totals & Payment Summary */}
            <section className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-2.5 text-xs text-[#4B5B54] sm:max-w-xs">
                {doc.refundStatus !== "none" && (
                  <div className="rounded-lg border border-[#F4C7C3] bg-[#FEF2F2] p-3 text-[#991B1B]">
                    <p className="inline-flex items-center gap-1.5 font-semibold">
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>
                        Refund {doc.refundStatus === "refunded" ? "completed" : doc.refundStatus}
                        {doc.refundAmount > 0
                          ? ` · ${formatCurrency(doc.refundAmount, doc.currency)}`
                          : ""}
                      </span>
                    </p>
                    {doc.refundReference && (
                      <p className="mt-1 font-mono text-[11px]">Ref: {doc.refundReference}</p>
                    )}
                  </div>
                )}

                {!doc.isPaid && doc.paymentUrl && (
                  <div className="space-y-2 print:hidden">
                    <a
                      href={doc.paymentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#0B7A5A] px-4 text-xs font-semibold text-white hover:bg-[#08614A]"
                    >
                      <CreditCard size={14} aria-hidden="true" />
                      <span>
                        Pay {formatCurrency(doc.balanceDue || doc.checkoutAmount, doc.currency)}{" "}
                        with Paystack
                      </span>
                    </a>
                    {doc.expiresAt && (
                      <p className="text-[11px] text-[#5A6C63]">
                        Payment link valid until {formatDocumentDate(doc.expiresAt)}
                      </p>
                    )}
                  </div>
                )}

                {doc.isPaid && (
                  <p className="leading-relaxed text-[#4B5B54]">
                    Payment verified via Paystack. Keep this {isReceiptView ? "receipt" : "invoice"}{" "}
                    for delivery confirmation and warranty support.
                  </p>
                )}
              </div>

              <div className="w-full sm:w-80 space-y-2 rounded-xl border border-[#E5ECE8] bg-[#FAFDFB] p-4 text-xs font-mono tabular-nums">
                <div className="flex items-center justify-between text-[#4B5B54]">
                  <span>Items subtotal</span>
                  <span>{formatCurrency(doc.subtotal, doc.currency)}</span>
                </div>
                {(doc.deliveryFee > 0 || doc.customer.deliveryMethod === "delivery") && (
                  <div className="flex items-center justify-between text-[#4B5B54]">
                    <span>Delivery fee</span>
                    <span>{formatCurrency(doc.deliveryFee, doc.currency)}</span>
                  </div>
                )}
                {doc.discount > 0 && (
                  <div className="flex items-center justify-between text-[#0B7A5A]">
                    <span>Discount</span>
                    <span>-{formatCurrency(doc.discount, doc.currency)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-[#E5ECE8] pt-2 font-semibold text-[#0E1B16]">
                  <span>Order total</span>
                  <span>{formatCurrency(doc.orderAmount, doc.currency)}</span>
                </div>
                {doc.customerFeeShare > 0 && (
                  <div className="flex items-center justify-between text-[#4B5B54]">
                    <span>Shared Paystack processing fee</span>
                    <span>{formatCurrency(doc.customerFeeShare, doc.currency)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-[#DCE6E0] pt-2 text-sm font-bold text-[#0E1B16]">
                  <span>{doc.isPaid ? "Total Paid" : "Total Due"}</span>
                  <span className="text-[#0B7A5A]">
                    {formatCurrency(doc.isPaid ? doc.amountPaid : doc.checkoutAmount, doc.currency)}
                  </span>
                </div>
                {!doc.isPaid && doc.amountPaid > 0 && (
                  <>
                    <div className="flex items-center justify-between text-[#0B7A5A]">
                      <span>Paid so far</span>
                      <span>{formatCurrency(doc.amountPaid, doc.currency)}</span>
                    </div>
                    <div className="flex items-center justify-between font-bold text-[#B45309]">
                      <span>Remaining balance</span>
                      <span>{formatCurrency(doc.balanceDue, doc.currency)}</span>
                    </div>
                  </>
                )}
                {doc.overpaidBy > 0 && (
                  <div className="flex items-center justify-between text-[#0B7A5A]">
                    <span>Excess paid</span>
                    <span>+{formatCurrency(doc.overpaidBy, doc.currency)}</span>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Institutional Footer (always visible & printed) */}
          <footer className="border-t border-[#E5ECE8] bg-[#FAFCFB] px-5 py-4 text-xs text-[#4B5B54] sm:px-8 lg:px-10">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="font-semibold text-[#0E1B16]">
                Powered by <span className="text-[#0B7A5A]">{doc.platform.name}</span>
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {doc.platform.supportPhone && (
                  <a
                    href={`tel:${doc.platform.supportPhone.replace(/[^+\d]/g, "")}`}
                    className="inline-flex items-center gap-1.5 text-[#4B5B54] hover:text-[#0B7A5A]"
                  >
                    <Phone size={12} aria-hidden="true" />
                    <span>Support: {doc.platform.supportPhone}</span>
                  </a>
                )}
                {doc.platform.supportEmail && (
                  <a
                    href={`mailto:${doc.platform.supportEmail}`}
                    className="inline-flex items-center gap-1.5 text-[#4B5B54] hover:text-[#0B7A5A]"
                  >
                    <Mail size={12} aria-hidden="true" />
                    <span>{doc.platform.supportEmail}</span>
                  </a>
                )}
              </div>
            </div>
          </footer>
        </article>
      </div>
    </div>
  );
}
