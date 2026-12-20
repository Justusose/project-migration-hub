import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  HeartPulse,
  AlertTriangle,
  ArrowLeft,
  Building2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Download,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Package,
  Radio,
  ScrollText,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Store,
  X,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { appCss } from "@/components/app-shell";
import { SellibooLogo } from "@/components/selliboo-brand";
import { supabase } from "@/integrations/supabase/client";
import { downloadServerAdminCsv, useAdminHealth, useAdminSession, type AdminPagination } from "@/lib/admin";

type AdminPath =
  | "/admin"
  | "/admin/merchants"
  | "/admin/storefronts"
  | "/admin/orders"
  | "/admin/products"
  | "/admin/channels"
  | "/admin/plans"
  | "/admin/broadcasts"
  | "/admin/system"
  | "/admin/scheduler"
  | "/admin/rate-limits"
  | "/admin/health"
  | "/admin/health-logs"
  | "/admin/team"
  | "/admin/audit";

const NAV: ReadonlyArray<{ to: AdminPath; label: string; icon: LucideIcon }> = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard },
  { to: "/admin/merchants", label: "Merchants", icon: Building2 },
  { to: "/admin/storefronts", label: "Storefronts", icon: Store },
  { to: "/admin/orders", label: "Orders", icon: ShoppingBag },
  { to: "/admin/products", label: "Products", icon: Package },
  { to: "/admin/channels", label: "Social channels", icon: Radio },
  { to: "/admin/plans", label: "Plans & ledger", icon: CreditCard },
  { to: "/admin/broadcasts", label: "Broadcasts & appeals", icon: Megaphone },
  { to: "/admin/system", label: "System & webhooks", icon: Settings2 },
  { to: "/admin/scheduler", label: "Scheduler", icon: Settings2 },
  { to: "/admin/rate-limits", label: "Rate limits & abuse", icon: ShieldCheck },
  { to: "/admin/health", label: "System health", icon: HeartPulse },
  { to: "/admin/health-logs", label: "Health logs & alerts", icon: ScrollText },
  { to: "/admin/team", label: "Admin team", icon: ShieldCheck },
  { to: "/admin/audit", label: "Activity log", icon: ScrollText },
];

const adminCss =
  ".admin-nav a{display:flex;align-items:center;gap:10px;min-height:38px;padding:0 12px;border-radius:8px;color:#C9C5E0;font-size:13.5px;font-weight:500}" +
  ".admin-nav a:hover{background:rgba(255,255,255,0.06);color:#fff}" +
  ".admin-nav a[aria-current=page]{background:#D8FA78;color:#16132B;font-weight:700}";

function Nav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="Admin navigation" className="admin-nav flex flex-col gap-1">
      {NAV.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          onClick={onNavigate}
          activeOptions={{ exact: to === "/admin" }}
          activeProps={{ "aria-current": "page" }}
        >
          <Icon size={16} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{label}</span>
        </Link>
      ))}
    </nav>
  );
}

export function AdminShell({
  title,
  intro,
  action,
  children,
}: {
  title: string;
  intro?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: session } = useAdminSession();

  const roleLabel = session?.role === "moderator" ? "Moderator" : "Super Admin";

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/signin", replace: true });
  }

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="mb-5 px-1">
        <SellibooLogo className="h-5 w-auto brightness-0 invert" />
        <p className="mt-2 text-[11px] font-bold uppercase tracking-[0.1em] text-[#D8FA78]">
          {roleLabel}
        </p>
        {session?.email && <p className="mt-1 truncate text-xs text-[#C9C5E0]">{session.email}</p>}
      </div>
      <div className="flex-1">
        <Nav onNavigate={() => setOpen(false)} />
      </div>
      <div className="mt-5 space-y-2 border-t border-white/10 pt-4">
        <Link
          to="/dashboard"
          className="flex min-h-[40px] items-center gap-2 rounded-lg px-3 text-sm text-[#C9C5E0] hover:text-white"
        >
          <ArrowLeft size={15} /> Back to my store
        </Link>
        <button
          type="button"
          onClick={() => void signOut()}
          className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-3 text-sm text-[#C9C5E0] hover:text-white"
          style={{ background: "transparent", border: 0, cursor: "pointer" }}
        >
          <LogOut size={15} /> Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      <style>{appCss + adminCss}</style>
      <div className="min-h-screen bg-[#F7F6FC] text-[#16132B] lg:flex">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between bg-[#16132B] px-4 lg:hidden">
          <span className="text-sm font-bold text-[#D8FA78]">selliboo · {roleLabel}</span>
          <button
            type="button"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((o) => !o)}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-white"
            style={{ background: "rgba(255,255,255,0.08)", border: 0 }}
          >
            {open ? <X size={18} /> : <Menu size={18} />}
          </button>
        </header>
        {open && (
          <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setOpen(false)}>
            <aside
              className="h-full w-72 max-w-[85vw] overflow-y-auto bg-[#16132B] px-4 py-5"
              onClick={(e) => e.stopPropagation()}
            >
              {sidebar}
            </aside>
          </div>
        )}
        <aside className="sticky top-0 hidden h-screen w-64 shrink-0 overflow-y-auto bg-[#16132B] px-4 py-6 lg:block">
          {sidebar}
        </aside>
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8">
          <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold tracking-tight text-[#16132B] sm:text-[28px]">
                {title}
              </h1>
              {intro && <p className="mt-1 text-sm text-[#524E6E]">{intro}</p>}
            </div>
            {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
          </div>
          <CriticalAlertBanner />
          {children}
        </main>
      </div>
    </>
  );
}

export function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
}) {
  return (
    <div className="flex-1 basis-[180px] rounded-xl border border-[#E5E2F5] bg-white px-5 py-4">
      <p className="text-xs font-semibold text-[#524E6E]">{label}</p>
      <p className="mt-1.5 font-mono text-2xl font-bold tracking-tight text-[#16132B] tabular-nums">
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-[#524E6E] tabular-nums">{hint}</p>}
    </div>
  );
}

export function AdminStatusBadge({
  status,
  label,
}: {
  status: "ok" | "warn" | "bad" | "neutral";
  label: string;
}) {
  const cls =
    status === "ok"
      ? "bg-[#ECFDF5] text-[#065F46]"
      : status === "warn"
        ? "bg-[#FEF3C7] text-[#92400E]"
        : status === "bad"
          ? "bg-[#FEE2E2] text-[#991B1B]"
          : "bg-[#F2EEFE] text-[#4C26DC]";
  return (
    <span
      className={`inline-block rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${cls}`}
    >
      {label}
    </span>
  );
}

export function LoadState({ loading, error }: { loading: boolean; error: unknown }) {
  if (loading) {
    return (
      <div className="mb-4 space-y-2 rounded-xl border border-[#E5E2F5] bg-white p-5">
        <div className="h-4 w-44 animate-pulse rounded bg-[#ECE9F8]" />
        <div className="h-4 w-full animate-pulse rounded bg-[#F2EEFE]" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="mb-4 flex items-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
        <AlertTriangle size={16} className="shrink-0" />
        <span>Could not load this data. {error instanceof Error ? error.message : ""}</span>
      </div>
    );
  }
  return null;
}

export function AdminEmptyState({ message, onReset }: { message: string; onReset?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      <p className="text-sm font-medium text-[#524E6E]">{message}</p>
      {onReset && (
        <button
          type="button"
          onClick={onReset}
          className="min-h-[34px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
        >
          Reset filters
        </button>
      )}
    </div>
  );
}

export function AdminPaginationBar({
  pagination,
  onPageChange,
}: {
  pagination: AdminPagination | undefined;
  onPageChange: (nextPage: number) => void;
}) {
  if (!pagination || pagination.totalPages <= 1) {
    return pagination ? (
      <div className="mt-3 flex items-center justify-between text-xs text-[#524E6E] tabular-nums">
        <span>Showing {pagination.total} total records</span>
      </div>
    ) : null;
  }

  const { page, pageSize, total, totalPages } = pagination;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#ECE9F8] pt-3 text-xs text-[#524E6E] tabular-nums">
      <span>
        Showing <strong className="text-[#16132B]">{from}</strong>–
        <strong className="text-[#16132B]">{to}</strong> of{" "}
        <strong className="text-[#16132B]">{total}</strong>
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-45"
        >
          <ChevronLeft size={14} aria-hidden="true" />
          <span>Previous</span>
        </button>
        <span className="px-2 font-mono text-xs font-semibold text-[#16132B]">
          Page {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-45"
        >
          <span>Next</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function AdminCsvButton({
  resource,
  label = "Export CSV",
  disabled = false,
}: {
  resource: "merchants" | "storefronts" | "orders" | "products" | "channels" | "ledger" | "audit";
  label?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);

  async function handleExport() {
    setBusy(true);
    try {
      await downloadServerAdminCsv(resource);
      toast.success("CSV export downloaded");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not export CSV");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={() => void handleExport()}
      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
    >
      <Download size={14} aria-hidden="true" />
      <span>{busy ? "Exporting…" : label}</span>
    </button>
  );
}

export function ConfirmActionModal({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  destructive = false,
  pending = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pending, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={() => {
        if (!pending) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
      >
        <h2 id="confirm-modal-title" className="text-lg font-bold text-[#16132B]">
          {title}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[#524E6E]">{description}</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onConfirm}
            className={`min-h-[40px] rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-50 ${
              destructive ? "bg-[#991B1B] hover:bg-[#7F1D1D]" : "bg-[#6039F5] hover:bg-[#4C26DC]"
            }`}
          >
            {pending ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function CriticalAlertBanner() {
  const { data } = useAdminHealth();
  const critical = (data?.alerts ?? []).filter((a) => a.severity === "critical" && a.status !== "resolved");
  if (!critical.length) return null;
  return (
    <div role="alert" className="mb-5 rounded-xl border border-[#F2B8B5] bg-[#FDF0EF] px-4 py-3 text-sm text-[#991B1B]">
      <strong>{critical.length} critical service alert{critical.length > 1 ? "s" : ""}:</strong> {critical[0]?.title}{" "}
      <Link to="/admin/health" className="underline">
        Open System health
      </Link>
    </div>
  );
}
