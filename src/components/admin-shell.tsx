import type { ReactNode } from "react";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Building2,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Radio,
  ScrollText,
  ShieldCheck,
  ShoppingBag,
  X,
  type LucideIcon,
} from "lucide-react";
import { appCss } from "@/components/app-shell";
import { SellibooLogo } from "@/components/selliboo-brand";
import { supabase } from "@/integrations/supabase/client";
import { clearRememberedAuthSession } from "@/lib/auth-session";

type AdminPath =
  | "/admin"
  | "/admin/merchants"
  | "/admin/orders"
  | "/admin/products"
  | "/admin/channels"
  | "/admin/plans"
  | "/admin/team"
  | "/admin/audit";

const NAV: ReadonlyArray<{ to: AdminPath; label: string; icon: LucideIcon }> = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard },
  { to: "/admin/merchants", label: "Merchants", icon: Building2 },
  { to: "/admin/orders", label: "Orders", icon: ShoppingBag },
  { to: "/admin/products", label: "Products", icon: Package },
  { to: "/admin/channels", label: "Social channels", icon: Radio },
  { to: "/admin/plans", label: "Plans & ad days", icon: CreditCard },
  { to: "/admin/team", label: "Admin team", icon: ShieldCheck },
  { to: "/admin/audit", label: "Activity log", icon: ScrollText },
];

const adminCss =
  ".admin-nav a{display:flex;align-items:center;gap:10px;min-height:40px;padding:0 12px;border-radius:8px;color:#C9C5E0;font-size:14px;font-weight:500}" +
  ".admin-nav a:hover{background:rgba(255,255,255,0.06);color:#fff}" +
  ".admin-nav a[aria-current=page]{background:#D8FA78;color:#16132B;font-weight:700}" +
  ".tag-ok{background:#ECFDF5;color:#065F46}.tag-bad{background:#FEE2E2;color:#991B1B}";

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
          <Icon size={17} aria-hidden="true" className="shrink-0" />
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

  async function signOut() {
    clearRememberedAuthSession();
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/signin", replace: true });
  }

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="mb-6 px-1">
        <SellibooLogo className="h-5 w-auto brightness-0 invert" />
        <p className="mt-2 text-[11px] font-bold uppercase tracking-[0.1em] text-[#D8FA78]">
          Super Admin
        </p>
      </div>
      <div className="flex-1">
        <Nav onNavigate={() => setOpen(false)} />
      </div>
      <div className="mt-6 space-y-2 border-t border-white/10 pt-4">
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
          <span className="text-sm font-bold text-[#D8FA78]">selliboo · Super Admin</span>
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
          <div className="mb-6 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold sm:text-[28px]">{title}</h1>
              {intro && <p className="muted mt-1 text-sm">{intro}</p>}
            </div>
            {action}
          </div>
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
    <div className="card stat">
      <span className="muted text-[13px] font-semibold">{label}</span>
      <b>{value}</b>
      {hint && <span className="muted mt-1 block text-xs">{hint}</span>}
    </div>
  );
}

export function LoadState({ loading, error }: { loading: boolean; error: unknown }) {
  if (loading) return <p className="muted p-6">Loading…</p>;
  if (error)
    return (
      <p className="p-6 text-[#991B1B]">
        Could not load this data. {error instanceof Error ? error.message : ""}
      </p>
    );
  return null;
}
