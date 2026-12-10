import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  PauseCircle,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  ShieldX,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import {
  createMetaWhatsAppTemplate,
  fetchWhatsAppConsents,
  fetchWhatsAppDispatches,
  saveWhatsAppConsent,
  syncWhatsAppTemplates,
} from "@/lib/storefront-sync";
import type {
  TenantSettingsWorkspace,
  WhatsAppTemplateDispatchRecord,
  WhatsAppTemplateItem,
} from "@/lib/storefront-types";
import {
  extractPlaceholderIndices,
  renderWhatsAppTemplatePreview,
  WHATSAPP_LOCALES,
  type CreateWhatsAppTemplateInput,
  type WhatsAppTemplateCategory,
} from "@/lib/whatsapp-templates";

function templateStatusLabel(status: WhatsAppTemplateItem["status"]) {
  switch (status) {
    case "approved":
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D]">
          <CheckCircle2 size={13} />
          <span>Approved</span>
        </span>
      );
    case "pending":
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A5300]">
          <Clock size={13} />
          <span>Pending Meta review</span>
        </span>
      );
    case "rejected":
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318]">
          <XCircle size={13} />
          <span>Rejected</span>
        </span>
      );
    case "paused":
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A5300]">
          <PauseCircle size={13} />
          <span>Paused</span>
        </span>
      );
    case "disabled":
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#B42318]">
          <ShieldX size={13} />
          <span>Disabled</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#524E6E]">
          <Clock size={13} />
          <span>Link mode</span>
        </span>
      );
  }
}

export function WhatsAppTemplatesWorkspace({
  initialTemplates,
  initialDispatches = [],
  onSaved,
  onToast,
}: {
  initialTemplates: WhatsAppTemplateItem[];
  initialDispatches?: WhatsAppTemplateDispatchRecord[] | undefined;
  onSaved: (next: TenantSettingsWorkspace) => void;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [activeSubTab, setActiveSubTab] = useState<"templates" | "consent" | "delivery">(
    "templates",
  );
  const [templates, setTemplates] = useState<WhatsAppTemplateItem[]>(initialTemplates);
  const [filterStatus, setFilterStatus] = useState<"all" | WhatsAppTemplateItem["status"]>("all");
  const [filterCategory, setFilterCategory] = useState<"all" | WhatsAppTemplateCategory>("all");
  const [syncing, setSyncing] = useState(false);

  // Create Meta template modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [submittingCreate, setSubmittingCreate] = useState(false);
  const [createForm, setCreateForm] = useState<CreateWhatsAppTemplateInput>({
    name: "",
    category: "UTILITY",
    language: "en",
    headerFormat: "NONE",
    headerText: "",
    headerExample: "",
    bodyText: "Hi {{1}}, update on order #{{2}}: {{3}}.",
    bodyExamples: ["Ada", "1042", "Dispatched with rider"],
    footerText: "",
    buttons: [],
  });

  // Test Send modal state
  const [testTemplate, setTestTemplate] = useState<WhatsAppTemplateItem | null>(null);

  // Consent form state
  const [consentPhone, setConsentPhone] = useState("");
  const [consentPurpose, setConsentPurpose] = useState<"transactional_utility" | "marketing">(
    "transactional_utility",
  );
  const [consentGranted, setConsentGranted] = useState(true);
  const [savingConsent, setSavingConsent] = useState(false);

  useEffect(() => {
    setTemplates(initialTemplates);
  }, [initialTemplates]);

  const dispatchesQuery = useQuery({
    queryKey: ["whatsappDispatches"],
    queryFn: () => fetchWhatsAppDispatches(),
    initialData:
      initialDispatches.length > 0 || initialTemplates.length > 0
        ? { dispatches: initialDispatches, templates: initialTemplates }
        : undefined,
  });

  const consentsQuery = useQuery({
    queryKey: ["whatsappConsents"],
    queryFn: () => fetchWhatsAppConsents(),
  });

  const dispatches = dispatchesQuery.data?.dispatches ?? initialDispatches;

  const visibleTemplates = useMemo(
    () =>
      templates.filter((t) => {
        if (filterStatus !== "all" && t.status !== filterStatus) return false;
        if (filterCategory !== "all" && t.category !== filterCategory) return false;
        return true;
      }),
    [templates, filterStatus, filterCategory],
  );

  const bodyIndices = useMemo(
    () => extractPlaceholderIndices(createForm.bodyText),
    [createForm.bodyText],
  );
  const headerIndices = useMemo(
    () =>
      createForm.headerFormat === "TEXT" ? extractPlaceholderIndices(createForm.headerText) : [],
    [createForm.headerFormat, createForm.headerText],
  );

  const createPreview = useMemo(() => {
    const map: Record<string, string> = {};
    if (headerIndices.length === 1 && createForm.headerExample) {
      map["header:1"] = createForm.headerExample;
    }
    bodyIndices.forEach((idx, i) => {
      map[`body:${idx}`] = createForm.bodyExamples[i] || `Sample ${idx}`;
    });
    createForm.buttons.forEach((b, idx) => {
      if (b.type === "URL" && b.exampleUrl) {
        map[`button:${idx}:1`] = b.exampleUrl;
      }
    });
    return renderWhatsAppTemplatePreview(
      {
        body: createForm.bodyText,
        components: {
          ...(createForm.headerFormat === "TEXT" && createForm.headerText
            ? { header: { format: "TEXT", text: createForm.headerText } }
            : {}),
          body: { text: createForm.bodyText },
          ...(createForm.footerText ? { footer: { text: createForm.footerText } } : {}),
          ...(createForm.buttons.length > 0 ? { buttons: createForm.buttons } : {}),
        },
      },
      map,
    );
  }, [createForm, bodyIndices, headerIndices]);

  async function handleSyncFromMeta() {
    setSyncing(true);
    try {
      const res = await syncWhatsAppTemplates();
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.templates) {
        setTemplates(res.templates);
      }
      await qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
      onToast(res.message || "WhatsApp templates synced from WABA.");
    } finally {
      setSyncing(false);
    }
  }

  async function handleSubmitMetaTemplate() {
    setSubmittingCreate(true);
    try {
      const res = await createMetaWhatsAppTemplate({
        ...createForm,
        bodyExamples: bodyIndices.map((_, i) => createForm.bodyExamples[i] ?? ""),
      });
      if (!res.ok || !res.template) {
        onToast(res.error || "Meta rejected this template specification.");
        return;
      }
      if (res.templates) {
        setTemplates(res.templates);
      }
      await qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
      setCreateOpen(false);
      onToast(`Submitted "${res.template.name}" (${res.template.language}) to Meta for review.`);
    } finally {
      setSubmittingCreate(false);
    }
  }

  async function handleSaveCustomerConsent(override?: {
    contactKey: string;
    purpose: "transactional_utility" | "marketing";
    granted: boolean;
  }) {
    const contact = (override?.contactKey ?? consentPhone).trim();
    if (!contact) {
      onToast("Enter the customer's WhatsApp phone number.");
      return;
    }
    setSavingConsent(true);
    try {
      const res = await saveWhatsAppConsent({
        contactKey: contact,
        customerPhone: contact,
        purpose: override?.purpose ?? consentPurpose,
        granted: override?.granted ?? consentGranted,
        source: "settings_consent_manager",
      });
      if (!res.ok) {
        onToast(res.error || "Could not update consent ledger.");
        return;
      }
      if (!override) setConsentPhone("");
      await qc.invalidateQueries({ queryKey: ["whatsappConsents"] });
      onToast(
        (override?.granted ?? consentGranted)
          ? "WhatsApp opt-in consent recorded."
          : "Customer WhatsApp opt-out recorded; sends blocked.",
      );
    } finally {
      setSavingConsent(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-5">
        {/* Header & Primary Action */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">WhatsApp Business templates</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Sync WABA templates, submit new templates for Meta review, manage customer opt-in
              consent, and track live Cloud API delivery statuses.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5 shrink-0">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncFromMeta()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} />
              <span>{syncing ? "Syncing…" : "Sync from WABA"}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap shrink-0"
            >
              <Plus size={15} />
              <span>Create Meta template</span>
            </button>
          </div>
        </div>

        {/* Workspace sub-tabs */}
        <div className="flex items-center gap-1 border-b border-[#E5E2F5] pb-3">
          {(
            [
              ["templates", `Templates (${templates.length})`],
              ["consent", `Consent & Opt-In (${consentsQuery.data?.consents.length ?? 0})`],
              ["delivery", `Delivery Log (${dispatches.length})`],
            ] as const
          ).map(([tabKey, tabLabel]) => (
            <button
              key={tabKey}
              type="button"
              onClick={() => setActiveSubTab(tabKey)}
              className={`min-h-[36px] rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                activeSubTab === tabKey
                  ? "bg-[#6039F5] text-white"
                  : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
              }`}
            >
              {tabLabel}
            </button>
          ))}
        </div>

        {/* 1. Templates Tab */}
        {activeSubTab === "templates" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", "All"],
                    ["approved", "Approved"],
                    ["pending", "Pending"],
                    ["rejected", "Rejected"],
                    ["paused", "Paused"],
                    ["disabled", "Disabled"],
                    ["link_mode", "Link mode"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilterStatus(key)}
                    className={`min-h-[32px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      filterStatus === key
                        ? "bg-[#16132B] text-white"
                        : "bg-[#F7F6FC] text-[#28234A] hover:bg-[#E5E2F5]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <select
                aria-label="Filter by category"
                value={filterCategory}
                onChange={(e) =>
                  setFilterCategory(e.target.value as "all" | WhatsAppTemplateCategory)
                }
                className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs font-medium text-[#16132B]"
              >
                <option value="all">All categories</option>
                <option value="UTILITY">Utility</option>
                <option value="MARKETING">Marketing</option>
                <option value="AUTHENTICATION">Authentication</option>
              </select>
            </div>

            <div className="divide-y divide-[#E5E2F5]">
              {visibleTemplates.length === 0 ? (
                <div className="py-8 text-center space-y-2">
                  <p className="text-sm text-[#524E6E]">
                    No WhatsApp templates match that filter yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSyncFromMeta()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                  >
                    <RefreshCw size={13} />
                    <span>Sync from your WABA</span>
                  </button>
                </div>
              ) : (
                visibleTemplates.map((tpl) => (
                  <div key={tpl.id} className="py-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#524E6E]">
                        <span className="font-mono text-sm font-semibold text-[#16132B]">
                          {tpl.name}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{tpl.category}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{tpl.language}</span>
                        <span aria-hidden="true">·</span>
                        {templateStatusLabel(tpl.status)}
                        {tpl.qualityScore ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Quality: {tpl.qualityScore}</span>
                          </>
                        ) : null}
                      </div>

                      {tpl.status === "approved" && (
                        <button
                          type="button"
                          onClick={() => setTestTemplate(tpl)}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-md border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap shrink-0"
                        >
                          <Send size={12} />
                          <span>Send test</span>
                        </button>
                      )}
                    </div>

                    {tpl.components?.header?.format === "TEXT" && tpl.components.header.text && (
                      <p className="text-xs font-bold text-[#16132B]">
                        {tpl.components.header.text}
                      </p>
                    )}

                    <p className="rounded-lg bg-[#F7F6FC] px-3.5 py-2.5 text-sm leading-relaxed text-[#28234A] whitespace-pre-wrap">
                      {tpl.body}
                    </p>

                    {tpl.components?.footer?.text && (
                      <p className="text-xs text-[#524E6E]">{tpl.components.footer.text}</p>
                    )}

                    {tpl.rejectionReason && (
                      <p className="flex items-center gap-1.5 text-xs font-medium text-[#B42318]">
                        <AlertTriangle size={13} />
                        <span>Meta feedback: {tpl.rejectionReason}</span>
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 2. Consent & Opt-In Tab */}
        {activeSubTab === "consent" && (
          <div className="space-y-5">
            <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-[#16132B]">
                  Record customer WhatsApp opt-in or withdrawal
                </h3>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Required before sending template messages outside the 24-hour customer-service
                  window. Inbound STOP / START replies automatically update this ledger.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="tel"
                  value={consentPhone}
                  onChange={(e) => setConsentPhone(e.target.value)}
                  placeholder="Customer phone (e.g. +2348031234567)"
                  className="flex-1 min-w-[200px] min-h-[38px] rounded-md border border-[#C6C0DE] bg-white px-3 text-xs tabular-nums"
                />
                <select
                  value={consentPurpose}
                  onChange={(e) =>
                    setConsentPurpose(e.target.value as "transactional_utility" | "marketing")
                  }
                  className="min-h-[38px] rounded-md border border-[#C6C0DE] bg-white px-3 text-xs"
                >
                  <option value="transactional_utility">Utility & Order Updates</option>
                  <option value="marketing">Marketing & Follow-ups</option>
                </select>
                <select
                  value={consentGranted ? "granted" : "withdrawn"}
                  onChange={(e) => setConsentGranted(e.target.value === "granted")}
                  className="min-h-[38px] rounded-md border border-[#C6C0DE] bg-white px-3 text-xs"
                >
                  <option value="granted">Opted In (Allowed)</option>
                  <option value="withdrawn">Withdrawn / Opted Out (Blocked)</option>
                </select>
                <button
                  type="button"
                  disabled={savingConsent}
                  onClick={() => void handleSaveCustomerConsent()}
                  className="min-h-[38px] rounded-md bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  {savingConsent ? "Saving…" : "Save consent"}
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-[#E5E2F5]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E]">
                  <tr>
                    <th className="px-3.5 py-2.5 font-semibold">Phone / Contact</th>
                    <th className="px-3.5 py-2.5 font-semibold">Purpose</th>
                    <th className="px-3.5 py-2.5 font-semibold">Source</th>
                    <th className="px-3.5 py-2.5 font-semibold">Status</th>
                    <th className="px-3.5 py-2.5 text-right font-semibold">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E2F5]">
                  {(consentsQuery.data?.consents ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3.5 py-6 text-center text-[#524E6E]">
                        No WhatsApp consent entries recorded yet.
                      </td>
                    </tr>
                  ) : (
                    (consentsQuery.data?.consents ?? []).map((entry) => (
                      <tr key={entry.id} className="hover:bg-[#F7F6FC]">
                        <td className="px-3.5 py-2.5 font-mono tabular-nums text-[#16132B]">
                          {entry.contactKey}
                        </td>
                        <td className="px-3.5 py-2.5 text-[#28234A]">
                          {entry.purpose === "marketing" ? "Marketing" : "Utility"}
                        </td>
                        <td className="px-3.5 py-2.5 text-[#524E6E]">{entry.source}</td>
                        <td className="px-3.5 py-2.5">
                          {entry.granted && !entry.optedOutAt ? (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#15803D]">
                              <ShieldCheck size={13} />
                              <span>Opted in</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-semibold text-[#B42318]">
                              <ShieldX size={13} />
                              <span>Withdrawn</span>
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={savingConsent}
                            onClick={() =>
                              void handleSaveCustomerConsent({
                                contactKey: entry.contactKey,
                                purpose: entry.purpose,
                                granted: !(entry.granted && !entry.optedOutAt),
                              })
                            }
                            className="rounded-md border border-[#C6C0DE] bg-white px-2.5 py-1 font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                          >
                            {entry.granted && !entry.optedOutAt ? "Withdraw" : "Restore opt-in"}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. Delivery Log Tab */}
        {activeSubTab === "delivery" && (
          <div className="overflow-x-auto rounded-lg border border-[#E5E2F5]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E]">
                <tr>
                  <th className="px-3.5 py-2.5 font-semibold">Timestamp</th>
                  <th className="px-3.5 py-2.5 font-semibold">Recipient</th>
                  <th className="px-3.5 py-2.5 font-semibold">Template & Locale</th>
                  <th className="px-3.5 py-2.5 font-semibold">Source</th>
                  <th className="px-3.5 py-2.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E2F5]">
                {dispatches.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3.5 py-6 text-center text-[#524E6E]">
                      No WhatsApp template dispatches logged yet.
                    </td>
                  </tr>
                ) : (
                  dispatches.map((d) => (
                    <tr key={d.id} className="hover:bg-[#F7F6FC]">
                      <td className="px-3.5 py-2.5 whitespace-nowrap tabular-nums text-[#524E6E]">
                        {new Date(d.statusUpdatedAt || d.createdAt).toLocaleString()}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="font-semibold text-[#16132B]">{d.customerName}</div>
                        <div className="tabular-nums text-[#524E6E]">{d.waDigits}</div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <div className="font-mono text-[#16132B]">
                          {d.templateName} · {d.language}
                        </div>
                        <div className="max-w-[260px] truncate text-[#524E6E]">
                          {d.renderedBody}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5 capitalize text-[#524E6E]">
                        {d.contextSource.replace(/_/g, " ")}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <WhatsAppDeliveryStatusLabel
                          status={d.status}
                          errorMessage={d.errorMessage}
                        />
                        {d.errorMessage && (
                          <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-[#B42318]">
                            {d.errorCode ? `[${d.errorCode}] ` : ""}
                            {d.errorMessage}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Meta Template Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setCreateOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Submit Meta WhatsApp template"
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[92vh] w-full max-w-[820px] flex-col overflow-hidden rounded-xl border border-[#E5E2F5] bg-white shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5E2F5] px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-[#16132B]">
                  Submit Meta WhatsApp template
                </h3>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Submits directly to your connected WABA for Meta review with required parameter
                  examples.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setCreateOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 gap-5 md:grid-cols-2">
              <div className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-[#16132B]">
                    Template name (lowercase &amp; underscores)
                  </label>
                  <input
                    type="text"
                    value={createForm.name}
                    onChange={(e) =>
                      setCreateForm((prev) => ({
                        ...prev,
                        name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
                      }))
                    }
                    placeholder="e.g. order_payment_receipt_v1"
                    className="mt-1 w-full min-h-[38px] rounded-md border border-[#C6C0DE] px-3 font-mono text-xs"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#16132B]">Category</label>
                    <select
                      value={createForm.category}
                      onChange={(e) =>
                        setCreateForm((prev) => ({
                          ...prev,
                          category: e.target.value as WhatsAppTemplateCategory,
                        }))
                      }
                      className="mt-1 w-full min-h-[38px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                    >
                      <option value="UTILITY">UTILITY</option>
                      <option value="MARKETING">MARKETING</option>
                      <option value="AUTHENTICATION">AUTHENTICATION</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#16132B]">
                      Exact locale
                    </label>
                    <select
                      value={createForm.language}
                      onChange={(e) =>
                        setCreateForm((prev) => ({ ...prev, language: e.target.value }))
                      }
                      className="mt-1 w-full min-h-[38px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                    >
                      {WHATSAPP_LOCALES.map((loc) => (
                        <option key={loc.code} value={loc.code}>
                          {loc.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-2 border-t border-[#E5E2F5] pt-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#16132B]">
                      Header (optional)
                    </label>
                    <select
                      value={createForm.headerFormat}
                      onChange={(e) =>
                        setCreateForm((prev) => ({
                          ...prev,
                          headerFormat: e.target.value as "NONE" | "TEXT",
                        }))
                      }
                      className="rounded-md border border-[#C6C0DE] bg-white px-2 py-1 text-xs"
                    >
                      <option value="NONE">None</option>
                      <option value="TEXT">Text</option>
                    </select>
                  </div>
                  {createForm.headerFormat === "TEXT" && (
                    <div className="space-y-2">
                      <input
                        type="text"
                        maxLength={60}
                        placeholder="Header text (e.g. Order #{{1}} Update)"
                        value={createForm.headerText ?? ""}
                        onChange={(e) =>
                          setCreateForm((prev) => ({ ...prev, headerText: e.target.value }))
                        }
                        className="w-full min-h-[36px] rounded-md border border-[#C6C0DE] px-3 text-xs"
                      />
                      {headerIndices.length > 0 && (
                        <input
                          type="text"
                          placeholder="Header {{1}} sample (e.g. 1042)"
                          value={createForm.headerExample ?? ""}
                          onChange={(e) =>
                            setCreateForm((prev) => ({ ...prev, headerExample: e.target.value }))
                          }
                          className="w-full min-h-[36px] rounded-md border border-[#C6C0DE] px-3 text-xs"
                        />
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-[#16132B]">Body text</label>
                    <button
                      type="button"
                      onClick={() =>
                        setCreateForm((prev) => {
                          const nextNum = bodyIndices.length + 1;
                          return {
                            ...prev,
                            bodyText: `${prev.bodyText} {{${nextNum}}}`,
                            bodyExamples: [...prev.bodyExamples, `Sample ${nextNum}`],
                          };
                        })
                      }
                      className="text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      + Insert {`{{${bodyIndices.length + 1}}}`}
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    maxLength={1024}
                    value={createForm.bodyText}
                    onChange={(e) =>
                      setCreateForm((prev) => ({ ...prev, bodyText: e.target.value }))
                    }
                    className="mt-1 w-full rounded-md border border-[#C6C0DE] p-2.5 text-xs"
                  />
                </div>

                {bodyIndices.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-[#16132B]">
                      Sample values for Meta review
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {bodyIndices.map((idx, pos) => (
                        <input
                          key={idx}
                          type="text"
                          placeholder={`Sample for {{${idx}}}`}
                          value={createForm.bodyExamples[pos] ?? ""}
                          onChange={(e) =>
                            setCreateForm((prev) => {
                              const next = [...prev.bodyExamples];
                              next[pos] = e.target.value;
                              return { ...prev, bodyExamples: next };
                            })
                          }
                          className="min-h-[34px] rounded-md border border-[#C6C0DE] px-2.5 text-xs"
                        />
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-[#16132B]">
                    Footer (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={60}
                    placeholder="Reply STOP to opt out"
                    value={createForm.footerText ?? ""}
                    onChange={(e) =>
                      setCreateForm((prev) => ({ ...prev, footerText: e.target.value }))
                    }
                    className="mt-1 w-full min-h-[36px] rounded-md border border-[#C6C0DE] px-3 text-xs"
                  />
                </div>

                <div className="space-y-2 border-t border-[#E5E2F5] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#16132B]">
                      Buttons ({createForm.buttons.length}/3)
                    </span>
                    {createForm.buttons.length < 3 && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setCreateForm((prev) => ({
                              ...prev,
                              buttons: [
                                ...prev.buttons,
                                {
                                  type: "URL",
                                  text: "View Receipt",
                                  url: "https://selliboo.com.ng/doc/{{1}}",
                                  exampleUrl: "https://selliboo.com.ng/doc/sample",
                                },
                              ],
                            }))
                          }
                          className="text-xs font-semibold text-[#6039F5] hover:underline"
                        >
                          + URL button
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setCreateForm((prev) => ({
                              ...prev,
                              buttons: [
                                ...prev.buttons,
                                { type: "QUICK_REPLY", text: "Need Help" },
                              ],
                            }))
                          }
                          className="text-xs font-semibold text-[#6039F5] hover:underline"
                        >
                          + Quick reply
                        </button>
                      </div>
                    )}
                  </div>
                  {createForm.buttons.map((btn, idx) => (
                    <div
                      key={idx}
                      className="rounded-md border border-[#E5E2F5] bg-[#F7F6FC] p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[#524E6E]">{btn.type}</span>
                        <button
                          type="button"
                          aria-label="Remove button"
                          onClick={() =>
                            setCreateForm((prev) => ({
                              ...prev,
                              buttons: prev.buttons.filter((_, i) => i !== idx),
                            }))
                          }
                          className="text-[#B42318]"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <input
                        type="text"
                        maxLength={25}
                        placeholder="Button label"
                        value={btn.text}
                        onChange={(e) =>
                          setCreateForm((prev) => ({
                            ...prev,
                            buttons: prev.buttons.map((b, i) =>
                              i === idx ? { ...b, text: e.target.value } : b,
                            ),
                          }))
                        }
                        className="w-full min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                      />
                      {btn.type === "URL" && (
                        <>
                          <input
                            type="text"
                            placeholder="https://selliboo.com.ng/doc/{{1}}"
                            value={btn.url ?? ""}
                            onChange={(e) =>
                              setCreateForm((prev) => ({
                                ...prev,
                                buttons: prev.buttons.map((b, i) =>
                                  i === idx ? { ...b, url: e.target.value } : b,
                                ),
                              }))
                            }
                            className="w-full min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                          />
                          {extractPlaceholderIndices(btn.url).length > 0 && (
                            <input
                              type="text"
                              placeholder="Sample full URL for Meta review"
                              value={btn.exampleUrl ?? ""}
                              onChange={(e) =>
                                setCreateForm((prev) => ({
                                  ...prev,
                                  buttons: prev.buttons.map((b, i) =>
                                    i === idx ? { ...b, exampleUrl: e.target.value } : b,
                                  ),
                                }))
                              }
                              className="w-full min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs"
                            />
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Live preview */}
              <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3">
                <div className="flex items-center justify-between text-xs text-[#524E6E]">
                  <span className="font-semibold text-[#16132B]">Live Meta review preview</span>
                  <span className="font-mono">{createForm.language}</span>
                </div>
                <div className="rounded-lg border border-[#E5E2F5] bg-white p-3.5 text-sm text-[#16132B] space-y-2">
                  {createPreview.header && <p className="font-bold">{createPreview.header}</p>}
                  <p className="whitespace-pre-wrap leading-relaxed">{createPreview.body}</p>
                  {createPreview.footer && (
                    <p className="text-xs text-[#524E6E]">{createPreview.footer}</p>
                  )}
                  {createPreview.buttons.length > 0 && (
                    <div className="border-t border-[#E5E2F5] pt-2 space-y-1.5">
                      {createPreview.buttons.map((b, idx) => (
                        <div
                          key={`${b.text}-${idx}`}
                          className="rounded-md border border-[#E5E2F5] px-2.5 py-1.5 text-center text-xs font-semibold text-[#4C26DC]"
                        >
                          {b.text}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 border-t border-[#E5E2F5] px-5 py-3.5">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingCreate}
                onClick={() => void handleSubmitMetaTemplate()}
                className="min-h-[40px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {submittingCreate ? "Submitting to Meta…" : "Submit to Meta"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Test Template Dispatch Modal */}
      {testTemplate && (
        <WhatsAppTemplateSendModal
          open={Boolean(testTemplate)}
          onClose={() => setTestTemplate(null)}
          contextSource="settings"
          contextPurpose={testTemplate.category === "MARKETING" ? "follow_up" : "general"}
          customerName="Test Recipient"
          recipientPhone=""
          initialTemplateId={testTemplate.id}
          onSent={() => {
            void qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
            onToast("WhatsApp template sent and logged.");
          }}
        />
      )}
    </div>
  );
}
