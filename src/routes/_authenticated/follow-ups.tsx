import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  Moon,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { AppShell, Empty, naira } from "@/components/app-shell";
import { SchedulerPanel } from "@/components/scheduler-panel";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import type { WhatsAppTemplateItem } from "@/lib/storefront-types";
import {
  buildTemplateVariableDefaults,
  extractWhatsAppTemplateVariables,
  renderWhatsAppTemplatePreview,
} from "@/lib/whatsapp-templates";
import {
  FOLLOW_UP_CATEGORY_META,
  type FollowUpRule,
  type FollowUpRuleAttribution,
  type FollowUpRuleCategory,
  type FollowUpSchedulePolicy,
  type FollowUpTargetSegment,
  type FollowUpTemplateSample,
} from "@/lib/customers-followups";
import {
  bulkSendFollowUpDrafts,
  createFollowUpDraft,
  deleteFollowUpDraft,
  deleteFollowUpRule,
  fetchFollowUpsWorkspace,
  loadStarterFollowUpSamples,
  runFollowUpRule,
  saveFollowUpPolicy,
  saveFollowUpRule,
  sendFollowUpDraft,
  updateFollowUpDraft,
  type FollowUpCustomerSummary,
  type HydratedFollowUpDraft,
} from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/follow-ups")({
  validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
    ...(typeof search["tab"] === "string" ? { tab: search["tab"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Follow-ups · selliboo" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      {
        name: "description",
        content:
          "Automated-but-approved nurturing: starter rules, editable draft queue, templates, frequency caps, opt-out protection, and reply & repeat-order results.",
      },
      { property: "og:title", content: "Follow-ups · selliboo" },
      {
        property: "og:description",
        content:
          "Automated-but-approved nurturing: starter rules, editable draft queue, templates, frequency caps, opt-out protection, and reply & repeat-order results.",
      },
    ],
  }),
  component: FollowUpsPage,
});

type MainTab = "queue" | "rules" | "templates";
type QueueFilter = "pending" | "draft" | "scheduled" | "sent" | "blocked";

const TEMPLATE_TOKENS = [
  "{{first_name}}",
  "{{order_number}}",
  "{{amount}}",
  "{{items}}",
  "{{shop_name}}",
];

function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toLocalDateTimeInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function providerLabel(provider?: string): string {
  switch (provider) {
    case "whatsapp_cloud":
      return "WhatsApp Cloud API";
    case "whatsapp_link":
      return "WhatsApp Link";
    case "instagram_api":
      return "Instagram API";
    case "facebook_api":
      return "Facebook Messenger API";
    default:
      return "Manual";
  }
}

function FollowUpsPage() {
  const searchParams = Route.useSearch();
  const qc = useQueryClient();

  const initialTab: MainTab =
    searchParams.tab === "rules" || searchParams.tab === "templates" ? searchParams.tab : "queue";

  const [mainTab, setMainTab] = useState<MainTab>(initialTab);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([]);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [ruleModalTarget, setRuleModalTarget] = useState<FollowUpRule | "new" | null>(null);
  const [ruleModalSeedTemplate, setRuleModalSeedTemplate] = useState<FollowUpTemplateSample | null>(
    null,
  );
  const [newDraftOpen, setNewDraftOpen] = useState(false);
  const [newDraftSeedTemplate, setNewDraftSeedTemplate] = useState<FollowUpTemplateSample | null>(
    null,
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [waConfirmModal, setWaConfirmModal] = useState<{
    draftId: string;
    customerName: string;
    whatsappUrl: string;
    message: string;
  } | null>(null);
  const [bulkWaLinks, setBulkWaLinks] = useState<
    Array<{ id: string; customerName: string; whatsappUrl: string }>
  >([]);
  const [waTemplateDraftTarget, setWaTemplateDraftTarget] = useState<HydratedFollowUpDraft | null>(
    null,
  );
  const [toast, setToast] = useState("");
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3800);
  };

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["followUpsWorkspace"],
    queryFn: fetchFollowUpsWorkspace,
    refetchInterval: 25000,
  });

  const rules = useMemo(() => workspace?.rules ?? [], [workspace?.rules]);
  const drafts = useMemo(() => workspace?.drafts ?? [], [workspace?.drafts]);
  const ruleStats = useMemo(() => workspace?.ruleStats ?? [], [workspace?.ruleStats]);
  const customers = useMemo(() => workspace?.customers ?? [], [workspace?.customers]);
  const starterTemplates = useMemo(
    () => workspace?.starterTemplates ?? [],
    [workspace?.starterTemplates],
  );
  const whatsappTemplates = useMemo(
    () => workspace?.whatsappTemplates ?? [],
    [workspace?.whatsappTemplates],
  );
  const policy: FollowUpSchedulePolicy = useMemo(
    () =>
      workspace?.policy ?? {
        globalCooldownDays: 3,
        maxMessagesPer30Days: 4,
        respectQuietHours: true,
        quietHoursStart: "21:00",
        quietHoursEnd: "08:00",
        appendOptOutFooter: true,
      },
    [workspace?.policy],
  );

  const statsByRule = useMemo(() => {
    const map = new Map<string, FollowUpRuleAttribution>();
    for (const s of ruleStats) map.set(s.ruleId, s);
    return map;
  }, [ruleStats]);

  const queueCounts = useMemo(() => {
    const counts: Record<QueueFilter, number> = {
      pending: 0,
      draft: 0,
      scheduled: 0,
      sent: 0,
      blocked: 0,
    };
    for (const d of drafts) {
      if (d.status === "draft") {
        counts.draft++;
        counts.pending++;
      } else if (d.status === "scheduled") {
        counts.scheduled++;
        counts.pending++;
      } else if (d.status === "sent") {
        counts.sent++;
      } else {
        counts.blocked++;
      }
    }
    return counts;
  }, [drafts]);

  const visibleDrafts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return drafts.filter((d) => {
      if (queueFilter === "pending" && d.status !== "draft" && d.status !== "scheduled") {
        return false;
      }
      if (queueFilter === "draft" && d.status !== "draft") return false;
      if (queueFilter === "scheduled" && d.status !== "scheduled") return false;
      if (queueFilter === "sent" && d.status !== "sent") return false;
      if (queueFilter === "blocked" && d.status !== "skipped_opt_out" && d.status !== "dismissed") {
        return false;
      }
      if (channelFilter !== "all" && d.channel !== channelFilter) return false;
      if (categoryFilter !== "all" && d.category !== categoryFilter) return false;
      if (q) {
        const hay = [
          d.customerName,
          d.customerPhone,
          d.ruleName,
          d.message,
          d.orderNumber ? `#${d.orderNumber}` : "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [drafts, queueFilter, searchQuery, channelFilter, categoryFilter]);

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rules.filter((r) => {
      if (channelFilter !== "all" && r.channel !== "auto" && r.channel !== channelFilter) {
        return false;
      }
      if (categoryFilter !== "all" && r.category !== categoryFilter) return false;
      if (q) {
        const hay = [r.name, r.triggerLabel, r.templateBody, r.targetSegment]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rules, searchQuery, channelFilter, categoryFilter]);

  const activeFilterCount = (channelFilter !== "all" ? 1 : 0) + (categoryFilter !== "all" ? 1 : 0);

  const kpis = useMemo(() => {
    const pendingCount = drafts.filter(
      (d) => d.status === "draft" || d.status === "scheduled",
    ).length;
    const sentCount = drafts.filter((d) => d.status === "sent").length;
    const apiSentCount = drafts.filter(
      (d) =>
        d.status === "sent" &&
        (d.providerUsed === "whatsapp_cloud" ||
          d.providerUsed === "instagram_api" ||
          d.providerUsed === "facebook_api"),
    ).length;
    const totalReplies = ruleStats.reduce((s, r) => s + r.repliesCount, 0);
    const totalRepeatOrders = ruleStats.reduce((s, r) => s + r.repeatOrdersCount, 0);
    const totalRecoveredRevenue = ruleStats.reduce((s, r) => s + r.recoveredRevenue, 0);
    const ruleSentTotal = ruleStats.reduce((s, r) => s + r.sentCount, 0);
    const replyRate = ruleSentTotal > 0 ? Math.round((totalReplies / ruleSentTotal) * 100) : 0;

    return {
      pendingCount,
      sentCount,
      apiSentCount,
      totalReplies,
      replyRate,
      totalRepeatOrders,
      totalRecoveredRevenue,
    };
  }, [drafts, ruleStats]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (moreMenuOpen) setMoreMenuOpen(false);
        else if (waConfirmModal) setWaConfirmModal(null);
        else if (bulkWaLinks.length > 0) setBulkWaLinks([]);
        else if (ruleModalTarget) setRuleModalTarget(null);
        else if (newDraftOpen) setNewDraftOpen(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [moreMenuOpen, waConfirmModal, bulkWaLinks.length, ruleModalTarget, newDraftOpen]);

  const refreshWorkspace = async () => {
    await qc.invalidateQueries({ queryKey: ["followUpsWorkspace"] });
  };

  const handleRunAllEnabledRules = async () => {
    const enabled = rules.filter((r) => r.enabled);
    if (enabled.length === 0) {
      showToast("Enable at least one follow-up rule first.");
      return;
    }
    setBusyAction("run-all");
    let created = 0;
    let skippedOptOut = 0;
    let skippedCap = 0;
    for (const r of enabled) {
      const res = await runFollowUpRule(r.id);
      created += res.createdCount ?? 0;
      skippedOptOut += res.skippedOptOut ?? 0;
      skippedCap += res.skippedFrequencyCap ?? 0;
    }
    setBusyAction(null);
    await refreshWorkspace();
    setMainTab("queue");
    setQueueFilter("pending");
    showToast(
      `Rules checked: ${created} draft${created === 1 ? "" : "s"} queued · ${skippedOptOut} opt-out skipped · ${skippedCap} frequency-capped.`,
    );
  };

  const handleRunSingleRule = async (rule: FollowUpRule) => {
    setBusyAction(`run:${rule.id}`);
    const res = await runFollowUpRule(rule.id);
    setBusyAction(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await refreshWorkspace();
    showToast(
      `${rule.name}: ${res.createdCount ?? 0} queued (${res.skippedOptOut ?? 0} opt-out, ${res.skippedFrequencyCap ?? 0} capped, ${res.skippedAlreadyQueued ?? 0} already in queue).`,
    );
  };

  const handleToggleRuleEnabled = async (rule: FollowUpRule) => {
    setBusyAction(`toggle:${rule.id}`);
    const res = await saveFollowUpRule({
      id: rule.id,
      name: rule.name,
      category: rule.category,
      enabled: !rule.enabled,
      triggerLabel: rule.triggerLabel,
      delayValue: rule.delayValue,
      delayUnit: rule.delayUnit,
      targetSegment: rule.targetSegment,
      channel: rule.channel,
      templateBody: rule.templateBody,
      attachPaystackLink: rule.attachPaystackLink,
      cooldownDays: rule.cooldownDays,
      maxSendsPerCustomer: rule.maxSendsPerCustomer,
    });
    setBusyAction(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await refreshWorkspace();
    showToast(`${rule.name} ${!rule.enabled ? "enabled" : "paused"}.`);
  };

  const handleDeleteRule = async (rule: FollowUpRule) => {
    setBusyAction(`del-rule:${rule.id}`);
    const res = await deleteFollowUpRule(rule.id);
    setBusyAction(null);
    if (!res.ok) {
      showToast(res.error || "Could not delete rule.");
      return;
    }
    await refreshWorkspace();
    showToast(`Removed rule "${rule.name}".`);
  };

  const handleLoadSampleDrafts = async () => {
    setBusyAction("load-samples");
    const res = await loadStarterFollowUpSamples();
    setBusyAction(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await refreshWorkspace();
    setMainTab("queue");
    setQueueFilter("pending");
    showToast("Loaded the 5 editable starter sample drafts into your approval queue.");
  };

  const handleBulkApproveSend = async () => {
    if (selectedDraftIds.length === 0) return;
    setBusyAction("bulk-send");
    const res = await bulkSendFollowUpDrafts(selectedDraftIds);
    setBusyAction(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    setSelectedDraftIds([]);
    await refreshWorkspace();
    if (res.whatsappLinks && res.whatsappLinks.length > 0) {
      setBulkWaLinks(res.whatsappLinks);
    }
    showToast(
      `Sent ${res.sentApiCount ?? 0} via API · ${res.linkPendingCount ?? 0} ready via WhatsApp link · ${res.skippedOptOut ?? 0} opt-out skipped · ${res.skippedCap ?? 0} capped.`,
    );
  };

  const handleConfirmWaLinkSent = async (draftId: string, customerName: string) => {
    setBusyAction(`confirm:${draftId}`);
    const res = await sendFollowUpDraft(draftId, { confirmLinkSent: true, bypassCap: true });
    setBusyAction(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    setWaConfirmModal(null);
    setBulkWaLinks((prev) => prev.filter((item) => item.id !== draftId));
    await refreshWorkspace();
    showToast(`Marked follow-up to ${customerName} as sent and logged to Inbox.`);
  };

  const toggleSelectDraft = (id: string) => {
    setSelectedDraftIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <AppShell
      title="Follow-ups"
      intro="Review automated drafts before sending, enforce frequency caps and opt-outs, and track replies and repeat orders."
      headerAction={
        <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
          {/* Desktop actions */}
          <div className="hidden md:flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                size={14}
                className={isFetching ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>Sync</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRunAllEnabledRules()}
              disabled={busyAction === "run-all"}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <Zap size={14} aria-hidden="true" />
              <span>{busyAction === "run-all" ? "Checking..." : "Run rules"}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRuleModalSeedTemplate(null);
                setRuleModalTarget("new");
              }}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus size={14} aria-hidden="true" />
              <span>New rule</span>
            </button>
          </div>

          {/* Mobile compact Options dropdown */}
          <div className="relative md:hidden" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setMoreMenuOpen((o) => !o)}
              aria-expanded={moreMenuOpen}
              aria-label="Follow-up options"
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <MoreHorizontal size={16} aria-hidden="true" />
              <span>Options</span>
            </button>
            {moreMenuOpen && (
              <div className="absolute left-0 top-full z-30 mt-1.5 w-60 rounded-xl border border-[#E5E2F5] bg-white p-1.5 shadow-xl">
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleRunAllEnabledRules();
                  }}
                  disabled={busyAction === "run-all"}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Zap size={15} className="text-[#6039F5]" aria-hidden="true" />
                  <span>{busyAction === "run-all" ? "Checking rules..." : "Run active rules"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setRuleModalSeedTemplate(null);
                    setRuleModalTarget("new");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Plus size={15} className="text-[#524E6E]" aria-hidden="true" />
                  <span>Create new rule</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleLoadSampleDrafts();
                  }}
                  disabled={busyAction === "load-samples"}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Sparkles size={15} className="text-[#8A5300]" aria-hidden="true" />
                  <span>Restore 5 sample drafts</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void refetch();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <RefreshCw
                    size={15}
                    className={`text-[#524E6E] ${isFetching ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  <span>Sync follow-ups</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setNewDraftSeedTemplate(null);
              setNewDraftOpen(true);
            }}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus size={14} aria-hidden="true" />
            <span>New follow-up</span>
          </button>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-3 sm:mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#6039F5]/30 bg-[#F2EEFE] px-4 py-2.5 text-xs sm:text-sm font-medium text-[#16132B]"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            aria-label="Dismiss notification"
            className="text-[#16132B]/70 hover:text-[#16132B]"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Compact 2x2 Mobile / 4-col Desktop KPI Strip */}
      <section
        aria-label="Follow-up performance"
        className="mb-3.5 sm:mb-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
      >
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Pending approval</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {kpis.pendingCount}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {rules.filter((r) => r.enabled).length} active rules · {workspace?.optOutCount ?? 0}{" "}
            opted out
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Sent</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#6039F5] tabular-nums">
            {kpis.sentCount}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {kpis.apiSentCount} via messaging API
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Replies</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {kpis.totalReplies}{" "}
            <span className="text-xs sm:text-sm font-semibold text-[#6039F5]">
              ({kpis.replyRate}%)
            </span>
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">From Inbox within 14 days</p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Recovered</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {naira(kpis.totalRecoveredRevenue)}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {kpis.totalRepeatOrders} repeat order{kpis.totalRepeatOrders === 1 ? "" : "s"}
          </p>
        </div>
      </section>

      {workspace?.quietHoursActiveNow && (
        <div className="mb-3.5 flex items-center gap-2 rounded-xl border border-[#E5B85C] bg-[#FFF8EA] px-3.5 py-2 text-xs font-medium text-[#6B3F00]">
          <Moon size={14} className="shrink-0" aria-hidden="true" />
          <span>
            Quiet hours active ({policy.quietHoursStart}–{policy.quietHoursEnd} Lagos time)
          </span>
        </div>
      )}

      {/* Clean 3-Segment View Switcher */}
      <div
        className="mb-3.5 flex flex-wrap items-center justify-between gap-3"
        role="tablist"
        aria-label="Follow-up workspace views"
      >
        <div className="grid w-full grid-cols-3 gap-1 rounded-xl border border-[#E5E2F5] bg-white p-1 sm:inline-flex sm:w-auto">
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === "queue"}
            onClick={() => setMainTab("queue")}
            className={`rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap sm:px-4 ${
              mainTab === "queue" ? "bg-[#16132B] text-white" : "text-[#16132B] hover:bg-[#F7F6FC]"
            }`}
          >
            Queue <span className="tabular-nums">({kpis.pendingCount})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === "rules"}
            onClick={() => setMainTab("rules")}
            className={`rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap sm:px-4 ${
              mainTab === "rules" ? "bg-[#16132B] text-white" : "text-[#16132B] hover:bg-[#F7F6FC]"
            }`}
          >
            Rules <span className="tabular-nums">({rules.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === "templates"}
            onClick={() => setMainTab("templates")}
            className={`rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap sm:px-4 ${
              mainTab === "templates"
                ? "bg-[#16132B] text-white"
                : "text-[#16132B] hover:bg-[#F7F6FC]"
            }`}
          >
            <span className="sm:hidden">Templates</span>
            <span className="hidden sm:inline">Templates & caps</span>
          </button>
        </div>

        {mainTab === "queue" && (
          <button
            type="button"
            onClick={() => void handleLoadSampleDrafts()}
            disabled={busyAction === "load-samples"}
            className="hidden sm:inline-block text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
          >
            {busyAction === "load-samples"
              ? "Restoring samples..."
              : "Restore 5 editable sample drafts"}
          </button>
        )}
      </div>

      {/* Unified Search, Filter & Options Toolbar for Queue and Rules */}
      {mainTab !== "templates" && !isLoading && !error && (
        <div className="mb-4 overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
          <div className="flex items-center gap-2 p-2.5 sm:px-3.5 sm:py-3">
            <div className="relative flex-1 min-w-0">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  mainTab === "queue"
                    ? "Search customer, rule, message, or #order..."
                    : "Search rules, triggers, or templates..."
                }
                className="w-full min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] pl-9 pr-8 text-sm text-[#16132B] placeholder:text-[#6B7B74] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                aria-label="Search follow-ups"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#524E6E] hover:text-[#16132B]"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              aria-expanded={filtersOpen}
              className={`inline-flex md:hidden min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                filtersOpen || activeFilterCount > 0
                  ? "border-[#6039F5] bg-[#F2EEFE] text-[#16132B]"
                  : "border-[#E5E2F5] bg-white text-[#16132B]"
              }`}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Filter</span>
              {activeFilterCount > 0 && <span className="tabular-nums">({activeFilterCount})</span>}
            </button>

            <div className="hidden md:flex items-center gap-2 shrink-0">
              <select
                aria-label="Filter by channel"
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
                className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
              >
                <option value="all">All channels</option>
                <option value="WhatsApp">WhatsApp</option>
                <option value="Instagram">Instagram</option>
                <option value="Facebook">Facebook</option>
              </select>
              <select
                aria-label="Filter by rule type"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
              >
                <option value="all">All types</option>
                <option value="thank_you_review">Thank-you & review</option>
                <option value="unpaid_nudge">Unpaid nudge</option>
                <option value="reorder_reminder">Reorder reminder</option>
                <option value="new_sales_update">New sales update</option>
                <option value="promo_offer">Promo offer</option>
              </select>
              {(activeFilterCount > 0 || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setChannelFilter("all");
                    setCategoryFilter("all");
                  }}
                  className="px-2 py-1 text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {filtersOpen && (
            <div className="grid grid-cols-2 gap-2 border-t border-[#F2EEFE] bg-[#F7F6FC] p-2.5 md:hidden">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                  Channel
                </label>
                <select
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                >
                  <option value="all">All channels</option>
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Instagram">Instagram</option>
                  <option value="Facebook">Facebook</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">Type</label>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                >
                  <option value="all">All types</option>
                  <option value="thank_you_review">Thank-you</option>
                  <option value="unpaid_nudge">Unpaid nudge</option>
                  <option value="reorder_reminder">Reorder</option>
                  <option value="new_sales_update">New sales</option>
                  <option value="promo_offer">Promo offer</option>
                </select>
              </div>
            </div>
          )}

          {mainTab === "queue" && (
            <div className="flex items-center gap-1 overflow-x-auto border-t border-[#F2EEFE] px-2.5 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:px-3.5">
              {(
                [
                  ["pending", "Needs approval"],
                  ["draft", "Drafts"],
                  ["scheduled", "Scheduled"],
                  ["sent", "Sent"],
                  ["blocked", "Opted out"],
                ] as const
              ).map(([id, label]) => {
                const active = queueFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setQueueFilter(id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "bg-[#16132B] text-white"
                        : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      className={`tabular-nums ${active ? "text-[#C8C3E6]" : "text-[#6B7B74]"}`}
                    >
                      {queueCounts[id]}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="rounded-xl border border-[#E5E2F5] bg-white p-8 text-sm text-[#524E6E]">
          Loading follow-up rules, draft queue, and attribution metrics...
        </div>
      ) : error ? (
        <div className="rounded-xl border border-[#F2C6C2] bg-[#FEF3F2] p-5 text-sm text-[#B42318]">
          {error instanceof Error ? error.message : "Could not load follow-ups."}
        </div>
      ) : mainTab === "queue" ? (
        /* ──────────────────── TAB 1: APPROVAL DRAFT QUEUE ──────────────────── */
        <section className="space-y-3">
          {selectedDraftIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#6039F5]/30 bg-[#F2EEFE] px-3.5 py-2.5 text-xs">
              <span className="font-semibold text-[#16132B] tabular-nums">
                {selectedDraftIds.length} selected for approval
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedDraftIds([])}
                  className="px-2 py-1 font-semibold text-[#524E6E] hover:text-[#16132B]"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => void handleBulkApproveSend()}
                  disabled={busyAction === "bulk-send"}
                  className="btn btn-primary btn-sm min-h-[34px] px-3 text-xs"
                >
                  {busyAction === "bulk-send" ? "Sending..." : "Approve & send"}
                </button>
              </div>
            </div>
          )}

          {visibleDrafts.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-white">
              <Empty>
                {queueFilter === "pending" && !searchQuery && activeFilterCount === 0
                  ? "Your approval queue is clear. Use 'Run rules' to generate drafts or restore the 5 sample drafts."
                  : "No follow-ups match your current filter."}
              </Empty>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleDrafts.map((draft) => (
                <DraftQueueCard
                  key={draft.id}
                  draft={draft}
                  whatsappTemplates={whatsappTemplates}
                  shopName={workspace?.shopName || "your shop"}
                  selected={selectedDraftIds.includes(draft.id)}
                  editing={editingDraftId === draft.id}
                  onToggleSelect={() => toggleSelectDraft(draft.id)}
                  onStartEdit={() =>
                    setEditingDraftId((cur) => (cur === draft.id ? null : draft.id))
                  }
                  onChanged={async (msg) => {
                    setEditingDraftId(null);
                    await refreshWorkspace();
                    showToast(msg);
                  }}
                  onRequireWhatsAppLink={(payload) => setWaConfirmModal(payload)}
                  onOpenWhatsAppTemplate={(d) => setWaTemplateDraftTarget(d)}
                />
              ))}
            </div>
          )}
        </section>
      ) : mainTab === "rules" ? (
        /* ──────────────────── TAB 2: RULES & RESULTS ──────────────────── */
        <section className="space-y-3">
          {filteredRules.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-white">
              <Empty>No follow-up rules match your current filter.</Empty>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredRules.map((rule) => {
                const stats = statsByRule.get(rule.id) ?? {
                  ruleId: rule.id,
                  sentCount: 0,
                  deliveredApiCount: 0,
                  draftCount: 0,
                  scheduledCount: 0,
                  repliesCount: 0,
                  replyRatePercent: 0,
                  repeatOrdersCount: 0,
                  recoveredRevenue: 0,
                };
                const catMeta = FOLLOW_UP_CATEGORY_META[rule.category];

                return (
                  <article
                    key={rule.id}
                    className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3.5"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-bold text-[#16132B] truncate">
                            {rule.name}
                          </h3>
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              rule.enabled ? "text-[#6039F5]" : "text-[#524E6E]"
                            }`}
                          >
                            {rule.enabled ? "Active" : "Paused"}
                          </span>
                        </div>
                        <p className="text-xs text-[#524E6E] tabular-nums">
                          {catMeta.shortLabel} · {rule.triggerLabel} ·{" "}
                          {rule.channel === "auto" ? "Customer channel" : rule.channel}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleRunSingleRule(rule)}
                          disabled={busyAction === `run:${rule.id}`}
                          className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-initial"
                        >
                          <Zap size={13} aria-hidden="true" />
                          <span>
                            {busyAction === `run:${rule.id}` ? "Generating..." : "Generate drafts"}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleRuleEnabled(rule)}
                          disabled={busyAction === `toggle:${rule.id}`}
                          className="btn btn-ghost btn-sm gap-1 whitespace-nowrap"
                        >
                          {rule.enabled ? (
                            <>
                              <Pause size={13} aria-hidden="true" />
                              <span>Pause</span>
                            </>
                          ) : (
                            <>
                              <Play size={13} aria-hidden="true" />
                              <span>Enable</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRuleModalSeedTemplate(null);
                            setRuleModalTarget(rule);
                          }}
                          className="btn btn-ghost btn-sm gap-1 whitespace-nowrap"
                        >
                          <Edit3 size={13} aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule)}
                          disabled={busyAction === `del-rule:${rule.id}`}
                          aria-label={`Delete rule ${rule.name}`}
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:border-[#F2C6C2] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <p className="rounded-lg bg-[#F7F6FC] px-3.5 py-2.5 text-xs sm:text-sm text-[#16132B] leading-relaxed">
                      {rule.templateBody}
                    </p>

                    {/* Results per rule */}
                    <div className="grid grid-cols-2 gap-3 border-t border-[#F2EEFE] pt-3 sm:grid-cols-5">
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">In queue</span>
                        <p className="text-sm font-bold text-[#16132B] tabular-nums">
                          {stats.draftCount + stats.scheduledCount}
                        </p>
                      </div>
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">Sent</span>
                        <p className="text-sm font-bold text-[#16132B] tabular-nums">
                          {stats.sentCount}
                        </p>
                      </div>
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">Replies</span>
                        <p className="text-sm font-bold text-[#6039F5] tabular-nums">
                          {stats.repliesCount}{" "}
                          <span className="text-xs font-medium text-[#524E6E]">
                            ({stats.replyRatePercent}%)
                          </span>
                        </p>
                      </div>
                      <div>
                        <span className="text-[11px] font-semibold text-[#524E6E]">
                          Repeat orders
                        </span>
                        <p className="text-sm font-bold text-[#16132B] tabular-nums">
                          {stats.repeatOrdersCount}
                        </p>
                      </div>
                      <div className="col-span-2 sm:col-span-1">
                        <span className="text-[11px] font-semibold text-[#524E6E]">Recovered</span>
                        <p className="text-sm font-bold text-[#16132B] tabular-nums">
                          {naira(stats.recoveredRevenue)}
                        </p>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* ──────────────────── TAB 3: TEMPLATES, SCHEDULING & CAPS ──────────────────── */
        <section className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
          {/* Templates column */}
          <div className="space-y-4">
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">5 starter message templates</h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Use any template in a draft or turn it into an automated rule. Placeholders{" "}
                  <code className="font-mono">{"{{first_name}}"}</code>,{" "}
                  <code className="font-mono">{"{{order_number}}"}</code>, and{" "}
                  <code className="font-mono">{"{{amount}}"}</code> auto-fill.
                </p>
              </div>
              <div className="divide-y divide-[#F2EEFE]">
                {starterTemplates.map((tpl) => (
                  <div key={tpl.id} className="py-3.5 first:pt-1 last:pb-0 space-y-2">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#16132B]">{tpl.title}</p>
                        <p className="text-xs text-[#524E6E]">
                          {FOLLOW_UP_CATEGORY_META[tpl.category].shortLabel} · {tpl.channel}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setNewDraftSeedTemplate(tpl);
                            setNewDraftOpen(true);
                          }}
                          className="btn btn-ghost btn-sm flex-1 text-xs whitespace-nowrap sm:flex-initial"
                        >
                          Use in draft
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRuleModalSeedTemplate(tpl);
                            setRuleModalTarget("new");
                          }}
                          className="btn btn-primary btn-sm flex-1 text-xs whitespace-nowrap sm:flex-initial"
                        >
                          Create rule
                        </button>
                      </div>
                    </div>
                    <p className="rounded-lg bg-[#F7F6FC] px-3 py-2 text-xs text-[#16132B] leading-relaxed">
                      {tpl.body}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {whatsappTemplates.length > 0 && (
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#16132B]">
                    Synced WhatsApp Cloud API templates ({whatsappTemplates.length})
                  </h3>
                  <Link
                    to="/settings"
                    className="text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    Manage in Settings
                  </Link>
                </div>
                <div className="space-y-2">
                  {whatsappTemplates.slice(0, 6).map((wt) => (
                    <div
                      key={wt.id}
                      className="rounded-lg border border-[#F2EEFE] px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between font-semibold text-[#16132B]">
                        <span>{wt.name}</span>
                        <span className="text-[#6039F5]">{wt.status}</span>
                      </div>
                      <p className="mt-1 text-[#524E6E]">{wt.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Scheduling, frequency caps & opt-out policy column */}
          <div className="space-y-4">
            <PolicyEditorCard
              policy={policy}
              optOutCount={workspace?.optOutCount ?? 0}
              onSaved={async () => {
                await refreshWorkspace();
                showToast("Scheduling & frequency caps saved (quiet hours synced with Settings).");
              }}
            />
          </div>
        </section>
      )}

      {/* WhatsApp Easy Link Confirmation Modal */}
      {waConfirmModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm WhatsApp follow-up"
          onClick={() => setWaConfirmModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
          >
            <h2 className="text-lg font-bold text-[#16132B]">
              Send to {waConfirmModal.customerName} on WhatsApp
            </h2>
            <p className="text-xs text-[#524E6E]">
              Your account is using Easy Link mode (connect WhatsApp Cloud API in Settings for
              automatic 1-click delivery). Open WhatsApp to send, then confirm below so selliboo
              logs the send for reply & repeat-order tracking.
            </p>
            <div className="rounded-lg bg-[#F7F6FC] p-3 text-xs text-[#16132B] whitespace-pre-wrap">
              {waConfirmModal.message}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <a
                href={waConfirmModal.whatsappUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-ghost btn-sm gap-1.5"
              >
                <ExternalLink size={13} aria-hidden="true" />
                <span>Open WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={() =>
                  void handleConfirmWaLinkSent(waConfirmModal.draftId, waConfirmModal.customerName)
                }
                disabled={busyAction === `confirm:${waConfirmModal.draftId}`}
                className="btn btn-primary btn-sm gap-1.5"
              >
                <Check size={14} aria-hidden="true" />
                <span>Mark as sent</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk WhatsApp links drawer */}
      {bulkWaLinks.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Open WhatsApp links"
          onClick={() => setBulkWaLinks([])}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#16132B]">
                Open WhatsApp & confirm ({bulkWaLinks.length})
              </h2>
              <button
                type="button"
                onClick={() => setBulkWaLinks([])}
                aria-label="Close"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {bulkWaLinks.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2F5] px-3 py-2.5 text-sm"
                >
                  <span className="font-semibold text-[#16132B]">{item.customerName}</span>
                  <div className="flex items-center gap-2">
                    <a
                      href={item.whatsappUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-ghost btn-sm text-xs"
                    >
                      Open WhatsApp
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleConfirmWaLinkSent(item.id, item.customerName)}
                      className="btn btn-primary btn-sm text-xs"
                    >
                      Mark sent
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Rule Create / Edit Modal */}
      {ruleModalTarget !== null && (
        <RuleEditorModal
          initialRule={ruleModalTarget === "new" ? null : ruleModalTarget}
          seedTemplate={ruleModalSeedTemplate}
          onClose={() => {
            setRuleModalTarget(null);
            setRuleModalSeedTemplate(null);
          }}
          onSaved={async (msg) => {
            setRuleModalTarget(null);
            setRuleModalSeedTemplate(null);
            await refreshWorkspace();
            setMainTab("rules");
            showToast(msg);
          }}
        />
      )}

      {/* New Follow-up Draft Modal */}
      {newDraftOpen && (
        <NewFollowUpModal
          customers={customers}
          starterTemplates={starterTemplates}
          whatsappTemplates={whatsappTemplates}
          seedTemplate={newDraftSeedTemplate}
          shopName={workspace?.shopName || "your shop"}
          onClose={() => {
            setNewDraftOpen(false);
            setNewDraftSeedTemplate(null);
          }}
          onCreated={async (msg) => {
            setNewDraftOpen(false);
            setNewDraftSeedTemplate(null);
            await refreshWorkspace();
            setMainTab("queue");
            setQueueFilter("pending");
            showToast(msg);
          }}
        />
      )}

      {waTemplateDraftTarget && (
        <WhatsAppTemplateSendModal
          open={Boolean(waTemplateDraftTarget)}
          onClose={() => setWaTemplateDraftTarget(null)}
          contextSource="followups"
          contextPurpose="follow_up"
          customerName={waTemplateDraftTarget.customerName}
          recipientPhone={waTemplateDraftTarget.customerPhone}
          customerId={waTemplateDraftTarget.customerId}
          customerIdentityId={waTemplateDraftTarget.customerIdentityId}
          conversationId={waTemplateDraftTarget.conversationId}
          orderNumber={waTemplateDraftTarget.orderNumber}
          followUpId={waTemplateDraftTarget.id}
          initialTemplateId={waTemplateDraftTarget.templateId}
          suggestedDefaults={{
            orderNumber: waTemplateDraftTarget.orderNumber,
            amountText: waTemplateDraftTarget.orderAmount
              ? naira(waTemplateDraftTarget.orderAmount)
              : undefined,
            linkUrl: waTemplateDraftTarget.paymentUrl,
            shopName: workspace?.shopName || undefined,
          }}
          onSent={async () => {
            await refreshWorkspace();
            showToast("Approved WhatsApp template follow-up sent.");
          }}
        />
      )}
      <div className="mt-8 border-t border-border pt-6">
        <SchedulerPanel />
      </div>
    </AppShell>
  );
}

// ───────────────────────────── DRAFT QUEUE ITEM CARD ─────────────────────────────

function DraftQueueCard({
  draft,
  whatsappTemplates,
  shopName,
  selected,
  editing,
  onToggleSelect,
  onStartEdit,
  onChanged,
  onRequireWhatsAppLink,
  onOpenWhatsAppTemplate,
}: {
  draft: HydratedFollowUpDraft;
  whatsappTemplates: WhatsAppTemplateItem[];
  shopName: string;
  selected: boolean;
  editing: boolean;
  onToggleSelect: () => void;
  onStartEdit: () => void;
  onChanged: (msg: string) => Promise<void>;
  onRequireWhatsAppLink: (payload: {
    draftId: string;
    customerName: string;
    whatsappUrl: string;
    message: string;
  }) => void;
  onOpenWhatsAppTemplate: (draft: HydratedFollowUpDraft) => void;
}) {
  const [message, setMessage] = useState(draft.message);
  const [phone, setPhone] = useState(draft.customerPhone);
  const [channel, setChannel] = useState<"WhatsApp" | "Instagram" | "Facebook">(draft.channel);
  const [attachPaystack, setAttachPaystack] = useState(draft.attachPaystackLink);
  const [scheduledFor, setScheduledFor] = useState(toLocalDateTimeInput(draft.scheduledFor));
  const [selectedWaTplId, setSelectedWaTplId] = useState(draft.templateId ?? "");
  const [tplVariables, setTplVariables] = useState<Record<string, string>>(
    draft.templateVariables ?? {},
  );
  const [busy, setBusy] = useState(false);
  const [capWarning, setCapWarning] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setMessage(draft.message);
    setPhone(draft.customerPhone);
    setChannel(draft.channel);
    setAttachPaystack(draft.attachPaystackLink);
    setScheduledFor(toLocalDateTimeInput(draft.scheduledFor));
    setSelectedWaTplId(draft.templateId ?? "");
    setTplVariables(draft.templateVariables ?? {});
    setCapWarning("");
    setError("");
  }, [draft]);

  const approvedWaTemplates = useMemo(
    () => whatsappTemplates.filter((t) => t.status === "approved"),
    [whatsappTemplates],
  );
  const pickedWaTemplate = useMemo(
    () => approvedWaTemplates.find((t) => t.id === selectedWaTplId) ?? null,
    [approvedWaTemplates, selectedWaTplId],
  );
  const pickedWaSlots = useMemo(
    () => (pickedWaTemplate ? extractWhatsAppTemplateVariables(pickedWaTemplate) : []),
    [pickedWaTemplate],
  );
  const pickedWaPreview = useMemo(
    () => (pickedWaTemplate ? renderWhatsAppTemplatePreview(pickedWaTemplate, tplVariables) : null),
    [pickedWaTemplate, tplVariables],
  );

  const catLabel = FOLLOW_UP_CATEGORY_META[draft.category]?.shortLabel || "Follow-up";
  const isActionable = draft.status === "draft" || draft.status === "scheduled";
  const isOptedOut = Boolean(draft.optedOut) || draft.status === "skipped_opt_out";

  const handleSelectWaTemplate = (tplId: string) => {
    setSelectedWaTplId(tplId);
    const tpl = approvedWaTemplates.find((t) => t.id === tplId);
    if (!tpl) {
      setTplVariables({});
      return;
    }
    const slots = extractWhatsAppTemplateVariables(tpl);
    const defaults = buildTemplateVariableDefaults(slots, {
      customerName: draft.customerName,
      orderNumber: draft.orderNumber,
      amountText: draft.orderAmount ? naira(draft.orderAmount) : undefined,
      linkUrl: draft.paymentUrl,
      shopName,
    });
    setTplVariables(defaults);
    setMessage(renderWhatsAppTemplatePreview(tpl, defaults).fullText);
  };

  const saveEdits = async (quiet = false) => {
    setBusy(true);
    setError("");
    const res = await updateFollowUpDraft(draft.id, {
      customerPhone: phone.trim(),
      channel,
      message: (pickedWaPreview?.fullText || message).trim(),
      attachPaystackLink: attachPaystack,
      ...(scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}),
      ...(pickedWaTemplate
        ? {
            templateId: pickedWaTemplate.id,
            templateName: pickedWaTemplate.name,
            templateLanguage: pickedWaTemplate.language,
            templateVariables: tplVariables,
          }
        : {
            templateId: null,
            templateName: null,
            templateLanguage: null,
            templateVariables: null,
          }),
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return false;
    }
    if (!quiet) {
      await onChanged(`Saved changes for ${draft.customerName}.`);
    }
    return true;
  };

  const handleApproveSend = async (bypassCap = false) => {
    if (isOptedOut) return;
    setBusy(true);
    setError("");
    setCapWarning("");

    if (
      message.trim() !== draft.message ||
      phone.trim() !== draft.customerPhone ||
      channel !== draft.channel ||
      attachPaystack !== draft.attachPaystackLink ||
      (selectedWaTplId || "") !== (draft.templateId || "")
    ) {
      const saved = await saveEdits(true);
      if (!saved) {
        setBusy(false);
        return;
      }
    }

    const res = await sendFollowUpDraft(draft.id, {
      messageOverride: (pickedWaPreview?.fullText || message).trim(),
      bypassCap,
      ...(pickedWaTemplate
        ? {
            templateId: pickedWaTemplate.id,
            templateName: pickedWaTemplate.name,
            templateLanguage: pickedWaTemplate.language,
            templateVariables: tplVariables,
          }
        : {}),
    });
    setBusy(false);

    if (res.capBlocked && res.error) {
      setCapWarning(res.error);
      return;
    }
    if (res.code === "WHATSAPP_24H_WINDOW_CLOSED") {
      setError(
        res.error ||
          "Outside 24h WhatsApp customer-service window. Dispatch an approved WhatsApp template.",
      );
      onOpenWhatsAppTemplate(draft);
      return;
    }
    if (res.requiresLinkOpen && res.whatsappUrl) {
      onRequireWhatsAppLink({
        draftId: draft.id,
        customerName: draft.customerName,
        whatsappUrl: res.whatsappUrl,
        message: res.finalMessage || message.trim(),
      });
      return;
    }
    if (res.error && !res.sent) {
      setError(res.error);
      return;
    }
    await onChanged(
      `Approved & sent to ${draft.customerName} via ${providerLabel(res.providerUsed)}.`,
    );
  };

  const handleSchedule = async () => {
    if (!scheduledFor) {
      setError("Pick a date and time to schedule this follow-up.");
      return;
    }
    setBusy(true);
    setError("");
    const res = await updateFollowUpDraft(draft.id, {
      customerPhone: phone.trim(),
      channel,
      message: (pickedWaPreview?.fullText || message).trim(),
      attachPaystackLink: attachPaystack,
      scheduledFor: new Date(scheduledFor).toISOString(),
      status: "scheduled",
      ...(pickedWaTemplate
        ? {
            templateId: pickedWaTemplate.id,
            templateName: pickedWaTemplate.name,
            templateLanguage: pickedWaTemplate.language,
            templateVariables: tplVariables,
          }
        : {}),
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    await onChanged(`Scheduled follow-up for ${draft.customerName}.`);
  };

  const handleDismiss = async () => {
    setBusy(true);
    await deleteFollowUpDraft(draft.id);
    setBusy(false);
    await onChanged(`Removed draft for ${draft.customerName}.`);
  };

  return (
    <article className="rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-5 space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
          {isActionable && !isOptedOut && (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={`Select follow-up for ${draft.customerName}`}
              className="mt-1 h-4 w-4 shrink-0 accent-[#6039F5]"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <h3 className="text-[15px] sm:text-base font-bold text-[#16132B]">
                {draft.customerName}
              </h3>
              {draft.isSample && (
                <span className="inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-[#8A5300]">
                  <Sparkles size={11} aria-hidden="true" />
                  Sample
                </span>
              )}
              {isOptedOut && (
                <span className="inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-[#B42318]">
                  <Ban size={11} aria-hidden="true" />
                  Opted out
                </span>
              )}
              {draft.status === "sent" && (
                <span className="inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-[#6039F5]">
                  <CheckCircle2 size={11} aria-hidden="true" />
                  {providerLabel(draft.providerUsed)}
                </span>
              )}
              {draft.lastDeliveryStatus && (
                <WhatsAppDeliveryStatusLabel status={draft.lastDeliveryStatus} />
              )}
              {draft.status === "scheduled" && (
                <span className="inline-flex items-center gap-1 text-[11px] sm:text-xs font-semibold text-[#16132B] tabular-nums">
                  <CalendarClock size={11} aria-hidden="true" />
                  {formatDateTime(draft.scheduledFor)}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-[#524E6E] tabular-nums">
              {draft.ruleName || catLabel} · {draft.channel}
              {draft.templateName
                ? ` · Template ${draft.templateName} (${draft.templateLanguage || "en"})`
                : ""}
              {draft.orderNumber ? ` · #${draft.orderNumber}` : ""}
              {draft.orderAmount ? ` (${naira(draft.orderAmount)})` : ""}
              {draft.sentAt ? ` · ${formatDateTime(draft.sentAt)}` : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isActionable && (
            <>
              <button
                type="button"
                onClick={onStartEdit}
                className="btn btn-ghost btn-sm gap-1 whitespace-nowrap"
              >
                <Edit3 size={13} aria-hidden="true" />
                <span>{editing ? "Done" : "Edit"}</span>
              </button>
              {draft.channel === "WhatsApp" && !isOptedOut && (
                <button
                  type="button"
                  onClick={() => onOpenWhatsAppTemplate(draft)}
                  className="btn btn-ghost btn-sm text-xs text-[#4C26DC] whitespace-nowrap"
                >
                  WhatsApp template
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleApproveSend(false)}
                disabled={busy || isOptedOut}
                className="btn btn-primary btn-sm flex-1 gap-1.5 whitespace-nowrap sm:flex-initial"
                title={isOptedOut ? "Cannot message opted-out contact" : "Approve and send"}
              >
                <Send size={13} aria-hidden="true" />
                <span>{busy ? "Sending..." : "Approve & send"}</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void handleDismiss()}
            disabled={busy}
            aria-label={`Remove draft for ${draft.customerName}`}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:border-[#F2C6C2] hover:bg-[#FEF3F2] hover:text-[#B42318]"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#F2C6C2] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
          {error}
        </div>
      )}

      {capWarning && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E5B85C] bg-[#FFF8EA] px-3 py-2 text-xs text-[#6B3F00]">
          <span>{capWarning}</span>
          <button
            type="button"
            onClick={() => void handleApproveSend(true)}
            disabled={busy}
            className="font-bold underline"
          >
            Send anyway (override cap)
          </button>
        </div>
      )}

      {editing && isActionable ? (
        <div className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                WhatsApp / Phone
              </label>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0803 451 2210"
                className="field min-h-[38px] text-xs tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Channel</label>
              <select
                value={channel}
                onChange={(e) =>
                  setChannel(e.target.value as "WhatsApp" | "Instagram" | "Facebook")
                }
                className="field min-h-[38px] text-xs"
              >
                <option value="WhatsApp">WhatsApp</option>
                <option value="Instagram">Instagram</option>
                <option value="Facebook">Facebook</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Schedule send (optional)
              </label>
              <input
                type="datetime-local"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
                className="field min-h-[38px] text-xs tabular-nums"
              />
            </div>
          </div>

          {channel === "WhatsApp" && approvedWaTemplates.length > 0 && (
            <div className="space-y-2.5 rounded-lg border border-[#E5E2F5] bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[#16132B]">
                  Approved WhatsApp template (recommended for outside 24h)
                </label>
                {pickedWaTemplate && (
                  <span className="text-[11px] font-medium text-[#524E6E]">
                    Locale locked: {pickedWaTemplate.language} · {pickedWaTemplate.category}
                  </span>
                )}
              </div>
              <select
                value={selectedWaTplId}
                onChange={(e) => handleSelectWaTemplate(e.target.value)}
                className="field min-h-[38px] text-xs"
              >
                <option value="">Free-form reply (only works inside 24h window)</option>
                {approvedWaTemplates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language}) · {t.category}
                  </option>
                ))}
              </select>

              {pickedWaSlots.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {pickedWaSlots.map((slot) => (
                    <div key={slot.key}>
                      <label className="mb-0.5 block text-[11px] font-medium text-[#524E6E]">
                        {slot.label}
                      </label>
                      <input
                        type="text"
                        value={tplVariables[slot.key] ?? ""}
                        onChange={(e) => {
                          const next = { ...tplVariables, [slot.key]: e.target.value };
                          setTplVariables(next);
                          if (pickedWaTemplate) {
                            setMessage(
                              renderWhatsAppTemplatePreview(pickedWaTemplate, next).fullText,
                            );
                          }
                        }}
                        placeholder={slot.example || slot.label}
                        className="field min-h-[36px] text-xs"
                      />
                    </div>
                  ))}
                </div>
              )}

              {pickedWaPreview && (
                <p className="rounded-md bg-[#F7F6FC] p-2.5 text-xs text-[#16132B] whitespace-pre-wrap">
                  {pickedWaPreview.fullText}
                </p>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Editable message copy
            </label>
            <textarea
              rows={3}
              value={message}
              readOnly={Boolean(pickedWaTemplate)}
              onChange={(e) => setMessage(e.target.value)}
              className="field text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
              <input
                type="checkbox"
                checked={attachPaystack}
                onChange={(e) => setAttachPaystack(e.target.checked)}
                className="h-4 w-4 accent-[#6039F5]"
              />
              <span>Attach Paystack payment link on send</span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSchedule()}
                disabled={busy || !scheduledFor}
                className="btn btn-ghost btn-sm gap-1 text-xs"
              >
                <Clock size={12} aria-hidden="true" />
                <span>Schedule</span>
              </button>
              <button
                type="button"
                onClick={() => void saveEdits(false)}
                disabled={busy}
                className="btn btn-ghost btn-sm text-xs"
              >
                Save draft
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          onClick={() => {
            if (isActionable) onStartEdit();
          }}
          className={`rounded-lg bg-[#F7F6FC] px-3.5 py-2.5 text-sm text-[#16132B] whitespace-pre-wrap leading-relaxed ${
            isActionable ? "cursor-pointer hover:bg-[#F2EEFE]" : ""
          }`}
          title={isActionable ? "Click to edit this message" : undefined}
        >
          {draft.message}
          {draft.paymentUrl && (
            <div className="mt-1.5 text-xs font-medium text-[#6039F5]">
              Paystack link attached: {draft.paymentUrl}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

// ───────────────────────────── POLICY & CAPS CARD ─────────────────────────────

function PolicyEditorCard({
  policy,
  optOutCount,
  onSaved,
}: {
  policy: FollowUpSchedulePolicy;
  optOutCount: number;
  onSaved: () => Promise<void>;
}) {
  const [form, setForm] = useState<FollowUpSchedulePolicy>(policy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setForm(policy);
  }, [policy]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await saveFollowUpPolicy(form);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    await onSaved();
  };

  return (
    <>
      <form
        onSubmit={(e) => void submit(e)}
        className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-4"
      >
        <div>
          <h2 className="text-base font-bold text-[#16132B]">Scheduling & frequency caps</h2>
          <p className="mt-0.5 text-xs text-[#524E6E]">
            Prevent over-messaging by enforcing a cooldown between follow-ups and Lagos quiet hours.
          </p>
        </div>

        {error && (
          <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
            {error}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Minimum days between messages
            </label>
            <input
              type="number"
              min={0}
              max={60}
              value={form.globalCooldownDays}
              onChange={(e) =>
                setForm((p) => ({ ...p, globalCooldownDays: Math.max(0, Number(e.target.value)) }))
              }
              className="field text-sm tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Max messages per 30 days
            </label>
            <input
              type="number"
              min={1}
              max={30}
              value={form.maxMessagesPer30Days}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  maxMessagesPer30Days: Math.max(1, Number(e.target.value)),
                }))
              }
              className="field text-sm tabular-nums"
            />
          </div>
        </div>

        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={form.respectQuietHours}
            onChange={(e) => setForm((p) => ({ ...p, respectQuietHours: e.target.checked }))}
            className="mt-0.5 h-4 w-4 accent-[#6039F5]"
          />
          <div>
            <span className="text-sm font-semibold text-[#16132B]">
              Respect Africa/Lagos quiet hours
            </span>
            <p className="text-xs text-[#524E6E]">
              Synced with your Settings privacy hours so promotions do not disturb customers late at
              night.
            </p>
          </div>
        </label>

        {form.respectQuietHours && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Quiet hours start
              </label>
              <input
                type="time"
                value={form.quietHoursStart}
                onChange={(e) => setForm((p) => ({ ...p, quietHoursStart: e.target.value }))}
                className="field text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Quiet hours end
              </label>
              <input
                type="time"
                value={form.quietHoursEnd}
                onChange={(e) => setForm((p) => ({ ...p, quietHoursEnd: e.target.value }))}
                className="field text-sm tabular-nums"
              />
            </div>
          </div>
        )}

        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            checked={form.appendOptOutFooter}
            onChange={(e) => setForm((p) => ({ ...p, appendOptOutFooter: e.target.checked }))}
            className="mt-0.5 h-4 w-4 accent-[#6039F5]"
          />
          <div>
            <span className="text-sm font-semibold text-[#16132B]">
              Include opt-out line on promos & updates
            </span>
            <p className="text-xs text-[#524E6E]">
              Automatically appends &ldquo;Reply STOP to opt out.&rdquo; on marketing follow-ups.
            </p>
          </div>
        </label>

        <div className="flex justify-end">
          <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
            {busy ? "Saving..." : "Save schedule & caps"}
          </button>
        </div>
      </form>

      <div className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
            <ShieldAlert size={15} className="text-[#B42318]" aria-hidden="true" />
            Opt-out protection
          </h3>
          <span className="text-xs font-bold text-[#B42318] tabular-nums">
            {optOutCount} opted out
          </span>
        </div>
        <p className="text-xs text-[#524E6E] leading-relaxed">
          Contacts who reply <strong>STOP</strong>, <strong>UNSUBSCRIBE</strong>, or{" "}
          <strong>DO NOT MESSAGE</strong> in WhatsApp, Instagram, or Facebook are automatically
          opted out and excluded from every follow-up rule and send action.
        </p>
        <div className="flex flex-wrap gap-3 pt-1 text-xs font-semibold">
          <Link
            to="/customers"
            search={{ segment: "opted_out" }}
            className="text-[#6039F5] hover:underline"
          >
            View opted-out customers
          </Link>
          <Link to="/settings" className="text-[#524E6E] hover:text-[#16132B]">
            Settings suppression list
          </Link>
        </div>
      </div>
    </>
  );
}

// ───────────────────────────── RULE EDITOR MODAL ─────────────────────────────

function RuleEditorModal({
  initialRule,
  seedTemplate,
  onClose,
  onSaved,
}: {
  initialRule: FollowUpRule | null;
  seedTemplate: FollowUpTemplateSample | null;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const [name, setName] = useState(
    initialRule?.name || seedTemplate?.title || "New follow-up rule",
  );
  const [category, setCategory] = useState<FollowUpRuleCategory>(
    initialRule?.category || seedTemplate?.category || "promo_offer",
  );
  const [enabled, setEnabled] = useState(initialRule?.enabled ?? true);
  const [delayValue, setDelayValue] = useState(initialRule?.delayValue ?? 3);
  const [delayUnit, setDelayUnit] = useState<"hours" | "days">(initialRule?.delayUnit ?? "days");
  const [targetSegment, setTargetSegment] = useState<FollowUpTargetSegment>(
    initialRule?.targetSegment ||
      (seedTemplate?.category === "unpaid_nudge"
        ? "unpaid"
        : seedTemplate?.category === "reorder_reminder"
          ? "repeat"
          : seedTemplate?.category === "thank_you_review"
            ? "recent_buyers"
            : "all"),
  );
  const [channel, setChannel] = useState<"auto" | "WhatsApp" | "Instagram" | "Facebook">(
    initialRule?.channel || seedTemplate?.channel || "auto",
  );
  const [attachPaystackLink, setAttachPaystackLink] = useState(
    initialRule?.attachPaystackLink ?? seedTemplate?.category === "unpaid_nudge",
  );
  const [cooldownDays, setCooldownDays] = useState(initialRule?.cooldownDays ?? 7);
  const [maxSendsPerCustomer, setMaxSendsPerCustomer] = useState(
    initialRule?.maxSendsPerCustomer ?? 2,
  );
  const [templateBody, setTemplateBody] = useState(
    initialRule?.templateBody ||
      seedTemplate?.body ||
      "Hi {{first_name}}, we have fresh stock at {{shop_name}} this week! Reply here if you would like to reserve yours.",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const insertToken = (token: string) => {
    setTemplateBody((prev) => (prev ? `${prev} ${token}` : token));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !templateBody.trim()) {
      setError("Enter a rule name and message template.");
      return;
    }
    setBusy(true);
    setError("");
    const res = await saveFollowUpRule({
      ...(initialRule?.id ? { id: initialRule.id } : {}),
      name: name.trim(),
      category,
      enabled,
      triggerLabel: `${delayValue} ${delayUnit} · ${FOLLOW_UP_CATEGORY_META[category].defaultTrigger}`,
      delayValue,
      delayUnit,
      targetSegment,
      channel,
      templateBody: templateBody.trim(),
      attachPaystackLink,
      cooldownDays,
      maxSendsPerCustomer,
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    await onSaved(`Saved rule "${name.trim()}".`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={initialRule ? "Edit follow-up rule" : "Create follow-up rule"}
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#16132B]">
            {initialRule ? "Edit follow-up rule" : "Create follow-up rule"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
            {error}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Rule name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="field text-sm"
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Rule type</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as FollowUpRuleCategory)}
              className="field text-sm"
            >
              <option value="thank_you_review">Thank-you & review request</option>
              <option value="unpaid_nudge">Unpaid-order nudge</option>
              <option value="reorder_reminder">Reorder reminder</option>
              <option value="new_sales_update">New-sales & restock update</option>
              <option value="promo_offer">Promo offer</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Target segment
            </label>
            <select
              value={targetSegment}
              onChange={(e) => setTargetSegment(e.target.value as FollowUpTargetSegment)}
              className="field text-sm"
            >
              <option value="all">All opted-in customers</option>
              <option value="vip">VIP customers</option>
              <option value="repeat">Repeat buyers (2+ orders)</option>
              <option value="lapsed">Lapsed (30+ days inactive)</option>
              <option value="unpaid">Unpaid orders</option>
              <option value="recent_buyers">Recent paid buyers</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Delivery channel
            </label>
            <select
              value={channel}
              onChange={(e) =>
                setChannel(e.target.value as "auto" | "WhatsApp" | "Instagram" | "Facebook")
              }
              className="field text-sm"
            >
              <option value="auto">Customer&apos;s primary channel</option>
              <option value="WhatsApp">WhatsApp</option>
              <option value="Instagram">Instagram</option>
              <option value="Facebook">Facebook</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Trigger timing
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                min={1}
                max={365}
                value={delayValue}
                onChange={(e) => setDelayValue(Math.max(1, Number(e.target.value)))}
                className="field w-24 text-sm tabular-nums"
              />
              <select
                value={delayUnit}
                onChange={(e) => setDelayUnit(e.target.value as "hours" | "days")}
                className="field flex-1 text-sm"
              >
                <option value="hours">Hours</option>
                <option value="days">Days</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Cooldown (days)
              </label>
              <input
                type="number"
                min={1}
                max={90}
                value={cooldownDays}
                onChange={(e) => setCooldownDays(Math.max(1, Number(e.target.value)))}
                className="field text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Max sends/buyer
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={maxSendsPerCustomer}
                onChange={(e) => setMaxSendsPerCustomer(Math.max(1, Number(e.target.value)))}
                className="field text-sm tabular-nums"
              />
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-[#524E6E]">Message template</label>
            <div className="flex flex-wrap items-center gap-1">
              {TEMPLATE_TOKENS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  onClick={() => insertToken(tok)}
                  className="rounded border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-0.5 font-mono text-[11px] text-[#16132B] hover:bg-[#F2EEFE]"
                >
                  {tok}
                </button>
              ))}
            </div>
          </div>
          <textarea
            rows={4}
            value={templateBody}
            onChange={(e) => setTemplateBody(e.target.value)}
            className="field text-sm"
            required
          />
        </div>

        <div className="flex flex-wrap items-center gap-5">
          <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
            <input
              type="checkbox"
              checked={attachPaystackLink}
              onChange={(e) => setAttachPaystackLink(e.target.checked)}
              className="h-4 w-4 accent-[#6039F5]"
            />
            <span>Attach Paystack checkout link when unpaid balance exists</span>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#6039F5]"
            />
            <span>Rule enabled</span>
          </label>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
            {busy ? "Saving..." : "Save rule"}
          </button>
        </div>
      </form>
    </div>
  );
}

// ───────────────────────────── NEW FOLLOW-UP MODAL ─────────────────────────────

function NewFollowUpModal({
  customers,
  starterTemplates,
  whatsappTemplates,
  seedTemplate,
  shopName,
  onClose,
  onCreated,
}: {
  customers: FollowUpCustomerSummary[];
  starterTemplates: FollowUpTemplateSample[];
  whatsappTemplates: WhatsAppTemplateItem[];
  seedTemplate: FollowUpTemplateSample | null;
  shopName: string;
  onClose: () => void;
  onCreated: (msg: string) => Promise<void>;
}) {
  const activeCustomers = customers.filter((c) => !c.optedOut);
  const [customerName, setCustomerName] = useState(activeCustomers[0]?.name || "");
  const [customerPhone, setCustomerPhone] = useState(activeCustomers[0]?.phone || "");
  const [channel, setChannel] = useState<"WhatsApp" | "Instagram" | "Facebook">(
    seedTemplate?.channel || "WhatsApp",
  );
  const [category, setCategory] = useState<FollowUpRuleCategory>(
    seedTemplate?.category || "promo_offer",
  );
  const [attachPaystackLink, setAttachPaystackLink] = useState(
    seedTemplate?.category === "unpaid_nudge",
  );
  const [scheduledFor, setScheduledFor] = useState("");
  const [selectedWaTemplateId, setSelectedWaTemplateId] = useState("");
  const [waTemplateVariables, setWaTemplateVariables] = useState<Record<string, string>>({});
  const [message, setMessage] = useState(
    seedTemplate?.body
      ? seedTemplate.body
          .replace(/\{\{first_name\}\}/gi, activeCustomers[0]?.name.split(" ")[0] || "there")
          .replace(/\{\{shop_name\}\}/gi, shopName)
      : `Hi ${activeCustomers[0]?.name.split(" ")[0] || "there"}, checking in from ${shopName}! Let us know if you would like to place a reorder or see fresh arrivals.`,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const approvedWaTemplates = useMemo(
    () => whatsappTemplates.filter((t) => t.status === "approved"),
    [whatsappTemplates],
  );
  const selectedWaTemplate = useMemo(
    () => approvedWaTemplates.find((t) => t.id === selectedWaTemplateId) ?? null,
    [approvedWaTemplates, selectedWaTemplateId],
  );
  const waSlots = useMemo(
    () => (selectedWaTemplate ? extractWhatsAppTemplateVariables(selectedWaTemplate) : []),
    [selectedWaTemplate],
  );

  const matchedCustomer = useMemo(
    () => customers.find((c) => c.name.trim().toLowerCase() === customerName.trim().toLowerCase()),
    [customers, customerName],
  );

  const handleSelectCustomer = (name: string) => {
    setCustomerName(name);
    const found = customers.find((c) => c.name === name);
    if (found) {
      setCustomerPhone(found.phone);
      if (found.channel.toLowerCase().includes("instagram")) setChannel("Instagram");
      else if (found.channel.toLowerCase().includes("facebook")) setChannel("Facebook");
      else setChannel("WhatsApp");
    }
  };

  const applyTemplate = (tpl: FollowUpTemplateSample) => {
    setSelectedWaTemplateId("");
    setCategory(tpl.category);
    setChannel(tpl.channel);
    setAttachPaystackLink(tpl.category === "unpaid_nudge");
    const first = customerName.trim().split(/\s+/)[0] || "there";
    const ord = matchedCustomer?.orders[0];
    setMessage(
      tpl.body
        .replace(/\{\{first_name\}\}/gi, first)
        .replace(/\{\{order_number\}\}/gi, ord ? String(ord.orderNumber) : "recent")
        .replace(
          /\{\{amount\}\}/gi,
          matchedCustomer?.owesAmount ? naira(matchedCustomer.owesAmount) : "your order",
        )
        .replace(/\{\{items\}\}/gi, ord?.items || "your items")
        .replace(/\{\{shop_name\}\}/gi, shopName),
    );
  };

  const handlePickApprovedWaTemplate = (tplId: string) => {
    setSelectedWaTemplateId(tplId);
    const tpl = approvedWaTemplates.find((t) => t.id === tplId);
    if (!tpl) {
      setWaTemplateVariables({});
      return;
    }
    const ord = matchedCustomer?.orders[0];
    const slots = extractWhatsAppTemplateVariables(tpl);
    const defaults = buildTemplateVariableDefaults(slots, {
      customerName: customerName.trim() || "Customer",
      orderNumber: ord?.orderNumber,
      amountText: matchedCustomer?.owesAmount ? naira(matchedCustomer.owesAmount) : undefined,
      itemsSummary: ord?.items,
      shopName,
    });
    setWaTemplateVariables(defaults);
    setMessage(renderWhatsAppTemplatePreview(tpl, defaults).fullText);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!customerName.trim() || !message.trim()) {
      setError("Choose a customer and write a message.");
      return;
    }
    if (matchedCustomer?.optedOut) {
      setError(`${matchedCustomer.name} has opted out and cannot receive follow-ups.`);
      return;
    }
    setBusy(true);
    setError("");
    const ord = matchedCustomer?.orders[0];
    const res = await createFollowUpDraft({
      ...(matchedCustomer?.id ? { customerId: matchedCustomer.id } : {}),
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      channel,
      category,
      ruleName: FOLLOW_UP_CATEGORY_META[category].label,
      ...(ord?.orderNumber ? { orderNumber: ord.orderNumber } : {}),
      ...(ord?.total ? { orderAmount: ord.total } : {}),
      attachPaystackLink,
      message: message.trim(),
      ...(scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}),
      ...(channel === "WhatsApp" && selectedWaTemplate
        ? {
            templateId: selectedWaTemplate.id,
            templateName: selectedWaTemplate.name,
            templateLanguage: selectedWaTemplate.language,
            templateVariables: waTemplateVariables,
          }
        : {}),
    });
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    await onCreated(
      scheduledFor
        ? `Scheduled follow-up for ${customerName.trim()}.`
        : `Added follow-up draft for ${customerName.trim()} to your approval queue.`,
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="New follow-up"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#16132B]">New follow-up draft</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
            {error}
          </p>
        )}

        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-[#524E6E]">Quick template</span>
          <div className="flex flex-wrap gap-1.5">
            {starterTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => applyTemplate(tpl)}
                className="rounded-md border border-[#E5E2F5] bg-[#F7F6FC] px-2.5 py-1 text-xs font-medium text-[#16132B] hover:bg-[#F2EEFE]"
              >
                {tpl.title}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Customer *</label>
            <input
              list="follow-up-customers-list"
              value={customerName}
              onChange={(e) => handleSelectCustomer(e.target.value)}
              placeholder="Select or type customer name"
              className="field text-sm"
              required
            />
            <datalist id="follow-up-customers-list">
              {customers.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.optedOut ? `${c.name} (Opted out)` : `${c.name} · ${c.phone || c.channel}`}
                </option>
              ))}
            </datalist>
            {matchedCustomer?.optedOut && (
              <p className="mt-1 text-xs font-semibold text-[#B42318]">
                This customer is opted out and cannot be messaged.
              </p>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              WhatsApp / Phone
            </label>
            <input
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="0803 451 2210"
              className="field text-sm tabular-nums"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Channel</label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as "WhatsApp" | "Instagram" | "Facebook")}
              className="field text-sm"
            >
              <option value="WhatsApp">WhatsApp</option>
              <option value="Instagram">Instagram</option>
              <option value="Facebook">Facebook</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Schedule (optional)
            </label>
            <input
              type="datetime-local"
              value={scheduledFor}
              onChange={(e) => setScheduledFor(e.target.value)}
              className="field text-sm tabular-nums"
            />
          </div>
        </div>

        {channel === "WhatsApp" && approvedWaTemplates.length > 0 && (
          <div className="space-y-2.5 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#16132B]">
                Approved Meta WhatsApp template
              </label>
              {selectedWaTemplate && (
                <span className="text-[11px] font-medium text-[#524E6E]">
                  Exact locale: {selectedWaTemplate.language}
                </span>
              )}
            </div>
            <select
              value={selectedWaTemplateId}
              onChange={(e) => handlePickApprovedWaTemplate(e.target.value)}
              className="field text-xs"
            >
              <option value="">Free-form WhatsApp message (within 24h window only)</option>
              {approvedWaTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.language}) · {t.category}
                </option>
              ))}
            </select>

            {waSlots.length > 0 && (
              <div className="grid gap-2 sm:grid-cols-2">
                {waSlots.map((slot) => (
                  <div key={slot.key}>
                    <label className="mb-0.5 block text-[11px] font-medium text-[#524E6E]">
                      {slot.label}
                    </label>
                    <input
                      type="text"
                      value={waTemplateVariables[slot.key] ?? ""}
                      onChange={(e) => {
                        const next = { ...waTemplateVariables, [slot.key]: e.target.value };
                        setWaTemplateVariables(next);
                        if (selectedWaTemplate) {
                          setMessage(
                            renderWhatsAppTemplatePreview(selectedWaTemplate, next).fullText,
                          );
                        }
                      }}
                      placeholder={slot.example || slot.label}
                      className="field min-h-[36px] text-xs"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Message *</label>
          <textarea
            rows={4}
            value={message}
            readOnly={channel === "WhatsApp" && Boolean(selectedWaTemplate)}
            onChange={(e) => setMessage(e.target.value)}
            className="field text-sm"
            required
          />
        </div>

        <label className="flex items-center gap-2 text-xs font-medium text-[#16132B]">
          <input
            type="checkbox"
            checked={attachPaystackLink}
            onChange={(e) => setAttachPaystackLink(e.target.checked)}
            className="h-4 w-4 accent-[#6039F5]"
          />
          <span>Attach Paystack payment link when sending</span>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || Boolean(matchedCustomer?.optedOut)}
            className="btn btn-primary btn-sm"
          >
            {busy ? "Saving..." : scheduledFor ? "Schedule follow-up" : "Add to draft queue"}
          </button>
        </div>
      </form>
    </div>
  );
}
