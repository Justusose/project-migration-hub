import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  Building2,
  CheckCircle2,
  CreditCard,
  FileCheck2,
  Globe2,
  MessageSquare,
  Receipt,
  RefreshCw,
  Shield,
  ShieldCheck,
  X,
} from "lucide-react";
import { AppShell, useProfile } from "@/components/app-shell";
import { IgConversionsApiCard } from "@/components/meta-workspace-panels";
import { ChannelsSubPage } from "@/components/settings-channels";
import {
  BillingSubPage,
  BusinessProfileSubPage,
  NotificationsSubPage,
  PaymentsSetupSubPage,
  PrivacySubPage,
  RegionSubPage,
  TemplatesSubPage,
} from "@/components/settings-sections";
import { SecuritySubPage } from "@/components/settings-security";
import { invalidateChannelRelatedQueries, refreshChannelsFast } from "@/lib/channel-cache-sync";
import { fetchSettingsWorkspace, type SettingsWorkspaceResponse } from "@/lib/storefront-sync";
import type { TenantSettingsWorkspace } from "@/lib/storefront-types";

const SETTINGS_TABS = [
  "profile",
  "channels",
  "payments",
  "templates",
  "notifications",
  "billing",
  "region",
  "privacy",
  "security",
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number];

interface SettingsSearch {
  tab?: SettingsTabId | undefined;
  reference?: string | undefined;
  tiktok?: "connected" | "error" | undefined;
  tiktok_msg?: string | undefined;
  meta?: "connected" | "error" | undefined;
  meta_msg?: string | undefined;
  meta_session?: string | undefined;
  permissions?: "facebook" | "instagram" | "whatsapp" | undefined;
  reconnect?: string | undefined;
  capabilities?: string | undefined;
}

function isSettingsTabId(val: unknown): val is SettingsTabId {
  return typeof val === "string" && (SETTINGS_TABS as readonly string[]).includes(val);
}

function isPermissionChannel(val: unknown): val is "facebook" | "instagram" | "whatsapp" {
  return val === "facebook" || val === "instagram" || val === "whatsapp";
}

const NAV_GROUPS: Array<{
  heading: string;
  items: Array<{
    id: SettingsTabId;
    label: string;
    icon: typeof Building2;
  }>;
}> = [
  {
    heading: "Business",
    items: [
      { id: "profile", label: "Business profile", icon: Building2 },
      { id: "channels", label: "Channels", icon: MessageSquare },
      { id: "payments", label: "Payments setup", icon: CreditCard },
      { id: "templates", label: "Message templates", icon: FileCheck2 },
    ],
  },
  {
    heading: "Workspace & Billing",
    items: [
      { id: "notifications", label: "Notifications", icon: Bell },
      { id: "billing", label: "Plan & billing", icon: Receipt },
      { id: "region", label: "Language & region", icon: Globe2 },
    ],
  },
  {
    heading: "Control",
    items: [
      { id: "privacy", label: "Data & privacy", icon: Shield },
      { id: "security", label: "Security", icon: ShieldCheck },
    ],
  },
];

const FLAT_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

export const Route = createFileRoute("/_authenticated/settings")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => {
    const out: SettingsSearch = {};
    if (isSettingsTabId(search["tab"])) out.tab = search["tab"];
    if (typeof search["reference"] === "string" && search["reference"].trim()) {
      out.reference = search["reference"].trim();
    }
    if (search["tiktok"] === "connected" || search["tiktok"] === "error") {
      out.tiktok = search["tiktok"];
    }
    if (typeof search["tiktok_msg"] === "string" && search["tiktok_msg"].trim()) {
      out.tiktok_msg = search["tiktok_msg"].trim();
    }
    if (search["meta"] === "connected" || search["meta"] === "error") {
      out.meta = search["meta"];
    }
    if (typeof search["meta_msg"] === "string" && search["meta_msg"].trim()) {
      out.meta_msg = search["meta_msg"].trim();
    }
    if (typeof search["meta_session"] === "string" && search["meta_session"].trim()) {
      out.meta_session = search["meta_session"].trim();
    }
    if (isPermissionChannel(search["permissions"])) {
      out.permissions = search["permissions"];
    }
    if (typeof search["reconnect"] === "string" && search["reconnect"].trim()) {
      out.reconnect = search["reconnect"].trim();
    }
    if (typeof search["capabilities"] === "string" && search["capabilities"].trim()) {
      out.capabilities = search["capabilities"].trim();
    }
    return out;
  },
  head: () => ({
    meta: [
      { title: "Settings · selliboo" },
      {
        name: "description",
        content:
          "Manage your business profile, one-click WhatsApp & Instagram connections, Paystack payouts, templates, billing, privacy, and account security.",
      },
      { property: "og:title", content: "Settings · selliboo" },
      {
        property: "og:description",
        content:
          "Manage your business profile, one-click WhatsApp & Instagram connections, Paystack payouts, templates, billing, privacy, and account security.",
      },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const {
    tab,
    reference,
    tiktok,
    tiktok_msg,
    meta,
    meta_msg,
    meta_session,
    permissions,
    capabilities,
  } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const activeTab: SettingsTabId = tab ?? (permissions ? "channels" : "profile");
  const [toast, setToast] = useState("");
  const [channelFeedback, setChannelFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [pendingMetaSession, setPendingMetaSession] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast("");
    }, 3800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const { data: profile } = useProfile();

  const {
    data: workspace,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["settingsWorkspace"],
    queryFn: async () => {
      const res = await fetchSettingsWorkspace();
      if (!res) throw new Error("Could not load workspace settings");
      return res;
    },
  });

  const handleSelectTab = (nextTab: SettingsTabId) => {
    void navigate({
      to: "/settings",
      search: nextTab === "profile" ? {} : { tab: nextTab },
      replace: false,
    });
  };

  const handleWorkspaceSettingsSaved = useCallback(
    (nextSettings: TenantSettingsWorkspace) => {
      qc.setQueryData<SettingsWorkspaceResponse | undefined>(["settingsWorkspace"], (prev) =>
        prev ? { ...prev, settings: nextSettings } : prev,
      );
    },
    [qc],
  );

  const handleRefreshWorkspace = useCallback(async () => {
    invalidateChannelRelatedQueries(qc);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["settingsWorkspace"], refetchType: "all" }),
      qc.invalidateQueries({ queryKey: ["tenantChannels"], refetchType: "all" }),
      qc.invalidateQueries({ queryKey: ["profile"] }),
    ]);
  }, [qc]);

  const handledTikTokReturnRef = useRef<string | null>(null);
  useEffect(() => {
    if (!tiktok) return;
    const signature = `${tiktok}:${tiktok_msg ?? ""}`;
    if (handledTikTokReturnRef.current === signature) return;
    handledTikTokReturnRef.current = signature;

    const msg =
      tiktok_msg ||
      (tiktok === "connected"
        ? "TikTok account connected to Selliboo."
        : "TikTok connection did not complete.");
    setChannelFeedback({ tone: tiktok === "connected" ? "success" : "error", message: msg });
    showToast(msg);
    void refreshChannelsFast(qc);
    void navigate({
      to: "/settings",
      search: { tab: "channels" },
      replace: true,
    });
  }, [tiktok, tiktok_msg, showToast, qc, navigate]);

  const handledMetaReturnRef = useRef<string | null>(null);
  useEffect(() => {
    if (!meta && !meta_session) return;
    const signature = `${meta ?? ""}:${meta_msg ?? ""}:${meta_session ?? ""}`;
    if (handledMetaReturnRef.current === signature) return;
    handledMetaReturnRef.current = signature;

    if (meta_session) {
      setPendingMetaSession(meta_session);
    }
    if (meta) {
      const msg =
        meta_msg ||
        (meta === "connected"
          ? "Meta account connected to Selliboo."
          : "Meta connection did not complete.");
      setChannelFeedback({ tone: meta === "connected" ? "success" : "error", message: msg });
      showToast(msg);
    }
    void refreshChannelsFast(qc);
    void navigate({
      to: "/settings",
      search: { tab: "channels" },
      replace: true,
    });
  }, [meta, meta_msg, meta_session, showToast, qc, navigate]);

  const activeNavMeta = FLAT_NAV_ITEMS.find((i) => i.id === activeTab) ?? FLAT_NAV_ITEMS[0];

  return (
    <AppShell
      title="Settings"
      intro="Setup, channels, billing, and account control for your business."
    >
      {/* Accessible live toast banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] px-4 py-3 text-sm font-medium text-[#16132B]"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={17} className="shrink-0 text-[#6039F5]" aria-hidden="true" />
            <span>{toast}</span>
          </div>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#28234A] hover:bg-black/5"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Mobile & Tablet horizontal sub-page selector */}
      <nav aria-label="Settings sections" className="mb-5 -mx-4 px-4 sm:-mx-6 sm:px-6 lg:hidden">
        <div className="flex gap-2 overflow-x-auto pb-2">
          {FLAT_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const selected = item.id === activeTab;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={selected ? "page" : undefined}
                onClick={() => handleSelectTab(item.id)}
                className={`inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-lg border px-3.5 text-sm font-semibold whitespace-nowrap transition-colors ${
                  selected
                    ? "border-[#6039F5] bg-[#6039F5] text-white"
                    : "border-[#E5E2F5] bg-white text-[#28234A] hover:bg-[#F2EEFE]"
                }`}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Responsive Desktop Split Layout */}
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-8">
        {/* Desktop Sticky Sub-Navigation Rail */}
        <nav
          aria-label="Settings sections"
          className="hidden lg:block lg:w-[232px] lg:shrink-0 lg:sticky lg:top-8"
        >
          <div className="rounded-xl border border-[#E5E2F5] bg-white p-3 space-y-5">
            {NAV_GROUPS.map((group) => (
              <div key={group.heading}>
                <p className="px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#524E6E]">
                  {group.heading}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const selected = item.id === activeTab;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-current={selected ? "page" : undefined}
                        onClick={() => handleSelectTab(item.id)}
                        className={`flex min-h-[40px] w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors ${
                          selected
                            ? "bg-[#F2EEFE] font-semibold text-[#16132B]"
                            : "font-medium text-[#28234A] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                        }`}
                      >
                        <Icon
                          size={16}
                          aria-hidden="true"
                          className={selected ? "text-[#6039F5]" : "text-[#524E6E]"}
                        />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </nav>

        {/* Focused Sub-Page Content Column */}
        <section
          aria-label={activeNavMeta?.label ?? "Settings"}
          className="min-w-0 flex-1 max-w-[920px]"
        >
          {isLoading ? (
            <div className="space-y-4">
              <div className="h-44 animate-pulse rounded-xl border border-[#E5E2F5] bg-white" />
              <div className="h-64 animate-pulse rounded-xl border border-[#E5E2F5] bg-white" />
            </div>
          ) : isError || !workspace ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-6 text-center space-y-3">
              <p className="text-base font-bold text-[#16132B]">
                Could not load your settings workspace
              </p>
              <p className="text-sm text-[#524E6E]">
                Check your connection and retry to fetch your channels, templates, and billing
                state.
              </p>
              <button
                type="button"
                onClick={() => void refetch()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC]"
              >
                <RefreshCw size={15} />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <>
              {activeTab === "profile" && (
                <BusinessProfileSubPage
                  initialProfile={workspace.settings.businessProfile}
                  initialBizName={profile?.business_name ?? ""}
                  initialPhone={profile?.phone ?? ""}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "channels" && (
                <div className="space-y-5">
                  <ChannelsSubPage
                    channelsStatus={workspace.channels}
                    storagePersistent={workspace.envStatus?.storagePersistent}
                    defaultPhone={profile?.phone ?? ""}
                    onRefresh={handleRefreshWorkspace}
                    onToast={showToast}
                    initialPermissionsChannel={permissions}
                    initialReconnectCapabilities={capabilities}
                    initialDiscoverySessionId={pendingMetaSession}
                    onConsumedDiscoverySession={() => setPendingMetaSession(null)}
                    externalFeedback={channelFeedback}
                    onClearExternalFeedback={() => setChannelFeedback(null)}
                    onClearPermissionSearch={() => {
                      void navigate({
                        to: "/settings",
                        search: { tab: "channels" },
                        replace: true,
                      });
                    }}
                  />
                  <IgConversionsApiCard onToast={showToast} />
                </div>
              )}

              {activeTab === "payments" && (
                <PaymentsSetupSubPage
                  initialPayments={workspace.settings.payments}
                  businessName={profile?.business_name ?? ""}
                  paystackConfigured={workspace.envStatus.paystackConfigured}
                  onSaved={handleWorkspaceSettingsSaved}
                  onRefresh={handleRefreshWorkspace}
                  onToast={showToast}
                />
              )}

              {activeTab === "templates" && (
                <TemplatesSubPage
                  initialTemplates={workspace.settings.templates}
                  initialDispatches={workspace.settings.whatsappDispatches ?? []}
                  initialAutoSubmit={workspace.settings.autoSubmitStarterTemplates !== false}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "notifications" && (
                <NotificationsSubPage
                  initialPrefs={workspace.settings.notifications}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "billing" && (
                <BillingSubPage
                  initialBilling={workspace.settings.billing}
                  pendingVerifyRef={reference}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "region" && (
                <RegionSubPage
                  initialRegion={workspace.settings.region}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "privacy" && (
                <PrivacySubPage
                  initialPrivacy={workspace.settings.privacy}
                  onSaved={handleWorkspaceSettingsSaved}
                  onToast={showToast}
                />
              )}

              {activeTab === "security" && (
                <SecuritySubPage sessionContext={workspace.sessionContext} onToast={showToast} />
              )}
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
