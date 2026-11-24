import { useState } from "react";
import { ChevronDown, ExternalLink, MessageCircle, Send } from "lucide-react";
import { isSafeHttpOrLocalUrl, type StoreSection } from "@/lib/storefront-types";

interface StorefrontSectionsProps {
  sections: StoreSection[];
  slug?: string | undefined;
  businessName?: string | undefined;
  previewMode?: boolean | undefined;
}

function safeTargetHref(target?: string, fallback = "#catalog"): string {
  if (!target) return fallback;
  const trimmed = target.trim();
  if (isSafeHttpOrLocalUrl(trimmed)) return trimmed;
  return fallback;
}

function PromoBannerCard({
  section,
  previewMode,
}: {
  section: Extract<StoreSection, { type: "promo_banner" }>;
  previewMode?: boolean | undefined;
}) {
  const { eyebrow, headline, body, ctaLabel, ctaTarget } = section.data;
  const href = safeTargetHref(ctaTarget, "#catalog");
  const isExternal = href.startsWith("http://") || href.startsWith("https://");

  return (
    <section
      id={`section-${section.id}`}
      className="rounded-2xl border border-[#DCE6E0] bg-[#08392C] p-6 text-white sm:p-8"
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="max-w-2xl space-y-2">
          {eyebrow && (
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#F4B63F]">
              {eyebrow}
            </p>
          )}
          <h2 className="font-['Space_Grotesk',sans-serif] text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {headline}
          </h2>
          {body && <p className="text-sm leading-relaxed text-[#D3E4DC] sm:text-base">{body}</p>}
        </div>
        {previewMode ? (
          <span className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-[10px] bg-[#F4B63F] px-5 text-sm font-semibold text-[#0E1B16]">
            {ctaLabel}
          </span>
        ) : (
          <a
            href={href}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noopener noreferrer" : undefined}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-[10px] bg-[#F4B63F] px-5 text-sm font-semibold text-[#0E1B16] transition-transform duration-150 hover:-translate-y-0.5 hover:bg-[#f7c259]"
          >
            <span>{ctaLabel}</span>
            {isExternal && <ExternalLink className="h-4 w-4" aria-hidden="true" />}
          </a>
        )}
      </div>
    </section>
  );
}

function InfoTableCard({ section }: { section: Extract<StoreSection, { type: "info_table" }> }) {
  const { subtitle, col1Label, col2Label, rows } = section.data;

  return (
    <section
      id={`section-${section.id}`}
      className="rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-8"
    >
      <div className="mb-5">
        <h2 className="font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16] sm:text-2xl">
          {section.title}
        </h2>
        {subtitle && <p className="mt-1.5 text-sm text-[#4B5B54]">{subtitle}</p>}
      </div>
      <div className="overflow-x-auto rounded-xl border border-[#DCE6E0]">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#E5ECE8] bg-[#F6FAF8]">
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[#4B5B54]">
                {col1Label}
              </th>
              <th className="px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[#4B5B54]">
                {col2Label}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr key={idx} className="border-b border-[#EEF3F0] last:border-b-0">
                <td className="px-4 py-3.5 text-sm font-semibold text-[#0E1B16]">{row.label}</td>
                <td className="px-4 py-3.5 text-sm text-[#33423B] tabular-nums">
                  <span>{row.detail}</span>
                  {row.note && (
                    <span className="mt-0.5 block text-xs text-[#4B5B54]">{row.note}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function FaqAccordionCard({
  section,
}: {
  section: Extract<StoreSection, { type: "faq_accordion" }>;
}) {
  const [openIdx, setOpenIdx] = useState<number | null>(0);
  const { subtitle, items } = section.data;

  return (
    <section
      id={`section-${section.id}`}
      className="rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-8"
    >
      <div className="mb-5">
        <h2 className="font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16] sm:text-2xl">
          {section.title}
        </h2>
        {subtitle && <p className="mt-1.5 text-sm text-[#4B5B54]">{subtitle}</p>}
      </div>
      <div className="divide-y divide-[#E5ECE8] rounded-xl border border-[#DCE6E0]">
        {items.map((item, idx) => {
          const isOpen = openIdx === idx;
          return (
            <div key={idx}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpenIdx(isOpen ? null : idx)}
                className="flex min-h-[52px] w-full items-center justify-between gap-4 px-4 py-3.5 text-left text-sm font-semibold text-[#0E1B16] transition-colors hover:bg-[#F6FAF8] sm:px-5 sm:text-base"
              >
                <span>{item.question}</span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#4B5B54] transition-transform duration-150 ${
                    isOpen ? "rotate-180" : ""
                  }`}
                  aria-hidden="true"
                />
              </button>
              {isOpen && (
                <div className="px-4 pb-4 text-sm leading-relaxed text-[#33423B] sm:px-5">
                  {item.answer}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function HighlightGridCard({
  section,
}: {
  section: Extract<StoreSection, { type: "highlight_grid" }>;
}) {
  const { subtitle, items } = section.data;

  return (
    <section
      id={`section-${section.id}`}
      className="rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-8"
    >
      <div className="mb-5">
        <h2 className="font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16] sm:text-2xl">
          {section.title}
        </h2>
        {subtitle && <p className="mt-1.5 text-sm text-[#4B5B54]">{subtitle}</p>}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item, idx) => (
          <div key={idx} className="rounded-xl border border-[#E5ECE8] bg-[#F8FBF9] p-4 sm:p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0B7A5A] tabular-nums">
              0{idx + 1}
            </p>
            <h3 className="mt-1.5 font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16]">
              {item.heading}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[#4B5B54]">{item.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function InquiryFormCard({
  section,
  slug,
  previewMode,
}: {
  section: Extract<StoreSection, { type: "inquiry_form" }>;
  slug?: string | undefined;
  previewMode?: boolean | undefined;
}) {
  const { subtitle, fields, submitLabel, successMessage } = section.data;
  const [customerName, setCustomerName] = useState("");
  const [contact, setContact] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [submittedMsg, setSubmittedMsg] = useState("");
  const [whatsappUrl, setWhatsappUrl] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (previewMode || !slug) {
      setSubmittedMsg(
        `${successMessage} (Preview mode — submissions go straight to your Inbox when live.)`,
      );
      return;
    }

    if (!customerName.trim()) {
      setError("Please enter your name.");
      return;
    }

    for (const field of fields) {
      if (field.required && !(answers[field.label] || "").trim()) {
        setError(`Please fill in "${field.label}".`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/storefront/${encodeURIComponent(slug)}/inquiry`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sectionId: section.id,
          customerName: customerName.trim(),
          contact: contact.trim(),
          answers,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        message?: string;
        whatsappUrl?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setError(json.error || "Could not send request. Please try again.");
        return;
      }
      setSubmittedMsg(json.message || successMessage);
      setWhatsappUrl(json.whatsappUrl ?? null);
      setCustomerName("");
      setContact("");
      setAnswers({});
    } catch {
      setError("Network error while sending request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      id={`section-${section.id}`}
      className="rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-8"
    >
      <div className="mb-5 max-w-2xl">
        <h2 className="font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16] sm:text-2xl">
          {section.title}
        </h2>
        {subtitle && <p className="mt-1.5 text-sm text-[#4B5B54]">{subtitle}</p>}
      </div>

      {submittedMsg ? (
        <div className="rounded-xl border border-[#9FD0BD] bg-[#F1F7F4] p-5">
          <p className="text-sm font-semibold text-[#08392C]">{submittedMsg}</p>
          <div className="mt-3 flex flex-wrap gap-3">
            {whatsappUrl && (
              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A]"
              >
                <MessageCircle className="h-4 w-4" aria-hidden="true" />
                Continue on WhatsApp
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                setSubmittedMsg("");
                setWhatsappUrl(null);
              }}
              className="inline-flex min-h-[44px] items-center rounded-[10px] border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
            >
              Send another request
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium text-[#0E1B16]">
            <span>Your name *</span>
            <input
              type="text"
              required={!previewMode}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Chidi Okafor"
              className="min-h-[44px] rounded-[10px] border border-[#7C8F86] bg-white px-3.5 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-[#0E1B16]">
            <span>WhatsApp / Phone number</span>
            <input
              type="tel"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="e.g. 0803 000 0000"
              className="min-h-[44px] rounded-[10px] border border-[#7C8F86] bg-white px-3.5 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
            />
          </label>
          {fields.map((field, idx) => (
            <label
              key={idx}
              className="flex flex-col gap-1.5 text-sm font-medium text-[#0E1B16] sm:col-span-1"
            >
              <span>
                {field.label}
                {field.required ? " *" : ""}
              </span>
              <input
                type="text"
                required={!previewMode && field.required}
                value={answers[field.label] ?? ""}
                onChange={(e) => setAnswers((prev) => ({ ...prev, [field.label]: e.target.value }))}
                placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                className="min-h-[44px] rounded-[10px] border border-[#7C8F86] bg-white px-3.5 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
              />
            </label>
          ))}
          {error && (
            <p role="alert" className="text-sm font-medium text-[#B42318] sm:col-span-2">
              {error}
            </p>
          )}
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[10px] bg-[#0B7A5A] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:opacity-60"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>{submitting ? "Sending…" : submitLabel}</span>
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function AnnouncementStripCard({
  section,
  previewMode,
}: {
  section: Extract<StoreSection, { type: "announcement_strip" }>;
  previewMode?: boolean | undefined;
}) {
  const { message, linkLabel, linkTarget } = section.data;
  const href = safeTargetHref(linkTarget, "#catalog");
  const isExternal = href.startsWith("http://") || href.startsWith("https://");

  return (
    <section
      id={`section-${section.id}`}
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE6E0] bg-[#F1F7F4] px-5 py-3.5"
    >
      <p className="text-sm font-medium text-[#0E1B16]">{message}</p>
      {linkLabel &&
        (previewMode ? (
          <span className="text-sm font-semibold text-[#0B7A5A]">{linkLabel} →</span>
        ) : (
          <a
            href={href}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noopener noreferrer" : undefined}
            className="text-sm font-semibold text-[#0B7A5A] underline-offset-4 hover:underline"
          >
            {linkLabel} →
          </a>
        ))}
    </section>
  );
}

export function StorefrontSections({
  sections,
  slug,
  previewMode = false,
}: StorefrontSectionsProps) {
  const sorted = [...sections].filter((s) => s.visible).sort((a, b) => a.order - b.order);

  if (sorted.length === 0) return null;

  return (
    <div className="flex flex-col gap-6">
      {sorted.map((section) => {
        switch (section.type) {
          case "promo_banner":
            return <PromoBannerCard key={section.id} section={section} previewMode={previewMode} />;
          case "info_table":
            return <InfoTableCard key={section.id} section={section} />;
          case "faq_accordion":
            return <FaqAccordionCard key={section.id} section={section} />;
          case "highlight_grid":
            return <HighlightGridCard key={section.id} section={section} />;
          case "inquiry_form":
            return (
              <InquiryFormCard
                key={section.id}
                section={section}
                slug={slug}
                previewMode={previewMode}
              />
            );
          case "announcement_strip":
            return (
              <AnnouncementStripCard key={section.id} section={section} previewMode={previewMode} />
            );
        }
      })}
    </div>
  );
}
