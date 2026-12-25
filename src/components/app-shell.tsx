import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  BarChart3,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  MessageSquare,
  Package,
  Repeat,
  Settings,
  Share2,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Store,
  Target,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { SellibooLogo } from "@/components/selliboo-brand";
import { PWAInstallButton } from "@/components/pwa-ui";
import { useLiveSync } from "@/components/live-sync-provider";
import { formatUnreadDocumentTitle, getVisiblePollInterval } from "@/lib/live-sync";
import { notifyServiceWorkerAuthCleared } from "@/hooks/use-pwa";
import { supabase } from "@/integrations/supabase/client";
import { fetchSocialLeadsUnreadCount, useStorefrontSyncOnMount } from "@/lib/storefront-sync";
import {
  clearImpersonationSession,
  dismissPlatformBroadcast,
  installImpersonationFetchInterceptor,
  useActiveImpersonation,
  useAdminSession,
  usePlatformStatus,
} from "@/lib/admin";

export const appCss =
  "\nbody{margin:0;font-family:'Plus Jakarta Sans',system-ui,sans-serif;color:#16132B;background:#F7F6FC}\nh1,h2,h3{font-family:'Plus Jakarta Sans',system-ui,sans-serif;margin:0;letter-spacing:-0.015em}\np{margin:0}\na{color:#6039F5;text-decoration:none}\nbutton,input,select,textarea{font-family:inherit}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:44px;padding:0 18px;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;border:0;text-decoration:none;transition:background-color 150ms ease,border-color 150ms ease}\n.btn:disabled{opacity:.6;cursor:default}\n.btn-primary{background:#6039F5;color:#fff}\n.btn-primary:hover{background:#4C26DC;color:#fff}\n.btn-ghost{background:#fff;color:#16132B;border:1.5px solid #C6C0DE}\n.btn-ghost:hover{background:#F7F6FC;color:#16132B}\n.btn-sm{min-height:38px;padding:0 14px;font-size:13px;border-radius:8px}\n.card{background:#fff;border:1px solid #E5E2F5;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:44px;border:1.5px solid #C6C0DE;border-radius:10px;padding:0 12px;font-size:15px;color:#16132B;background:#fff}\ntextarea.field{padding:10px 12px;min-height:88px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#6039F5;outline:3px solid rgba(96,57,245,0.18);outline-offset:0}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#F2EEFE;color:#4C26DC;white-space:nowrap}\n.tag-warn{background:#FEF3C7;color:#92400E}\n.muted{color:#524E6E}\n.row{display:flex;flex-wrap:wrap;gap:12px}\n.convo{display:block;width:100%;box-sizing:border-box;text-align:left;border:0;border-bottom:1px solid #ECE9F8;background:#fff;padding:14px 16px;cursor:pointer}\n.convo:hover{background:#F7F6FC}\n.tabbtn{min-height:40px;padding:0 14px;border:1.5px solid #C6C0DE;background:#fff;border-radius:10px;font-weight:600;font-size:13px;cursor:pointer;color:#16132B}\n.tabbtn[aria-pressed=true]{background:#6039F5;color:#fff;border-color:#6039F5}\ntable{border-collapse:collapse;width:100%}\nth{text-align:left;font-size:13px;font-weight:600;color:#524E6E;padding:12px 16px;border-bottom:1px solid #E5E2F5;background:#F7F6FC}\ntd{padding:12px 16px;border-bottom:1px solid #F1EFF9;font-size:14px}\n.stat{flex:1 1 180px;padding:18px 20px}\n.stat b{display:block;font-size:26px;margin-top:6px;font-variant-numeric:tabular-nums}\n.sidebar-scroll{scrollbar-width:thin;scrollbar-color:rgba(22,19,43,0.18) transparent}\n.sidebar-scroll::-webkit-scrollbar{width:5px}\n.sidebar-scroll::-webkit-scrollbar-track{background:transparent}\n.sidebar-scroll::-webkit-scrollbar-thumb{background:rgba(22,19,43,0.16);border-radius:999px}\n.sidebar-scroll::-webkit-scrollbar-thumb:hover{background:rgba(22,19,43,0.32)}\n:focus-visible{outline:3px solid #6039F5;outline-offset:2px}\n.dark :focus-visible{outline-color:#D8FA78}\n";

export const naira = (n: number) => "₦" + (n || 0).toLocaleString("en-US");

export function useProfile() {
  return useQuery({
    queryKey: ["profile"],
    queryFn: async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return null;
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", u.user.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

export function BusinessName() {
  useStorefrontSyncOnMount();
  const imp = useActiveImpersonation();
  const { data } = useProfile();

  const { data: impProfile } = useQuery({
    queryKey: ["impersonation", "profile", imp?.targetUserId],
    enabled: Boolean(imp?.targetUserId),
    queryFn: async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return null;
      const res = await fetch("/api/impersonation/profile", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return null;
      return (await res.json()) as {
        impersonating?: boolean;
        businessName?: string;
        targetEmail?: string;
      };
    },
  });

  const bizName = imp
    ? impProfile?.businessName || imp.targetBusinessName || "Merchant workspace"
    : data?.business_name || "Your business";
  const subLabel = imp ? imp.targetEmail || "Support session" : data?.full_name || "Merchant";
  const initial = bizName.trim().charAt(0).toUpperCase() || "S";

  return (
    <div className="flex items-center gap-3">
      <div
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#16132B] text-xs font-bold text-[#D8FA78]"
      >
        {initial}
      </div>
      <div className="min-w-0">
        <p className="truncate text-[13.5px] font-semibold text-[#16132B]">{bizName}</p>
        <p className="mt-0.5 truncate text-xs text-[#524E6E]">{subLabel}</p>
      </div>
    </div>
  );
}

function formatCountdown(expiresAt: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function ImpersonationTunnelBanner() {
  const imp = useActiveImpersonation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    if (!imp) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [imp]);

  if (!imp) return null;

  const remaining = formatCountdown(imp.expiresAt, nowMs);

  async function handleExit() {
    if (!imp) return;
    setExiting(true);
    const targetId = imp.targetUserId;
    try {
      await clearImpersonationSession();
      await qc.invalidateQueries();
      void navigate({
        to: "/admin/merchants/$userId",
        params: { userId: targetId },
      });
    } finally {
      setExiting(false);
    }
  }

  return (
    <div
      role="region"
      aria-label="Active support impersonation session"
      className="sticky top-0 z-50 border-b border-[#D8FA78]/35 bg-[#16132B] px-4 py-2.5 text-white"
    >
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5 text-xs sm:text-sm">
          <ShieldAlert size={16} aria-hidden="true" className="shrink-0 text-[#D8FA78]" />
          <p className="truncate">
            <span className="font-bold text-[#D8FA78]">Support view:</span>{" "}
            <span className="font-semibold">{imp.targetBusinessName}</span>{" "}
            <span className="text-[#C9C5E0]">({imp.targetEmail})</span>
            {imp.reason ? (
              <span className="hidden text-[#C9C5E0] md:inline"> · Reason: {imp.reason}</span>
            ) : null}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-xs font-bold text-[#D8FA78] tabular-nums">
            Expires in {remaining}
          </span>
          <button
            type="button"
            disabled={exiting}
            onClick={() => void handleExit()}
            className="min-h-[32px] rounded-lg bg-[#D8FA78] px-3 text-xs font-bold text-[#16132B] hover:bg-[#ccf55c] disabled:opacity-60"
          >
            {exiting ? "Exiting…" : "Exit support view"}
          </button>
        </div>
      </div>
    </div>
  );
}

interface NavItem {
  to:
    | "/dashboard"
    | "/inbox"
    | "/orders"
    | "/payments"
    | "/social-leads"
    | "/manage-accounts"
    | "/ads-manager"
    | "/customers"
    | "/website"
    | "/catalog"
    | "/follow-ups"
    | "/scheduler"
    | "/insights"
    | "/settings";
  label: string;
  icon: LucideIcon;
}

const navSections: ReadonlyArray<{ heading: string; items: readonly NavItem[] }> = [
  {
    heading: "Operations",
    items: [
      { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { to: "/inbox", label: "Inbox", icon: MessageSquare },
      { to: "/orders", label: "Orders", icon: ShoppingBag },
      { to: "/payments", label: "Payments", icon: CreditCard },
    ],
  },
  {
    heading: "Growth & CRM",
    items: [
      { to: "/social-leads", label: "Social Leads", icon: Target },
      { to: "/manage-accounts", label: "Social Studio", icon: Share2 },
      { to: "/ads-manager", label: "Ads Manager", icon: Megaphone },
      { to: "/customers", label: "Customers", icon: Users },
      { to: "/follow-ups", label: "Follow-ups", icon: Repeat },
      { to: "/scheduler", label: "Scheduler", icon: Repeat },
      { to: "/insights", label: "Insights", icon: BarChart3 },
    ],
  },
  {
    heading: "Store & Account",
    items: [
      { to: "/catalog", label: "Catalog", icon: Package },
      { to: "/website", label: "Storefront Settings", icon: Store },
      { to: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

function SidebarNav({
  needsCount,
  socialLeadsCount,
  onNavigate,
}: {
  needsCount: number;
  socialLeadsCount: number;
  onNavigate?: () => void;
}) {
  const { data: adminSession } = useAdminSession();
  const isAdmin = Boolean(adminSession?.isAdmin);
  return (
    <nav aria-label="App navigation" className="space-y-5">
      {navSections.map((section) => (
        <div key={section.heading}>
          <p className="mb-1.5 px-3 text-[11px] font-bold uppercase tracking-[0.08em] text-[#7B7699]">
            {section.heading}
          </p>
          <div className="flex flex-col gap-0.5">
            {section.items.map(({ to, label, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                onClick={onNavigate}
                className="group relative flex min-h-[40px] items-center justify-between gap-2.5 rounded-lg px-3 text-[14px] font-medium text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                activeProps={{
                  className:
                    "group relative flex min-h-[40px] items-center justify-between gap-2.5 rounded-lg bg-[#F2EEFE] px-3 text-[14px] font-semibold text-[#4C26DC] whitespace-nowrap",
                  "aria-current": "page",
                }}
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-transparent transition-colors group-aria-[current=page]:bg-[#6039F5]"
                />
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    size={17}
                    strokeWidth={1.9}
                    aria-hidden="true"
                    className="shrink-0 text-[#7B7699] transition-colors group-hover:text-[#6039F5] group-aria-[current=page]:text-[#6039F5]"
                  />
                  <span className="truncate">{label}</span>
                </span>
                {to === "/inbox" && needsCount > 0 && (
                  <span className="rounded-md bg-[#6039F5] px-1.5 py-0.5 text-[11px] font-bold leading-none text-white tabular-nums">
                    {needsCount}
                  </span>
                )}
                {to === "/social-leads" && socialLeadsCount > 0 && (
                  <span className="rounded-md bg-[#6039F5] px-1.5 py-0.5 text-[11px] font-bold leading-none text-white tabular-nums">
                    {socialLeadsCount}
                  </span>
                )}
              </Link>
            ))}
          </div>
        </div>
      ))}
      {isAdmin && (
        <div>
          <p className="mb-1.5 px-3 text-[11px] font-bold uppercase tracking-[0.08em] text-[#7B7699]">
            Platform
          </p>
          <Link
            to="/admin"
            onClick={onNavigate}
            className="flex min-h-[40px] items-center gap-2.5 rounded-lg bg-[#16132B] px-3 text-[14px] font-semibold text-[#D8FA78]"
          >
            <ShieldCheck size={17} aria-hidden="true" />
            <span>{adminSession?.role === "moderator" ? "Moderation" : "Super Admin"}</span>
          </Link>
        </div>
      )}
    </nav>
  );
}

export function AppShell({
  title,
  intro,
  fullBleed = false,
  headerAction,
  inlineHeaderAction = false,
  compactHeader = false,
  children,
}: {
  title: string;
  intro?: string;
  fullBleed?: boolean;
  headerAction?: ReactNode;
  inlineHeaderAction?: boolean;
  compactHeader?: boolean;
  children: ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const navigate = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    installImpersonationFetchInterceptor();
  }, []);

  const { data: platformStatus } = usePlatformStatus();
  const { realtimeHealthy, banner, dismissBanner } = useLiveSync();

  const { data: needsCount = 0 } = useQuery({
    queryKey: ["inboxNeedsCount"],
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 30000, 6000),
    queryFn: async () => {
      const { count, error } = await supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("mode", "you");
      if (error) return 0;
      return count ?? 0;
    },
  });

  const { data: socialLeadsCount = 0 } = useQuery({
    queryKey: ["socialLeadsUnreadCount"],
    refetchInterval: getVisiblePollInterval(realtimeHealthy, 30000, 6000),
    queryFn: fetchSocialLeadsUnreadCount,
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = formatUnreadDocumentTitle(document.title, needsCount);
    return () => {
      document.title = formatUnreadDocumentTitle(document.title, 0);
    };
  }, [needsCount]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  async function signOut() {
    await clearImpersonationSession();
    notifyServiceWorkerAuthCleared();
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/signin", replace: true });
  }

  async function handleDismissBroadcast(id: string) {
    setDismissedIds((prev) => [...prev, id]);
    try {
      await dismissPlatformBroadcast(id);
      await qc.invalidateQueries({ queryKey: ["platform", "status"] });
    } catch {
      // Optimistically dismissed locally
    }
  }

  const visibleBroadcasts = (platformStatus?.broadcasts ?? []).filter(
    (b) => !dismissedIds.includes(b.id),
  );

  return (
    <>
      <style>{appCss}</style>
      <ImpersonationTunnelBanner />
      <div className="min-h-screen bg-[#F7F6FC] text-[#16132B] lg:flex">
        {/* Compact mobile/tablet top bar */}
        <header
          className="sticky top-0 z-30 flex min-h-[56px] items-center justify-between gap-3 border-b border-[#E5E2F5] bg-white/95 px-4 text-[#16132B] backdrop-blur-md lg:hidden"
          style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
        >
          <Link
            to="/dashboard"
            aria-label="selliboo dashboard"
            className="inline-flex min-h-[44px] items-center no-underline"
          >
            <SellibooLogo className="h-5 w-auto" />
          </Link>
          <div className="flex items-center gap-2">
            {socialLeadsCount > 0 && (
              <Link
                to="/social-leads"
                className="inline-flex min-h-[36px] items-center rounded-lg bg-[#ECFDF5] px-2.5 text-xs font-bold text-[#065F46] whitespace-nowrap tabular-nums"
              >
                {socialLeadsCount} Leads
              </Link>
            )}
            {needsCount > 0 && (
              <Link
                to="/inbox"
                className="inline-flex min-h-[36px] items-center rounded-lg bg-[#F2EEFE] px-2.5 text-xs font-bold text-[#4C26DC] whitespace-nowrap tabular-nums"
              >
                {needsCount} Inbox
              </Link>
            )}
            <button
              type="button"
              aria-label={drawerOpen ? "Close menu" : "Open menu"}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((o) => !o)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] text-[#16132B] hover:bg-[#F2EEFE]"
            >
              {drawerOpen ? <X size={18} /> : <Menu size={18} />}
            </button>
          </div>
        </header>

        {/* Mobile/tablet slide-over drawer */}
        {drawerOpen && (
          <div
            className="fixed inset-0 z-40 bg-[#16132B]/45 backdrop-blur-[2px] lg:hidden"
            onClick={() => setDrawerOpen(false)}
          >
            <aside
              className="sidebar-scroll flex h-full max-h-dvh w-72 max-w-[85vw] flex-col overflow-y-auto overscroll-contain border-r border-[#E5E2F5] bg-white px-4 py-5 text-[#16132B] shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex-1">
                <div className="mb-6 flex items-center justify-between border-b border-[#F1EFF9] px-1 pb-4">
                  <Link
                    to="/dashboard"
                    aria-label="selliboo dashboard"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex items-center no-underline"
                  >
                    <SellibooLogo className="h-5 w-auto" />
                  </Link>
                  <button
                    type="button"
                    aria-label="Close navigation"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
                  >
                    <X size={16} />
                  </button>
                </div>
                <SidebarNav
                  needsCount={needsCount}
                  socialLeadsCount={socialLeadsCount}
                  onNavigate={() => setDrawerOpen(false)}
                />
              </div>

              <div className="mt-6 border-t border-[#E5E2F5] pt-4">
                <BusinessName />
                <PWAInstallButton variant="primary" className="mt-3 w-full" />
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    void signOut();
                  }}
                  className="mt-2.5 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#524E6E] transition-colors hover:border-[#C6C0DE] hover:bg-[#F2EEFE] hover:text-[#16132B]"
                >
                  <LogOut size={14} />
                  <span>Sign out</span>
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Desktop fixed-width sticky scrollable sidebar */}
        <aside className="sidebar-scroll hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:max-h-screen lg:w-[256px] lg:shrink-0 lg:flex-col lg:overflow-y-auto lg:overscroll-contain lg:border-r lg:border-[#E5E2F5] lg:bg-white lg:px-4 lg:py-6 lg:text-[#16132B]">
          <div className="flex-1">
            <div className="mb-6 border-b border-[#F1EFF9] px-2 pb-4">
              <Link
                to="/dashboard"
                aria-label="selliboo dashboard"
                className="inline-flex items-center no-underline transition-opacity hover:opacity-85"
              >
                <SellibooLogo className="h-6 w-auto" />
              </Link>
            </div>
            <SidebarNav needsCount={needsCount} socialLeadsCount={socialLeadsCount} />
          </div>

          <div className="mt-6 border-t border-[#E5E2F5] pt-4">
            <div className="px-1">
              <BusinessName />
            </div>
            <PWAInstallButton variant="ghost" className="mt-3 min-h-[38px] w-full text-xs" />
            <button
              type="button"
              onClick={() => {
                void signOut();
              }}
              className="mt-2.5 inline-flex min-h-[38px] w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#524E6E] transition-colors hover:border-[#C6C0DE] hover:bg-[#F2EEFE] hover:text-[#16132B]"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          </div>
        </aside>

        <main
          className={
            fullBleed
              ? "flex flex-1 min-w-0 flex-col"
              : "flex-1 min-w-0 px-4 py-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-9 lg:py-8"
          }
        >
          {(platformStatus?.maintenanceMode || visibleBroadcasts.length > 0) && (
            <div className={fullBleed ? "space-y-2 px-4 pt-4 sm:px-6" : "mb-4 space-y-2"}>
              {platformStatus?.maintenanceMode && (
                <div className="flex items-start gap-2.5 rounded-xl border border-[#F59E0B] bg-[#FEF3C7] px-4 py-3 text-sm text-[#92400E]">
                  <AlertTriangle size={17} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <div>
                    <p className="font-bold">Scheduled maintenance in progress</p>
                    <p className="text-xs leading-relaxed">
                      {platformStatus.maintenanceMessage ||
                        "Some background writes are temporarily paused while our engineering team updates services."}
                    </p>
                  </div>
                </div>
              )}
              {visibleBroadcasts.map((b) => {
                const style =
                  b.severity === "critical"
                    ? "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
                    : b.severity === "warning"
                      ? "border-[#FDE68A] bg-[#FEF3C7] text-[#92400E]"
                      : "border-[#DDD6FE] bg-[#F2EEFE] text-[#4C26DC]";
                return (
                  <div
                    key={b.id}
                    className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${style}`}
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <Megaphone size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-bold">{b.title}</p>
                        <p className="mt-0.5 text-xs leading-relaxed opacity-90">{b.body}</p>
                      </div>
                    </div>
                    {b.dismissible && (
                      <button
                        type="button"
                        aria-label={`Dismiss announcement ${b.title}`}
                        onClick={() => void handleDismissBroadcast(b.id)}
                        className="shrink-0 rounded-md p-1 opacity-75 hover:opacity-100"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {!fullBleed && (
            <header
              className={compactHeader ? "mb-3 space-y-1 sm:mb-4" : "mb-4 space-y-1.5 sm:mb-5"}
            >
              <div
                className={
                  inlineHeaderAction
                    ? "flex flex-row items-center justify-between gap-2.5"
                    : "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
                }
              >
                <h1
                  className={
                    compactHeader
                      ? "min-w-0 text-lg font-bold tracking-tight text-[#16132B] sm:text-xl"
                      : "min-w-0 text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl"
                  }
                >
                  {title}
                </h1>
                {headerAction && (
                  <div
                    className={
                      inlineHeaderAction
                        ? "flex shrink-0 items-center justify-end gap-2"
                        : "flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end"
                    }
                  >
                    {headerAction}
                  </div>
                )}
              </div>
              {intro && (
                <p
                  className={
                    compactHeader
                      ? "muted hidden max-w-3xl text-xs sm:block sm:text-sm"
                      : "muted hidden max-w-3xl text-sm sm:block sm:text-base"
                  }
                >
                  {intro}
                </p>
              )}
            </header>
          )}
          {children}
        </main>

        {!fullBleed && (
          <nav
            aria-label="Mobile navigation"
            className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E2F5] bg-white/95 backdrop-blur-md lg:hidden"
          >
            <div className="grid h-15 grid-cols-5 items-center">
              <Link
                to="/dashboard"
                activeProps={{ className: "text-[#6039F5]", "aria-current": "page" }}
                className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight text-[#524E6E] transition-colors"
              >
                <LayoutDashboard size={20} strokeWidth={2} aria-hidden="true" />
                <span>Home</span>
              </Link>

              <Link
                to="/inbox"
                activeProps={{ className: "text-[#6039F5]", "aria-current": "page" }}
                className="relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight text-[#524E6E] transition-colors"
              >
                <span className="relative">
                  <MessageSquare size={20} strokeWidth={2} aria-hidden="true" />
                  {needsCount > 0 && (
                    <span className="absolute -right-2.5 -top-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full bg-[#6039F5] px-1 text-[9px] font-bold leading-4 text-white tabular-nums">
                      {needsCount > 99 ? "99+" : needsCount}
                    </span>
                  )}
                </span>
                <span>Inbox</span>
              </Link>

              <Link
                to="/orders"
                activeProps={{ className: "text-[#6039F5]", "aria-current": "page" }}
                className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight text-[#524E6E] transition-colors"
              >
                <ShoppingBag size={20} strokeWidth={2} aria-hidden="true" />
                <span>Orders</span>
              </Link>

              <Link
                to="/social-leads"
                activeProps={{ className: "text-[#6039F5]", "aria-current": "page" }}
                className="relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight text-[#524E6E] transition-colors"
              >
                <span className="relative">
                  <Target size={20} strokeWidth={2} aria-hidden="true" />
                  {socialLeadsCount > 0 && (
                    <span className="absolute -right-2.5 -top-1.5 inline-flex min-w-[16px] items-center justify-center rounded-full bg-[#6039F5] px-1 text-[9px] font-bold leading-4 text-white tabular-nums">
                      {socialLeadsCount > 99 ? "99+" : socialLeadsCount}
                    </span>
                  )}
                </span>
                <span>Leads</span>
              </Link>

              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                aria-label="Open full workspace menu"
                className="flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight text-[#524E6E] transition-colors hover:text-[#16132B]"
              >
                <Menu size={20} strokeWidth={2} aria-hidden="true" />
                <span>More</span>
              </button>
            </div>
          </nav>
        )}
      </div>

      {banner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 transition-opacity duration-150 motion-reduce:transition-none sm:inset-x-auto sm:bottom-5 sm:right-5 sm:w-[340px]"
        >
          <div className="flex items-start gap-3 rounded-xl border border-[#E5E2F5] bg-white p-3 text-[#16132B] shadow-lg">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                banner.kind === "message"
                  ? "bg-[#F2EEFE] text-[#6039F5]"
                  : "bg-[#ECFDF5] text-[#065F46]"
              }`}
              aria-hidden="true"
            >
              {banner.kind === "message" ? (
                <MessageSquare size={15} strokeWidth={2.2} />
              ) : (
                <Target size={15} strokeWidth={2.2} />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="truncate font-bold text-[#16132B]">{banner.title}</span>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <span className="shrink-0 font-medium text-[#524E6E]">{banner.channel}</span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-[#524E6E]">
                {banner.preview}
              </p>
              <div className="mt-2 flex items-center gap-3">
                {banner.kind === "message" ? (
                  <Link
                    to="/inbox"
                    search={{ chat: banner.targetId }}
                    onClick={dismissBanner}
                    className="text-xs font-semibold text-[#6039F5] hover:text-[#4C26DC] hover:underline"
                  >
                    Open chat
                  </Link>
                ) : (
                  <Link
                    to="/social-leads"
                    onClick={dismissBanner}
                    className="text-xs font-semibold text-[#065F46] hover:underline"
                  >
                    View lead
                  </Link>
                )}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={dismissBanner}
              className="shrink-0 rounded-md p-1 text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B]"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted px-4 py-5 text-sm">{children}</p>;
}
