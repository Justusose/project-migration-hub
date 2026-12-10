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
import { ResilientImage } from "@/components/resilient-image";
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
      { title: "Official Invoice & Payment Receipt · selliboo" },
      {
        name: "description",
        content: "Official merchant invoice and Paystack-verified payment receipt.",
      },
      { name: "robots", content: "noindex, nofollow, noarchive" },
      { name: "referrer", content: "no-referrer" },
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
  if (words.length === 0) return "SB";
  return words.map((w) => w[0]?.toUpperCase() ?? "").join("");
}

const STATUS_META: Record<
  PaymentConfirmationStatus,
  { label: string; colorClass: string; icon: typeof CheckCircle2 }
> = {
  confirmed: { label: "Payment confirmed", colorClass: "text-[#15803D]", icon: CheckCircle2 },
  overpaid: { label: "Confirmed (Overpaid)", colorClass: "text-[#15803D]", icon: ArrowUpRight },
  "part-paid": { label: "Part-paid", colorClass: "text-[#B45309]", icon: AlertTriangle },
  awaiting: { label: "Awaiting payment", colorClass: "text-[#8A5300]", icon: Clock },
  expired: { label: "Link expired", colorClass: "text-[#B42318]", icon: XCircle },
};

function MerchantLogo({ business }: { business: PublicOrderDocument["business"] }) {
  const initialsBadge = (
    <div
      aria-hidden="true"
      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[#16132B] text-lg font-bold tracking-tight text-white"
    >
      {getBusinessInitials(business.name)}
    </div>
  );

  if (!business.logoUrl) {
    return initialsBadge;
  }

  return (
    <ResilientImage
      src={business.logoUrl}
      alt={`${business.name} logo`}
      referrerPolicy="no-referrer"
      fallback={initialsBadge}
      className="h-14 w-14 shrink-0 rounded-xl border border-[#E5E2F5] bg-white object-cover"
    />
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
    queryKey: ["publicOrderDocument", token, search.type ?? null],
    queryFn: () => fetchPublicOrderDocument(token, search.type),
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

  const allowedTypes: DocViewType[] = doc?.allowedTypes ?? ["invoice", "receipt"];
  const preferredType: DocViewType =
    viewOverride ?? search.type ?? (doc?.isPaid ? "receipt" : "invoice");
  const activeType: DocViewType = allowedTypes.includes(preferredType)
    ? preferredType
    : (allowedTypes[0] ?? "invoice");
  const canSwitch = allowedTypes.length > 1;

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
      <div className="min-h-screen bg-[#F7F6FC] px-4 py-10 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-4">
          <div className="h-10 w-48 animate-pulse rounded-lg bg-[#E5E2F5]" />
          <div className="h-[520px] animate-pulse rounded-2xl border border-[#E5E2F5] bg-white" />
        </div>
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F7F6FC] px-4 py-12 text-[#16132B]">
        <div className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-7 text-center">
          <FileText size={32} className="mx-auto text-[#524E6E]" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold tracking-tight">Invoice or receipt unavailable</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#524E6E]">
            {error instanceof Error
              ? error.message
              : "This link is no longer valid. Please ask the seller for a new one."}
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Link
              to={hasSession ? "/payments" : "/"}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC]"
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
    <div className="min-h-screen bg-[#F7F6FC] px-3 py-5 text-[#16132B] sm:px-6 sm:py-8 print:min-h-0 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl">
        {/* Action Bar (hidden when printing) */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
          <div className="flex items-center gap-2">
            {hasSession ? (
              <Link
                to="/payments"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Payments</span>
              </Link>
            ) : doc.business.slug ? (
              <Link
                to="/shop/$slug"
                params={{ slug: doc.business.slug }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back to shop</span>
              </Link>
            ) : null}

            {/* Document Mode Switcher */}
            <div
              role="group"
              aria-label="Document mode"
              hidden={!canSwitch}
              className="inline-flex rounded-lg border border-[#E5E2F5] bg-white p-0.5"
            >
              <button
                type="button"
                onClick={() => setViewOverride("invoice")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
                  !isReceiptView ? "bg-[#16132B] text-white" : "text-[#524E6E] hover:text-[#16132B]"
                }`}
              >
                <FileText size={13} aria-hidden="true" />
                <span>Invoice</span>
              </button>
              <button
                type="button"
                onClick={() => setViewOverride("receipt")}
                className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors ${
                  isReceiptView ? "bg-[#16132B] text-white" : "text-[#524E6E] hover:text-[#16132B]"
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
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
            >
              {copied ? (
                <Check size={14} className="text-[#6039F5]" aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              <span>{copied ? "Link copied" : "Copy link"}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC]"
            >
              <Printer size={14} aria-hidden="true" />
              <span>Print / PDF</span>
            </button>
          </div>
        </div>

        {/* Official Document Sheet */}
        <article className="overflow-hidden rounded-2xl border border-[#E5E2F5] bg-white print:rounded-none print:border-0">
          {/* Top Accent Rule */}
          <div className="h-1.5 w-full bg-[#16132B]" aria-hidden="true" />

          <div className="p-5 sm:p-8 lg:p-10 space-y-7">
            {/* Header: Merchant Identity + Document Metadata */}
            <header className="flex flex-col gap-6 border-b border-[#E5E2F5] pb-6 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-4">
                <MerchantLogo business={doc.business} />
                <div className="min-w-0 space-y-1">
                  <h1 className="text-xl font-bold tracking-tight text-[#16132B] sm:text-2xl">
                    {doc.business.name}
                  </h1>
                  {doc.business.tagline && (
                    <p className="text-xs sm:text-sm text-[#524E6E]">{doc.business.tagline}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-[#524E6E]">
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
                <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#6039F5]">
                  {isReceiptView ? "Official Payment Receipt" : "Commercial Invoice"}
                </p>
                <p className="font-mono text-lg font-bold tracking-tight text-[#16132B] tabular-nums">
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
            <section className="grid grid-cols-1 gap-5 rounded-xl border border-[#F2EEFE] bg-[#F7F6FC] p-4 sm:grid-cols-2 sm:p-5">
              <div className="space-y-1.5 text-xs">
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#524E6E]">
                  Billed To
                </p>
                <p className="text-sm font-bold text-[#16132B]">{doc.customer.name}</p>
                {doc.customer.phone && (
                  <p className="text-[#524E6E]">Phone: {doc.customer.phone}</p>
                )}
                {doc.customer.email && (
                  <p className="text-[#524E6E]">Email: {doc.customer.email}</p>
                )}
                <p className="text-[#524E6E]">
                  Fulfillment:{" "}
                  <span className="font-medium text-[#16132B]">{fulfillmentLabel}</span>
                </p>
                {doc.customer.deliveryAddress && (
                  <p className="text-[#524E6E]">Address: {doc.customer.deliveryAddress}</p>
                )}
              </div>

              <div className="space-y-1.5 text-xs sm:text-right">
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#524E6E]">
                  Document Details
                </p>
                <p className="text-[#524E6E]">
                  Order:{" "}
                  <span className="font-mono font-semibold text-[#16132B]">
                    {doc.orderNumber ? `#${doc.orderNumber}` : "—"}
                  </span>
                </p>
                <p className="text-[#524E6E]">
                  Issued:{" "}
                  <span className="font-medium text-[#16132B]">
                    {formatDocumentDate(doc.issuedAt)}
                  </span>
                </p>
                {doc.paidAt && (
                  <p className="text-[#524E6E]">
                    Paid:{" "}
                    <span className="font-medium text-[#16132B]">
                      {formatDocumentDate(doc.paidAt)}
                    </span>
                  </p>
                )}
                {doc.reference && (
                  <p className="text-[#524E6E]">
                    Paystack ref:{" "}
                    <span className="font-mono font-semibold text-[#16132B]">{doc.reference}</span>
                  </p>
                )}
                <p className="text-[#524E6E]">
                  Channel:{" "}
                  <span className="font-medium text-[#16132B]">
                    {doc.paystackChannel
                      ? `Paystack (${doc.paystackChannel.replace(/_/g, " ")})`
                      : doc.channel}
                  </span>
                </p>
              </div>
            </section>

            {/* Line Items Table */}
            <section>
              <div className="overflow-x-auto rounded-xl border border-[#E5E2F5]">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-[11px] font-bold uppercase tracking-[0.06em] text-[#524E6E]">
                      <th className="px-4 py-3">Item Description</th>
                      <th className="px-3 py-3 text-right">Qty</th>
                      <th className="px-3 py-3 text-right">Unit Price</th>
                      <th className="px-4 py-3 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F2EEFE] text-sm">
                    {doc.items.map((item, idx) => (
                      <tr key={`${item.name}-${idx}`}>
                        <td className="px-4 py-3.5">
                          <p className="font-semibold text-[#16132B]">{item.name}</p>
                          {item.size && (
                            <p className="mt-0.5 text-xs text-[#524E6E]">
                              Option / size: {item.size}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums text-[#524E6E]">
                          {item.qty}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono text-xs tabular-nums text-[#524E6E]">
                          {formatCurrency(item.unitPrice, doc.currency)}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono text-sm font-semibold tabular-nums text-[#16132B]">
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
              <div className="space-y-2.5 text-xs text-[#524E6E] sm:max-w-xs">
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
                      className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                    >
                      <CreditCard size={14} aria-hidden="true" />
                      <span>
                        Pay {formatCurrency(doc.balanceDue || doc.checkoutAmount, doc.currency)}{" "}
                        with Paystack
                      </span>
                    </a>
                    {doc.expiresAt && (
                      <p className="text-[11px] text-[#524E6E]">
                        Payment link valid until {formatDocumentDate(doc.expiresAt)}
                      </p>
                    )}
                  </div>
                )}

                {doc.isPaid && (
                  <p className="leading-relaxed text-[#524E6E]">
                    Payment verified via Paystack. Keep this {isReceiptView ? "receipt" : "invoice"}{" "}
                    for delivery confirmation and warranty support.
                  </p>
                )}
              </div>

              <div className="w-full sm:w-80 space-y-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-xs font-mono tabular-nums">
                <div className="flex items-center justify-between text-[#524E6E]">
                  <span>Items subtotal</span>
                  <span>{formatCurrency(doc.subtotal, doc.currency)}</span>
                </div>
                {(doc.deliveryFee > 0 || doc.customer.deliveryMethod === "delivery") && (
                  <div className="flex items-center justify-between text-[#524E6E]">
                    <span>Delivery fee</span>
                    <span>{formatCurrency(doc.deliveryFee, doc.currency)}</span>
                  </div>
                )}
                {doc.discount > 0 && (
                  <div className="flex items-center justify-between text-[#6039F5]">
                    <span>Discount</span>
                    <span>-{formatCurrency(doc.discount, doc.currency)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-[#E5E2F5] pt-2 font-semibold text-[#16132B]">
                  <span>Order total</span>
                  <span>{formatCurrency(doc.orderAmount, doc.currency)}</span>
                </div>
                {doc.customerFeeShare > 0 && (
                  <div className="flex items-center justify-between text-[#524E6E]">
                    <span>Shared Paystack processing fee</span>
                    <span>{formatCurrency(doc.customerFeeShare, doc.currency)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-[#E5E2F5] pt-2 text-sm font-bold text-[#16132B]">
                  <span>{doc.isPaid ? "Total Paid" : "Total Due"}</span>
                  <span className="text-[#6039F5]">
                    {formatCurrency(doc.isPaid ? doc.amountPaid : doc.checkoutAmount, doc.currency)}
                  </span>
                </div>
                {!doc.isPaid && doc.amountPaid > 0 && (
                  <>
                    <div className="flex items-center justify-between text-[#6039F5]">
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
                  <div className="flex items-center justify-between text-[#6039F5]">
                    <span>Excess paid</span>
                    <span>+{formatCurrency(doc.overpaidBy, doc.currency)}</span>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Institutional Footer (always visible & printed) */}
          <footer className="border-t border-[#E5E2F5] bg-[#F7F6FC] px-5 py-4 text-xs text-[#524E6E] sm:px-8 lg:px-10">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="font-semibold text-[#16132B]">
                Powered by <span className="text-[#6039F5]">{doc.platform.name}</span>
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {doc.platform.supportPhone && (
                  <a
                    href={`tel:${doc.platform.supportPhone.replace(/[^+\d]/g, "")}`}
                    className="inline-flex items-center gap-1.5 text-[#524E6E] hover:text-[#6039F5]"
                  >
                    <Phone size={12} aria-hidden="true" />
                    <span>Support: {doc.platform.supportPhone}</span>
                  </a>
                )}
                {doc.platform.supportEmail && (
                  <a
                    href={`mailto:${doc.platform.supportEmail}`}
                    className="inline-flex items-center gap-1.5 text-[#524E6E] hover:text-[#6039F5]"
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
