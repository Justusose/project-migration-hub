import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Menu, X } from "lucide-react";
import { SellibooLogo } from "@/components/selliboo-brand";
import { supabase } from "@/integrations/supabase/client";
import { useStorefrontSyncOnMount } from "@/lib/storefront-sync";

export const appCss =
  "\nbody{margin:0;font-family:'Plus Jakarta Sans',system-ui,sans-serif;color:#16132B;background:#F7F6FC}\nh1,h2,h3{font-family:'Plus Jakarta Sans',system-ui,sans-serif;margin:0;letter-spacing:-0.015em}\np{margin:0}\na{color:#6039F5;text-decoration:none}\nbutton,input,select,textarea{font-family:inherit}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:44px;padding:0 18px;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;border:0;text-decoration:none;transition:background-color 150ms ease,border-color 150ms ease}\n.btn:disabled{opacity:.6;cursor:default}\n.btn-primary{background:#6039F5;color:#fff}\n.btn-primary:hover{background:#4C26DC;color:#fff}\n.btn-ghost{background:#fff;color:#16132B;border:1.5px solid #C6C0DE}\n.btn-ghost:hover{background:#F7F6FC;color:#16132B}\n.btn-sm{min-height:38px;padding:0 14px;font-size:13px;border-radius:8px}\n.card{background:#fff;border:1px solid #E5E2F5;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:44px;border:1.5px solid #C6C0DE;border-radius:10px;padding:0 12px;font-size:15px;color:#16132B;background:#fff}\ntextarea.field{padding:10px 12px;min-height:88px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#6039F5;outline:3px solid rgba(96,57,245,0.18);outline-offset:0}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#F2EEFE;color:#4C26DC;white-space:nowrap}\n.tag-warn{background:#FEF3C7;color:#92400E}\n.muted{color:#524E6E}\n.row{display:flex;flex-wrap:wrap;gap:12px}\n.convo{display:block;width:100%;box-sizing:border-box;text-align:left;border:0;border-bottom:1px solid #ECE9F8;background:#fff;padding:14px 16px;cursor:pointer}\n.convo:hover{background:#F7F6FC}\n.tabbtn{min-height:40px;padding:0 14px;border:1.5px solid #C6C0DE;background:#fff;border-radius:10px;font-weight:600;font-size:13px;cursor:pointer;color:#16132B}\n.tabbtn[aria-pressed=true]{background:#6039F5;color:#fff;border-color:#6039F5}\ntable{border-collapse:collapse;width:100%}\nth{text-align:left;font-size:13px;font-weight:600;color:#524E6E;padding:12px 16px;border-bottom:1px solid #E5E2F5;background:#F7F6FC}\ntd{padding:12px 16px;border-bottom:1px solid #F1EFF9;font-size:14px}\n.stat{flex:1 1 180px;padding:18px 20px}\n.stat b{display:block;font-size:26px;margin-top:6px;font-variant-numeric:tabular-nums}\n:focus-visible{outline:3px solid #6039F5;outline-offset:2px}\n.dark :focus-visible{outline-color:#D8FA78}\n";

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
  const { data } = useProfile();
  return (
    <>
      <p className="truncate text-[15px] font-semibold text-white">
        {data?.business_name || "Your business"}
      </p>
      <p className="mt-0.5 truncate text-xs text-[#C8C3E6]">{data?.full_name || ""}</p>
    </>
  );
}

const links = [
  ["/dashboard", "Dashboard"],
  ["/inbox", "Inbox"],
  ["/orders", "Orders"],
  ["/payments", "Payments"],
  ["/customers", "Customers"],
  ["/website", "Storefront Settings"],
  ["/catalog", "Catalog"],
  ["/follow-ups", "Follow-ups"],
  ["/insights", "Insights"],
  ["/settings", "Settings"],
] as const;

export function AppShell({
  title,
  intro,
  fullBleed = false,
  headerAction,
  children,
}: {
  title: string;
  intro?: string;
  fullBleed?: boolean;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data: needsCount = 0 } = useQuery({
    queryKey: ["inboxNeedsCount"],
    refetchInterval: 20000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("mode", "you");
      if (error) return 0;
      return count ?? 0;
    },
  });

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/signin", replace: true });
  }

  return (
    <>
      <style>{appCss}</style>
      <div className="min-h-screen bg-[#F7F6FC] text-[#16132B] lg:flex">
        {/* Compact mobile/tablet top bar */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-white/10 bg-[#16132B] px-4 text-[#F7F6FC] lg:hidden">
          <Link
            to="/"
            aria-label="selliboo home"
            className="inline-flex items-center text-white no-underline"
          >
            <SellibooLogo light className="h-6 w-auto" />
          </Link>
          <div className="flex items-center gap-2">
            {needsCount > 0 && (
              <Link
                to="/inbox"
                className="rounded-lg bg-[#D8FA78] px-2.5 py-1 text-xs font-bold text-[#16132B] whitespace-nowrap tabular-nums"
              >
                {needsCount} Inbox
              </Link>
            )}
            <button
              type="button"
              aria-label={drawerOpen ? "Close menu" : "Open menu"}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen((o) => !o)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20"
            >
              {drawerOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </header>

        {/* Mobile/tablet slide-over drawer */}
        {drawerOpen && (
          <div
            className="fixed inset-0 z-40 bg-[#16132B]/60 backdrop-blur-[1px] lg:hidden"
            onClick={() => setDrawerOpen(false)}
          >
            <aside
              className="dark flex h-full w-72 max-w-[85vw] flex-col justify-between border-r border-white/10 bg-[#16132B] p-5 text-[#F7F6FC]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="overflow-y-auto">
                <div className="flex items-center justify-between pb-5">
                  <Link
                    to="/"
                    aria-label="selliboo home"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex items-center text-white no-underline"
                  >
                    <SellibooLogo light className="h-6 w-auto" />
                  </Link>
                  <button
                    type="button"
                    aria-label="Close navigation"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20"
                  >
                    <X size={18} />
                  </button>
                </div>
                <nav aria-label="App navigation" className="flex flex-col gap-1">
                  {links.map(([to, label]) => (
                    <Link
                      key={to}
                      to={to}
                      onClick={() => setDrawerOpen(false)}
                      className="flex min-h-[44px] items-center justify-between rounded-xl px-3.5 text-[15px] font-medium text-[#C8C3E6] transition-colors hover:bg-white/10 hover:text-white"
                      activeProps={{
                        className:
                          "flex min-h-[44px] items-center justify-between rounded-xl px-3.5 text-[15px] font-semibold bg-[#6039F5] text-white",
                        "aria-current": "page",
                      }}
                    >
                      <span>{label}</span>
                      {to === "/inbox" && needsCount > 0 && (
                        <span className="rounded-md bg-[#D8FA78] px-2 py-0.5 text-xs font-bold text-[#16132B] tabular-nums">
                          {needsCount}
                        </span>
                      )}
                    </Link>
                  ))}
                </nav>
              </div>
              <div className="border-t border-white/10 pt-4">
                <BusinessName />
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    void signOut();
                  }}
                  className="mt-3 inline-flex min-h-[42px] w-full items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 text-sm font-medium text-[#D8FA78] transition-colors hover:bg-white/10"
                >
                  <LogOut size={16} />
                  <span>Sign out</span>
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Desktop fixed-width sticky sidebar */}
        <aside className="dark hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-[252px] lg:shrink-0 lg:flex-col lg:justify-between lg:border-r lg:border-white/10 lg:bg-[#16132B] lg:px-4 lg:py-6">
          <div className="overflow-y-auto no-scrollbar">
            <Link
              to="/"
              aria-label="selliboo home"
              className="flex items-center px-3.5 pb-6 text-white no-underline"
            >
              <SellibooLogo light className="h-7 w-auto" />
            </Link>
            <nav aria-label="App" className="flex flex-col gap-1">
              {links.map(([to, label]) => (
                <Link
                  key={to}
                  to={to}
                  className="flex min-h-[44px] items-center justify-between rounded-xl px-3.5 text-[15px] font-medium text-[#C8C3E6] transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap"
                  activeProps={{
                    className:
                      "flex min-h-[44px] items-center justify-between rounded-xl px-3.5 text-[15px] font-semibold bg-[#6039F5] text-white whitespace-nowrap",
                    "aria-current": "page",
                  }}
                >
                  <span>{label}</span>
                  {to === "/inbox" && needsCount > 0 && (
                    <span className="rounded-md bg-[#D8FA78] px-2 py-0.5 text-xs font-bold text-[#16132B] tabular-nums">
                      {needsCount}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
          </div>
          <div className="border-t border-white/10 px-3.5 pt-4">
            <BusinessName />
            <button
              type="button"
              onClick={() => {
                void signOut();
              }}
              className="mt-3 inline-flex min-h-[40px] w-full cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-[#D8FA78] transition-colors hover:bg-white/10"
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
              : "flex-1 min-w-0 px-4 py-6 pb-16 sm:px-6 lg:px-9 lg:py-8"
          }
        >
          {!fullBleed && (
            <header className="mb-4 space-y-1.5 sm:mb-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h1 className="min-w-0 text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">
                  {title}
                </h1>
                {headerAction && (
                  <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">
                    {headerAction}
                  </div>
                )}
              </div>
              {intro && (
                <p className="muted hidden max-w-3xl text-sm sm:block sm:text-base">{intro}</p>
              )}
            </header>
          )}
          {children}
        </main>
      </div>
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted px-4 py-5 text-sm">{children}</p>;
}
