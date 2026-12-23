import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Globe2,
  Send,
  ShieldCheck,
  ShieldX,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import {
  checkWhatsAppWindowStatus,
  fetchWhatsAppDispatches,
  provisionStarterMetaTemplatesClient,
  saveWhatsAppConsent,
  sendWhatsAppTemplateDispatch,
  type ProvisionStarterChannelClientResult,
} from "@/lib/storefront-sync";
import {
  explainMetaTemplateRejection,
  recommendBestWhatsAppTemplate,
} from "@/lib/meta-template-assistant";
import type { WhatsAppTemplateDispatchRecord, WhatsAppTemplateItem } from "@/lib/storefront-types";
import {
  buildTemplateVariableDefaults,
  extractWhatsAppTemplateVariables,
  renderWhatsAppTemplatePreview,
  validateWhatsAppTemplateVariables,
  type WhatsApp24hWindowEvaluation,
  type WhatsAppTemplateContextSource,
} from "@/lib/whatsapp-templates";

export interface WhatsAppTemplateSendModalProps {
  open: boolean;
  onClose: () => void;
  contextSource: WhatsAppTemplateContextSource;
  contextPurpose?:
    "general" | "order_update" | "payment_nudge" | "payment_receipt" | "follow_up" | undefined;
  customerName: string;
  recipientPhone: string;
  customerId?: string | undefined;
  customerIdentityId?: string | undefined;
  conversationId?: string | undefined;
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  paymentKey?: string | undefined;
  followUpId?: string | undefined;
  initialTemplateId?: string | undefined;
  suggestedDefaults?: {
    orderNumber?: number | string | undefined;
    amountText?: string | undefined;
    itemsSummary?: string | undefined;
    linkUrl?: string | undefined;
    shopName?: string | undefined;
    deliveryEta?: string | undefined;
  };
  onSent?: (result: {
    wabaMessageId?: string | undefined;
    dispatch?: WhatsAppTemplateDispatchRecord | undefined;
    renderedFullText: string;
  }) => void;
}

export function WhatsAppDeliveryStatusLabel({
  status,
  errorMessage,
}: {
  status?: WhatsAppTemplateDispatchRecord["status"] | undefined;
  errorMessage?: string | undefined;
}) {
  if (!status) return null;
  if (status === "read") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D]">
        <CheckCircle2 size={13} />
        <span>Read</span>
      </span>
    );
  }
  if (status === "delivered") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D]">
        <CheckCircle2 size={13} />
        <span>Delivered</span>
      </span>
    );
  }
  if (status === "sent") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#4C26DC]">
        <Send size={12} />
        <span>Sent</span>
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span
        title={errorMessage || "WhatsApp Cloud API delivery failed"}
        className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318]"
      >
        <XCircle size={13} />
        <span>Failed</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A5300]">
      <Clock size={12} />
      <span>Accepted</span>
    </span>
  );
}

export function WhatsAppTemplateSendModal({
  open,
  onClose,
  contextSource,
  contextPurpose = "general",
  customerName,
  recipientPhone: initialPhone,
  customerId,
  customerIdentityId,
  conversationId,
  orderId,
  orderNumber,
  paymentKey,
  followUpId,
  initialTemplateId,
  suggestedDefaults,
  onSent,
}: WhatsAppTemplateSendModalProps) {
  const [templates, setTemplates] = useState<WhatsAppTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [selectedId, setSelectedId] = useState<string>("");
  const [phoneInput, setPhoneInput] = useState(initialPhone);
  const [variables, setVariables] = useState<Record<string, string>>({});
  const [windowInfo, setWindowInfo] = useState<{
    cloudApiConfigured: boolean;
    window: WhatsApp24hWindowEvaluation;
    consent: {
      withdrawn: boolean;
      utilityAllowed: boolean;
      marketingAllowed: boolean;
      reason?: string | undefined;
    };
  } | null>(null);
  const [recordingConsent, setRecordingConsent] = useState(false);
  const [installingStarter, setInstallingStarter] = useState(false);
  const [starterMessage, setStarterMessage] = useState<string | null>(null);
  const [starterPermissionIssue, setStarterPermissionIssue] =
    useState<ProvisionStarterChannelClientResult["permissionIssue"]>();
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{
    wabaMessageId?: string | undefined;
    status: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setPhoneInput(initialPhone);
    setErrorMsg(null);
    setSentResult(null);
    let active = true;
    setLoading(true);
    Promise.all([
      fetchWhatsAppDispatches(),
      checkWhatsAppWindowStatus({
        phone: initialPhone,
        conversationId,
        customerName,
        customerId,
      }),
    ])
      .then(([tplRes, winRes]) => {
        if (!active) return;
        const list = tplRes?.templates ?? [];
        setTemplates(list);
        const initial = recommendBestWhatsAppTemplate({
          templates: list,
          contextPurpose,
          initialTemplateId,
        });
        if (initial) setSelectedId(initial.id);
        if (winRes) setWindowInfo(winRes);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    open,
    initialPhone,
    conversationId,
    customerName,
    customerId,
    initialTemplateId,
    contextPurpose,
  ]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedId) ?? null,
    [templates, selectedId],
  );

  const slots = useMemo(
    () => (selectedTemplate ? extractWhatsAppTemplateVariables(selectedTemplate) : []),
    [selectedTemplate],
  );

  useEffect(() => {
    if (!selectedTemplate) return;
    const nextSlots = extractWhatsAppTemplateVariables(selectedTemplate);
    const defaults = buildTemplateVariableDefaults(nextSlots, {
      customerName,
      orderNumber: suggestedDefaults?.orderNumber ?? orderNumber,
      amountText: suggestedDefaults?.amountText,
      itemsSummary: suggestedDefaults?.itemsSummary,
      linkUrl: suggestedDefaults?.linkUrl,
      shopName: suggestedDefaults?.shopName,
      deliveryEta: suggestedDefaults?.deliveryEta,
    });
    setVariables(defaults);
    setErrorMsg(null);
  }, [
    selectedTemplate?.id,
    customerName,
    orderNumber,
    suggestedDefaults?.orderNumber,
    suggestedDefaults?.amountText,
    suggestedDefaults?.itemsSummary,
    suggestedDefaults?.linkUrl,
    suggestedDefaults?.shopName,
    suggestedDefaults?.deliveryEta,
  ]);

  if (!open) return null;

  const isTransactionalContext =
    contextPurpose === "order_update" ||
    contextPurpose === "payment_nudge" ||
    contextPurpose === "payment_receipt";

  const visibleTemplates = showUnavailable
    ? templates
    : templates.filter((t) => t.status === "approved");

  const varValidation = selectedTemplate
    ? validateWhatsAppTemplateVariables(selectedTemplate, variables)
    : null;
  const preview = selectedTemplate
    ? renderWhatsAppTemplatePreview(selectedTemplate, variables)
    : null;

  const categoryBlocked =
    Boolean(selectedTemplate?.category === "MARKETING") && isTransactionalContext;
  const statusBlocked = Boolean(selectedTemplate && selectedTemplate.status !== "approved");
  const consentWithdrawn = Boolean(windowInfo?.consent.withdrawn);
  const missingRequiredConsent =
    Boolean(windowInfo) &&
    selectedTemplate &&
    !consentWithdrawn &&
    (selectedTemplate.category === "MARKETING"
      ? !windowInfo?.consent.marketingAllowed
      : !windowInfo?.consent.utilityAllowed);

  async function handleRecordOptIn(purpose: "transactional_utility" | "marketing") {
    if (!phoneInput.trim()) {
      setErrorMsg("Enter the customer's WhatsApp phone number first.");
      return;
    }
    setRecordingConsent(true);
    setErrorMsg(null);
    try {
      const res = await saveWhatsAppConsent({
        contactKey: phoneInput.trim(),
        customerPhone: phoneInput.trim(),
        customerId,
        purpose,
        granted: true,
        source: `merchant_modal_${contextSource}`,
      });
      if (!res.ok) {
        setErrorMsg(res.error || "Could not record WhatsApp opt-in consent.");
        return;
      }
      const nextWin = await checkWhatsAppWindowStatus({
        phone: phoneInput.trim(),
        conversationId,
        customerName,
        customerId,
      });
      if (nextWin) setWindowInfo(nextWin);
    } finally {
      setRecordingConsent(false);
    }
  }

  async function handleInstallStarterTemplates() {
    setInstallingStarter(true);
    setStarterMessage(null);
    setStarterPermissionIssue(undefined);
    setErrorMsg(null);
    try {
      const res = await provisionStarterMetaTemplatesClient({ channels: ["whatsapp"] });
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      const waRes = res.channels?.whatsapp;
      if (waRes?.whatsappTemplates) {
        setTemplates(waRes.whatsappTemplates);
        const best = recommendBestWhatsAppTemplate({
          templates: waRes.whatsappTemplates,
          contextPurpose,
          initialTemplateId,
        });
        if (best) setSelectedId(best.id);
      }
      if (waRes?.permissionIssue) {
        setStarterPermissionIssue(waRes.permissionIssue);
      } else {
        setStarterMessage(
          res.summary ||
            "Starter templates submitted to Meta. Approval typically takes minutes to 24 hours.",
        );
      }
    } finally {
      setInstallingStarter(false);
    }
  }

  async function handleDispatch() {
    if (!selectedTemplate) {
      setErrorMsg("Select an approved WhatsApp template.");
      return;
    }
    if (!phoneInput.trim()) {
      setErrorMsg("Enter the recipient WhatsApp phone number.");
      return;
    }
    if (statusBlocked) {
      setErrorMsg(
        `Template "${selectedTemplate.name}" is ${selectedTemplate.status} and cannot be dispatched until approved by Meta.`,
      );
      return;
    }
    if (categoryBlocked) {
      setErrorMsg(
        "Use an approved UTILITY template for order updates, payment nudges, and receipts.",
      );
      return;
    }
    if (varValidation && !varValidation.valid) {
      setErrorMsg(varValidation.errors[0] || "Complete all required template parameters.");
      return;
    }

    setSending(true);
    setErrorMsg(null);
    try {
      const res = await sendWhatsAppTemplateDispatch({
        templateId: selectedTemplate.id,
        templateName: selectedTemplate.name,
        language: selectedTemplate.language,
        recipientPhone: phoneInput.trim(),
        customerName,
        customerId,
        customerIdentityId,
        conversationId,
        orderId,
        orderNumber,
        paymentKey,
        followUpId,
        variables: varValidation?.resolved ?? variables,
        contextSource,
        contextPurpose,
      });

      if (!res.ok) {
        setErrorMsg(res.error || "WhatsApp Cloud API could not deliver this template.");
        return;
      }

      setSentResult({
        wabaMessageId: res.wabaMessageId,
        status: res.dispatch?.status || "accepted",
      });
      onSent?.({
        wabaMessageId: res.wabaMessageId,
        dispatch: res.dispatch,
        renderedFullText: res.rendered?.fullText || preview?.fullText || "",
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Send approved WhatsApp template"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-[780px] flex-col overflow-hidden rounded-xl border border-[#E5E2F5] bg-white shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-[#E5E2F5] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-[#16132B]">Send WhatsApp template</h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              {customerName}
              <span aria-hidden="true"> · </span>
              <span className="tabular-nums">{phoneInput || "No phone number"}</span>
              {orderNumber ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="tabular-nums">Order #{orderNumber}</span>
                </>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 24h window & consent eligibility notice */}
          {windowInfo && (
            <div className="flex flex-col gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-[#16132B]">
                  {windowInfo.window.windowOpen ? (
                    <>
                      <CheckCircle2 size={15} className="text-[#15803D]" />
                      <span className="tabular-nums">
                        24h customer-service window open ({windowInfo.window.hoursRemaining}h
                        remaining)
                      </span>
                    </>
                  ) : (
                    <>
                      <Clock size={15} className="text-[#8A5300]" />
                      <span>Outside 24h customer-service window — approved template required</span>
                    </>
                  )}
                </div>
                <span className="text-[#524E6E]">
                  {windowInfo.cloudApiConfigured
                    ? "Cloud API connected"
                    : "Cloud API not connected"}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2F5] pt-2">
                {consentWithdrawn ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#B42318]">
                    <ShieldX size={14} />
                    <span>Customer opted out / consent withdrawn — sending blocked</span>
                  </span>
                ) : missingRequiredConsent ? (
                  <div className="flex w-full flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#8A5300]">
                      <AlertTriangle size={14} />
                      <span>
                        {selectedTemplate?.category === "MARKETING"
                          ? "Marketing WhatsApp opt-in has not been recorded yet."
                          : "Transactional WhatsApp opt-in has not been recorded yet."}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={recordingConsent}
                      onClick={() =>
                        void handleRecordOptIn(
                          selectedTemplate?.category === "MARKETING"
                            ? "marketing"
                            : "transactional_utility",
                        )
                      }
                      className="min-h-[32px] rounded-md border border-[#C6C0DE] bg-white px-3 font-semibold text-[#16132B] hover:bg-[#F2EEFE] whitespace-nowrap shrink-0"
                    >
                      {recordingConsent ? "Recording…" : "Record customer opt-in"}
                    </button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#15803D]">
                    <ShieldCheck size={14} />
                    <span>Customer WhatsApp opt-in consent verified</span>
                  </span>
                )}
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-8 text-center text-sm text-[#524E6E]">
              Loading approved WhatsApp templates…
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {/* Left: Recipient, template selection, variables */}
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-[#16132B]">
                    Recipient WhatsApp number
                  </label>
                  <input
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="+2348012345678"
                    className="mt-1.5 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] px-3 text-sm tabular-nums text-[#16132B] focus:border-[#6039F5] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label className="block text-xs font-semibold text-[#16132B]">
                      WhatsApp template
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#524E6E]">
                      <input
                        type="checkbox"
                        checked={showUnavailable}
                        onChange={(e) => setShowUnavailable(e.target.checked)}
                        className="accent-[#6039F5]"
                      />
                      <span>Show pending / inactive</span>
                    </label>
                  </div>

                  <select
                    value={selectedId}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className="mt-1.5 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
                  >
                    {visibleTemplates.length === 0 ? (
                      <option value="">No approved WhatsApp templates synced</option>
                    ) : (
                      visibleTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.language}) · {t.category} · {t.status}
                        </option>
                      ))
                    )}
                  </select>

                  {selectedTemplate && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#524E6E]">
                      <span className="inline-flex items-center gap-1 font-medium text-[#16132B]">
                        <Globe2 size={12} />
                        <span>Exact locale: {selectedTemplate.language}</span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedTemplate.category}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold capitalize">{selectedTemplate.status}</span>
                    </div>
                  )}

                  {templates.filter((t) => t.status === "approved").length === 0 && (
                    <div className="mt-2.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs space-y-2">
                      <p className="font-semibold text-[#16132B]">
                        No approved WhatsApp templates yet
                      </p>
                      <p className="text-[#524E6E]">
                        Submit Selliboo&apos;s pre-checked Utility starter pack so Meta can approve
                        order updates, payment receipts, and reminders.
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={installingStarter}
                          onClick={() => void handleInstallStarterTemplates()}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 font-semibold text-white transition-colors duration-150 hover:bg-[#4C26DC] disabled:opacity-60"
                        >
                          <Sparkles size={13} aria-hidden="true" />
                          <span>
                            {installingStarter
                              ? "Submitting…"
                              : "Install starter templates now"}
                          </span>
                        </button>
                        <Link
                          to="/settings"
                          search={{ tab: "templates" }}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-[#C6C0DE] bg-white px-3 font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                        >
                          Open Templates
                        </Link>
                      </div>
                      {starterPermissionIssue && (
                        <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] p-2.5 text-[#7F1D1D] space-y-1.5">
                          <p className="font-semibold text-[#B42318]">
                            {starterPermissionIssue.guidance.headline}
                          </p>
                          <Link
                            to="/settings"
                            search={{ tab: "channels" }}
                            className="inline-flex min-h-[30px] items-center rounded border border-[#B42318] bg-white px-2.5 font-semibold text-[#B42318]"
                          >
                            Reconnect WhatsApp
                          </Link>
                        </div>
                      )}
                      {starterMessage && (
                        <p className="font-medium text-[#15803D]">{starterMessage}</p>
                      )}
                    </div>
                  )}

                  {statusBlocked && selectedTemplate && (() => {
                    const guide = explainMetaTemplateRejection(selectedTemplate.rejectionReason);
                    return (
                      <p className="mt-2 text-xs font-medium text-[#B42318]">
                        This template is {selectedTemplate.status}.{" "}
                        {selectedTemplate.rejectionReason ? `${guide.headline}. ` : ""}
                        Only Meta-approved templates can be sent outside 24 hours.
                      </p>
                    );
                  })()}

                  {categoryBlocked && (
                    <p className="mt-2 text-xs font-medium text-[#B42318]">
                      Order updates and payment receipts must use a UTILITY template rather than a
                      MARKETING template.
                    </p>
                  )}
                </div>

                {slots.length > 0 && (
                  <div className="space-y-2.5 border-t border-[#E5E2F5] pt-3">
                    <p className="text-xs font-semibold text-[#16132B]">
                      Required parameters ({slots.length})
                    </p>
                    {slots.map((slot) => (
                      <div key={slot.key}>
                        <label className="block text-xs text-[#524E6E]">
                          {slot.label}
                          {slot.example ? ` · e.g. ${slot.example}` : ""}
                        </label>
                        <input
                          type="text"
                          value={variables[slot.key] ?? ""}
                          onChange={(e) =>
                            setVariables((prev) => ({ ...prev, [slot.key]: e.target.value }))
                          }
                          placeholder={slot.example || `Enter ${slot.label}`}
                          className="mt-1 w-full min-h-[38px] rounded-lg border border-[#C6C0DE] px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Right: Live WhatsApp message preview */}
              <div className="flex flex-col justify-between rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3">
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#524E6E]">
                    <span className="font-semibold text-[#16132B]">Personalized preview</span>
                    {selectedTemplate && (
                      <span>
                        {selectedTemplate.name} · {selectedTemplate.language}
                      </span>
                    )}
                  </div>

                  {preview ? (
                    <div className="rounded-lg border border-[#E5E2F5] bg-white p-3.5 text-sm text-[#16132B] space-y-2">
                      {preview.header && (
                        <p className="font-bold text-[#16132B]">{preview.header}</p>
                      )}
                      <p className="whitespace-pre-wrap leading-relaxed">{preview.body}</p>
                      {preview.footer && <p className="text-xs text-[#524E6E]">{preview.footer}</p>}
                      {preview.buttons.length > 0 && (
                        <div className="border-t border-[#F2EEFE] pt-2 space-y-1.5">
                          {preview.buttons.map((b, idx) => (
                            <div
                              key={`${b.text}-${idx}`}
                              className="rounded-md border border-[#E5E2F5] px-2.5 py-1.5 text-center text-xs font-semibold text-[#4C26DC]"
                            >
                              {b.text}
                              {b.resolvedUrl ? ` (${b.resolvedUrl})` : ""}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[#E5E2F5] bg-white p-4 text-xs text-[#524E6E]">
                      Sync approved WhatsApp templates in Settings → Templates to preview messages
                      here.
                    </div>
                  )}
                </div>

                {sentResult && (
                  <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] p-3 text-xs text-[#15803D] space-y-1">
                    <p className="font-semibold">
                      Template accepted by WhatsApp Cloud API · Status: {sentResult.status}
                    </p>
                    {sentResult.wabaMessageId && (
                      <p className="font-mono break-all text-[11px]">
                        Message ID: {sentResult.wabaMessageId}
                      </p>
                    )}
                  </div>
                )}

                {errorMsg && (
                  <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#B42318]">
                    {errorMsg}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-[#E5E2F5] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            {sentResult ? "Done" : "Cancel"}
          </button>
          <button
            type="button"
            disabled={
              sending ||
              loading ||
              !selectedTemplate ||
              statusBlocked ||
              categoryBlocked ||
              consentWithdrawn ||
              Boolean(varValidation && !varValidation.valid)
            }
            onClick={() => void handleDispatch()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Send size={14} />
            <span>{sending ? "Sending template…" : "Send WhatsApp template"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
