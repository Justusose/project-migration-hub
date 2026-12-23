import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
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
  Sparkles,
  Trash2,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import {
  createMetaWhatsAppTemplate,
  deleteMetaWhatsAppTemplateClient,
  fetchWhatsAppConsents,
  fetchWhatsAppDispatches,
  provisionStarterMetaTemplatesClient,
  saveTemplatePreferencesClient,
  saveWhatsAppConsent,
  syncWhatsAppTemplates,
  type ProvisionStarterChannelClientResult,
} from "@/lib/storefront-sync";
import {
  autoFixTemplateBody,
  bumpTemplateVersionName,
  computeStarterPackReadiness,
  explainMetaTemplateRejection,
  findStarterTemplateByName,
  formatVersionSuffixLabel,
  lintMetaTemplateDraft,
  type MetaTemplateTriggerKey,
} from "@/lib/meta-template-assistant";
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
  initialAutoSubmit = true,
  onSaved,
  onToast,
}: {
  initialTemplates: WhatsAppTemplateItem[];
  initialDispatches?: WhatsAppTemplateDispatchRecord[] | undefined;
  initialAutoSubmit?: boolean | undefined;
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
  const [provisioning, setProvisioning] = useState(false);
  const [provisioningKey, setProvisioningKey] = useState<MetaTemplateTriggerKey | "all" | null>(
    null,
  );
  const [provisionErrors, setProvisionErrors] = useState<
    ProvisionStarterChannelClientResult["failed"]
  >([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [autoSubmit, setAutoSubmit] = useState(initialAutoSubmit);
  const [savingAutoSubmit, setSavingAutoSubmit] = useState(false);
  const [permissionNotice, setPermissionNotice] =
    useState<ProvisionStarterChannelClientResult["permissionIssue"]>();

  useEffect(() => {
    setAutoSubmit(initialAutoSubmit);
  }, [initialAutoSubmit]);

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

  const starterReadiness = useMemo(
    () =>
      computeStarterPackReadiness({
        channel: "whatsapp",
        existing: templates.map((t) => ({
          id: t.id,
          name: t.name,
          status: t.status,
          rejectionReason: t.rejectionReason,
          metaTemplateId: t.metaTemplateId,
        })),
      }),
    [templates],
  );

  const createLint = useMemo(
    () =>
      lintMetaTemplateDraft({
        platform: "whatsapp",
        name: createForm.name,
        category: createForm.category,
        bodyText: createForm.bodyText,
        exampleValues: bodyIndices.map((_, i) => createForm.bodyExamples[i] ?? ""),
        headerText: createForm.headerFormat === "TEXT" ? createForm.headerText : undefined,
        footerText: createForm.footerText,
        buttons: createForm.buttons,
      }),
    [createForm, bodyIndices],
  );

  const hasMechanicalBodyFix = useMemo(
    () =>
      createLint.issues.some(
        (i) =>
          i.code === "leading_variable" ||
          i.code === "trailing_variable" ||
          i.code === "adjacent_variables",
      ),
    [createLint],
  );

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
      setPermissionNotice(undefined);
      setProvisionErrors([]);
      await qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
      onToast(res.message || "WhatsApp templates synced from WABA.");
    } finally {
      setSyncing(false);
    }
  }

  async function handleProvisionStarterPack(opts?: {
    templateKeys?: MetaTemplateTriggerKey[];
    retryRejected?: boolean;
  }) {
    setProvisioning(true);
    setProvisioningKey(opts?.templateKeys?.length === 1 ? (opts.templateKeys[0] ?? "all") : "all");
    setProvisionErrors([]);
    try {
      const res = await provisionStarterMetaTemplatesClient({
        channels: ["whatsapp"],
        ...opts,
      });
      if (res.error) {
        onToast(res.error);
        setProvisionErrors([
          {
            key: opts?.templateKeys?.[0] ?? "customer_checkin",
            name: opts?.templateKeys?.[0] ?? "starter_pack",
            error: res.error,
            guidance: explainMetaTemplateRejection(res.error),
          },
        ]);
        return;
      }
      const waResult = res.channels?.whatsapp;
      if (waResult?.whatsappTemplates) {
        setTemplates(waResult.whatsappTemplates);
      }
      setPermissionNotice(waResult?.permissionIssue);
      setProvisionErrors(waResult?.failed ?? []);
      await qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
      if (waResult?.permissionIssue) {
        onToast("Reconnect WhatsApp in Settings → Channels to grant template permissions.");
      } else if (waResult?.failed && waResult.failed.length > 0) {
        onToast(
          waResult.failed[0]?.error ||
            res.summary ||
            "Some starter templates could not be submitted to Meta.",
        );
      } else {
        onToast(res.summary || "Starter templates synced and submitted for Meta review.");
      }
    } finally {
      setProvisioning(false);
      setProvisioningKey(null);
    }
  }

  async function handleDeleteTemplate(tpl: WhatsAppTemplateItem) {
    setDeletingId(tpl.id);
    try {
      const res = await deleteMetaWhatsAppTemplateClient({ id: tpl.id });
      if (!res.ok) {
        if (res.code === "meta_permission_missing" && res.error) {
          setPermissionNotice({
            message: res.error,
            reconnectUrl: "/settings?tab=channels",
            guidance: explainMetaTemplateRejection(res.error),
          });
        }
        onToast(res.error || `Could not delete "${tpl.name}".`);
        return;
      }
      if (res.templates) {
        setTemplates(res.templates);
      } else {
        setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
      }
      setConfirmDeleteId(null);
      await qc.invalidateQueries({ queryKey: ["whatsappDispatches"] });
      onToast(
        res.message ||
          (res.deletedFromMeta
            ? `Deleted "${tpl.name}" from Meta and Selliboo.`
            : `Removed "${tpl.name}" from Selliboo.`),
      );
    } finally {
      setDeletingId(null);
    }
  }

  async function handleToggleAutoSubmit(nextVal: boolean) {
    setAutoSubmit(nextVal);
    setSavingAutoSubmit(true);
    try {
      const res = await saveTemplatePreferencesClient(nextVal);
      if (!res.ok) {
        setAutoSubmit(!nextVal);
        onToast(res.error || "Could not update auto-submit preference.");
        return;
      }
      if (res.settings) onSaved(res.settings);
      onToast(
        nextVal
          ? "Recommended starter templates will auto-submit when channels connect."
          : "Auto-submit paused — you can submit templates manually anytime.",
      );
    } finally {
      setSavingAutoSubmit(false);
    }
  }

  function openResubmitEditor(
    tpl: WhatsAppTemplateItem,
    categoryOverride?: WhatsAppTemplateCategory,
  ) {
    const nextCategory = categoryOverride ?? tpl.category;
    const guide = explainMetaTemplateRejection(tpl.rejectionReason);
    const matchedStarter = findStarterTemplateByName(tpl.name);
    const useStrictUtilityCopy =
      nextCategory === "UTILITY" &&
      matchedStarter &&
      (guide.code === "INCORRECT_CATEGORY" ||
        guide.code === "TAG_CONTENT_MISMATCH" ||
        guide.code === "META_REVIEW_FEEDBACK");

    const fixedBody = useStrictUtilityCopy
      ? matchedStarter.strictBodyText
      : autoFixTemplateBody(tpl.body);
    const idxs = extractPlaceholderIndices(fixedBody);
    const existingExamples = useStrictUtilityCopy
      ? [...matchedStarter.strictExampleValues]
      : (tpl.components?.body?.exampleValues ?? []);

    setCreateForm({
      name: bumpTemplateVersionName(tpl.name),
      category: nextCategory,
      language: tpl.language || "en",
      headerFormat: tpl.components?.header?.format === "TEXT" ? "TEXT" : "NONE",
      headerText: tpl.components?.header?.text ?? "",
      headerExample: tpl.components?.header?.example ?? "",
      bodyText: fixedBody,
      bodyExamples: idxs.map((idx, pos) => existingExamples[pos] || `Sample ${idx}`),
      footerText: useStrictUtilityCopy ? "" : (tpl.components?.footer?.text ?? ""),
      buttons: (tpl.components?.buttons ?? []).map((b) => ({ ...b })),
    });
    setCreateOpen(true);
  }

  async function handleSubmitMetaTemplate() {
    if (!createLint.canSubmit) {
      onToast(createLint.issues.find((i) => i.severity === "error")?.message || "Fix template issues first.");
      return;
    }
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
          <div className="space-y-5">
            {/* Starter Pack Readiness Card */}
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Sparkles size={15} className="text-[#6039F5]" aria-hidden="true" />
                    <h3 className="text-sm font-bold text-[#16132B]">
                      Recommended starter pack
                    </h3>
                  </div>
                  <p className="text-xs text-[#524E6E] tabular-nums">
                    <span className="font-semibold text-[#15803D]">
                      {starterReadiness.approvedCount}/{starterReadiness.total} approved
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span className="text-[#92400E]">{starterReadiness.pendingCount} pending</span>
                    <span aria-hidden="true"> · </span>
                    <span className="text-[#B42318]">
                      {starterReadiness.needsFixCount} needs fix
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>{starterReadiness.missingCount} missing</span>
                  </p>
                  <p className="text-xs text-[#524E6E]">
                    Pre-checked Utility &amp; Marketing wording designed for Meta approval. Meta
                    itself performs the final review (typically minutes to 24 hours).
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={provisioning}
                    onClick={() => void handleProvisionStarterPack()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>
                      {provisioning
                        ? "Submitting to Meta…"
                        : starterReadiness.missingCount > 0
                          ? `Submit ${starterReadiness.missingCount} missing`
                          : "Sync & check pack"}
                    </span>
                  </button>
                </div>
              </div>

              {permissionNotice && (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#B42318] space-y-2">
                  <p className="font-semibold">{permissionNotice.guidance.headline}</p>
                  <p className="text-[#7F1D1D]">{permissionNotice.guidance.explanation}</p>
                  <div className="flex flex-wrap items-center gap-3 pt-0.5">
                    <Link
                      to="/settings"
                      search={{ tab: "channels" }}
                      className="inline-flex min-h-[36px] items-center rounded-lg border border-[#B42318] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF2F2]"
                    >
                      Reconnect WhatsApp
                    </Link>
                    <span className="text-[11px] text-[#7F1D1D]">
                      Requires <span className="font-mono">whatsapp_business_management</span>
                    </span>
                  </div>
                </div>
              )}

              {provisionErrors.length > 0 && !permissionNotice && (
                <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-semibold text-[#B42318]">
                      <AlertTriangle size={13} aria-hidden="true" />
                      <span>
                        {provisionErrors.length === 1
                          ? "Could not submit template to Meta"
                          : `Could not submit ${provisionErrors.length} templates to Meta`}
                      </span>
                    </p>
                    <button
                      type="button"
                      onClick={() => setProvisionErrors([])}
                      aria-label="Dismiss submission error"
                      className="text-[#991B1B] hover:text-[#7F1D1D]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <div className="space-y-2">
                    {provisionErrors.map((errItem) => (
                      <div
                        key={`${errItem.key}-${errItem.name}`}
                        className="rounded-md border border-[#FECACA] bg-white p-2.5 space-y-1"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[11px] font-semibold text-[#16132B]">
                            {errItem.name}
                          </span>
                          <span aria-hidden="true" className="text-[#948FB3]">
                            ·
                          </span>
                          <span className="font-semibold text-[#B42318]">
                            {errItem.guidance.headline}
                          </span>
                        </div>
                        <p className="text-[#7F1D1D]">{errItem.error}</p>
                        {errItem.guidance.requiresReconnect && (
                          <Link
                            to="/settings"
                            search={{ tab: "channels" }}
                            className="inline-flex min-h-[34px] items-center rounded-md border border-[#B42318] bg-white px-2.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF2F2]"
                          >
                            Reconnect WhatsApp
                          </Link>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="divide-y divide-[#E5E2F5] rounded-lg border border-[#E5E2F5] bg-white">
                {starterReadiness.rows.map((row) => {
                  const statusText =
                    row.state === "approved"
                      ? "Approved"
                      : row.state === "pending"
                        ? "Pending Meta review"
                        : row.state === "rejected" || row.state === "paused"
                          ? "Needs fix"
                          : "Not submitted";
                  const statusClass =
                    row.state === "approved"
                      ? "text-[#15803D]"
                      : row.state === "pending"
                        ? "text-[#92400E]"
                        : row.state === "rejected" || row.state === "paused"
                          ? "text-[#B42318]"
                          : "text-[#524E6E]";
                  const isSubmittingRow =
                    provisioning &&
                    (provisioningKey === row.definition.key ||
                      (provisioningKey === "all" && row.state === "missing"));
                  return (
                    <div
                      key={row.definition.key}
                      className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-[#16132B]">
                            {row.definition.label}
                          </span>
                          <span aria-hidden="true" className="text-[#948FB3]">
                            ·
                          </span>
                          <span className="font-mono text-[11px] text-[#524E6E]">
                            {row.matchedName || row.definition.name}
                          </span>
                          <span aria-hidden="true" className="text-[#948FB3]">
                            ·
                          </span>
                          <span className="text-[11px] font-medium text-[#524E6E]">
                            {row.definition.category === "MARKETING" ? "Marketing" : "Utility"}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[#524E6E]">
                          {row.definition.description}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className={`text-xs font-semibold whitespace-nowrap ${statusClass}`}>
                          {statusText}
                        </span>
                        {row.state === "missing" && (
                          <button
                            type="button"
                            disabled={provisioning}
                            onClick={() =>
                              void handleProvisionStarterPack({
                                templateKeys: [row.definition.key],
                              })
                            }
                            className="min-h-[34px] rounded-md border border-[#6039F5] bg-white px-2.5 text-xs font-semibold text-[#6039F5] transition-colors duration-150 hover:bg-[#F2EEFE] disabled:opacity-60 whitespace-nowrap"
                          >
                            {isSubmittingRow ? "Submitting…" : "Submit"}
                          </button>
                        )}
                        {(row.state === "rejected" || row.state === "paused") && (
                          <button
                            type="button"
                            disabled={provisioning}
                            onClick={() =>
                              void handleProvisionStarterPack({
                                templateKeys: [row.definition.key],
                                retryRejected: true,
                              })
                            }
                            className="min-h-[34px] rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap"
                          >
                            {isSubmittingRow
                              ? "Resubmitting…"
                              : `Resubmit ${formatVersionSuffixLabel(row.matchedName || row.definition.name)}`}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-3 pt-1 text-xs text-[#28234A]">
                <span>Auto-submit recommended templates when WhatsApp or Facebook connects</span>
                <input
                  type="checkbox"
                  checked={autoSubmit}
                  disabled={savingAutoSubmit}
                  onChange={(e) => void handleToggleAutoSubmit(e.target.checked)}
                  className="h-4 w-4 accent-[#6039F5]"
                />
              </label>
            </div>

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

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                        {confirmDeleteId === tpl.id ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === tpl.id}
                              aria-label={`Confirm deleting ${tpl.name}`}
                              onClick={() => void handleDeleteTemplate(tpl)}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-[#B42318] px-3 text-xs font-semibold text-white transition-colors duration-150 hover:bg-[#912018] disabled:opacity-60 whitespace-nowrap shrink-0"
                            >
                              <Trash2 size={12} aria-hidden="true" />
                              <span>{deletingId === tpl.id ? "Deleting…" : "Confirm delete"}</span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === tpl.id}
                              onClick={() => setConfirmDeleteId(null)}
                              className="inline-flex min-h-[34px] items-center rounded-md border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap shrink-0"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            aria-label={`Delete template ${tpl.name}`}
                            title="Delete from Meta and Selliboo"
                            onClick={() => setConfirmDeleteId(tpl.id)}
                            className={`inline-flex min-h-[34px] items-center gap-1 rounded-md border px-2.5 text-xs font-semibold transition-colors duration-150 whitespace-nowrap shrink-0 ${
                              tpl.status === "rejected" ||
                              tpl.status === "paused" ||
                              tpl.status === "disabled"
                                ? "border-[#FECACA] bg-white text-[#B42318] hover:bg-[#FEF2F2]"
                                : "border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#B42318]"
                            }`}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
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

                    {(tpl.rejectionReason || tpl.status === "rejected" || tpl.status === "paused") && (() => {
                      const guide = explainMetaTemplateRejection(tpl.rejectionReason);
                      const isCategoryIssue =
                        guide.code === "INCORRECT_CATEGORY" ||
                        guide.code === "TAG_CONTENT_MISMATCH" ||
                        guide.code === "META_REVIEW_FEEDBACK";
                      return (
                        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs space-y-2">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="flex items-center gap-1.5 font-semibold text-[#B42318]">
                                <AlertTriangle size={13} aria-hidden="true" />
                                <span>{guide.headline}</span>
                              </p>
                              <p className="text-[#7F1D1D]">{guide.explanation}</p>
                              {tpl.rejectionReason && (
                                <p className="text-[11px] font-mono text-[#991B1B]">
                                  Meta code: {tpl.rejectionReason}
                                </p>
                              )}
                            </div>
                            <div className="flex shrink-0 flex-wrap gap-2">
                              {guide.requiresReconnect ? (
                                <Link
                                  to="/settings"
                                  search={{ tab: "channels" }}
                                  className="inline-flex min-h-[34px] items-center rounded-md border border-[#B42318] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF2F2]"
                                >
                                  Reconnect WhatsApp
                                </Link>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openResubmitEditor(tpl)}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-3 font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                                  >
                                    <Wrench size={12} aria-hidden="true" />
                                    <span>Edit &amp; resubmit</span>
                                  </button>
                                  {isCategoryIssue && tpl.category === "UTILITY" && (
                                    <button
                                      type="button"
                                      onClick={() => openResubmitEditor(tpl, "MARKETING")}
                                      className="inline-flex min-h-[34px] items-center rounded-md border border-[#FECACA] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF2F2]"
                                    >
                                      Edit as Marketing
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                          {guide.fixes.length > 0 && (
                            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[#7F1D1D]">
                              {guide.fixes.map((fix) => (
                                <li key={fix}>{fix}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}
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

              {/* Right: Live preview + Compliance Linter */}
              <div className="flex flex-col gap-3">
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

                {/* Pre-submit Compliance Check */}
                <div
                  className={`rounded-lg border p-3.5 text-xs space-y-2 ${
                    createLint.errorCount > 0
                      ? "border-[#FECACA] bg-[#FEF2F2]"
                      : createLint.warningCount > 0
                        ? "border-[#FDE68A] bg-[#FFFBEB]"
                        : "border-[#BBF7D0] bg-[#F0FDF4]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`font-semibold ${
                        createLint.errorCount > 0
                          ? "text-[#B42318]"
                          : createLint.warningCount > 0
                            ? "text-[#92400E]"
                            : "text-[#15803D]"
                      }`}
                    >
                      {createLint.errorCount > 0
                        ? `${createLint.errorCount} issue${createLint.errorCount === 1 ? "" : "s"} to fix before submitting`
                        : createLint.warningCount > 0
                          ? `${createLint.warningCount} review warning${createLint.warningCount === 1 ? "" : "s"}`
                          : "Ready for Meta review"}
                    </span>
                    {hasMechanicalBodyFix && (
                      <button
                        type="button"
                        onClick={() =>
                          setCreateForm((prev) => ({
                            ...prev,
                            bodyText: autoFixTemplateBody(prev.bodyText),
                          }))
                        }
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-2.5 font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                      >
                        <Wrench size={12} aria-hidden="true" />
                        <span>Auto-fix formatting</span>
                      </button>
                    )}
                  </div>
                  {createLint.issues.length > 0 && (
                    <ul className="space-y-1.5">
                      {createLint.issues.map((issue, idx) => (
                        <li
                          key={`${issue.code}-${idx}`}
                          className={
                            issue.severity === "error" ? "text-[#7F1D1D]" : "text-[#78350F]"
                          }
                        >
                          <span className="font-semibold">{issue.message}</span>{" "}
                          <span>{issue.suggestion}</span>
                        </li>
                      ))}
                    </ul>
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
                disabled={submittingCreate || !createLint.canSubmit}
                onClick={() => void handleSubmitMetaTemplate()}
                className="min-h-[40px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[#4C26DC] disabled:opacity-50"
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
