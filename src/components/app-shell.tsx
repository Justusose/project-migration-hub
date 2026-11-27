import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LogOut, Menu, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useStorefrontSyncOnMount } from "@/lib/storefront-sync";

export const appCss =
  "\nbody{margin:0;font-family:'Plus Jakarta Sans','Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Plus Jakarta Sans','Space Grotesk',system-ui,sans-serif;margin:0;letter-spacing:-0.015em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\nbutton,input,select,textarea{font-family:inherit}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:44px;padding:0 18px;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;border:0;text-decoration:none}\n.btn:disabled{opacity:.6;cursor:default}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:38px;padding:0 14px;font-size:13px;border-radius:8px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:44px;border:1.5px solid #8DA197;border-radius:10px;padding:0 12px;font-size:15px;color:#0E1B16;background:#fff}\ntextarea.field{padding:10px 12px;min-height:88px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.22);outline-offset:0}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#E5F2EC;color:#0B6048;white-space:nowrap}\n.tag-warn{background:#FFF1D6;color:#7A4A00}\n.muted{color:#4B5B54}\n.row{display:flex;flex-wrap:wrap;gap:12px}\n.convo{display:block;width:100%;box-sizing:border-box;text-align:left;border:0;border-bottom:1px solid #E5ECE8;background:#fff;padding:14px 16px;cursor:pointer}\n.convo:hover{background:#F4F9F6}\n.tabbtn{min-height:40px;padding:0 14px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:13px;cursor:pointer;color:#0E1B16}\n.tabbtn[aria-pressed=true]{background:#0B7A5A;color:#fff;border-color:#0B7A5A}\ntable{border-collapse:collapse;width:100%}\nth{text-align:left;font-size:13px;font-weight:600;color:#4B5B54;padding:12px 16px;border-bottom:1px solid #E5ECE8;background:#FAFCFB}\ntd{padding:12px 16px;border-bottom:1px solid #EEF3F0;font-size:14px}\n.stat{flex:1 1 180px;padding:18px 20px}\n.stat b{display:block;font-size:26px;margin-top:6px;font-variant-numeric:tabular-nums}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:2px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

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
      <p className="text-[15px] font-semibold text-white truncate">
        {data?.business_name || "Your business"}
      </p>
      <p className="mt-0.5 text-xs text-[#B4C8BF] truncate">{data?.full_name || ""}</p>
    </>
  );
}

const links = [
  ["/dashboard", "Dashboard"],
  ["/inbox", "Inbox"],
  ["/orders", "Orders"],
  ["/payments", "Payments"],
  ["/customers", "Customers"],
  ["/website", "Storefront Setup"],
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
      <div className="min-h-screen bg-[#F4F7F5] lg:flex">
        {/* Compact mobile/tablet top bar (<= 56px tall, well under 15% cap) */}
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 bg-[#08392C] px-4 text-white lg:hidden">
          <Link
            to="/"
            aria-label="Oja home"
            className="inline-flex items-center gap-2.5 text-white no-underline"
          >
            <svg width="28" height="28" viewBox="0 0 34 34" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#0B7A5A" />
              <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" />
              <circle cx="25" cy="9" r="3" fill="#F4B63F" />
            </svg>
            <span className="text-lg font-bold tracking-tight whitespace-nowrap">Oja</span>
          </Link>
          <div className="flex items-center gap-2">
            {needsCount > 0 && (
              <Link
                to="/inbox"
                className="rounded-md bg-[#F4B63F] px-2.5 py-1 text-xs font-bold text-[#412402] whitespace-nowrap"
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
            className="fixed inset-0 z-40 bg-black/45 lg:hidden"
            onClick={() => setDrawerOpen(false)}
          >
            <aside
              className="dark flex h-full w-72 max-w-[85vw] flex-col justify-between bg-[#08392C] p-5 text-white"
              onClick={(e) => e.stopPropagation()}
            >
              <div>
                <div className="flex items-center justify-between pb-5">
                  <Link
                    to="/"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex items-center gap-2.5 text-white no-underline"
                  >
                    <svg width="30" height="30" viewBox="0 0 34 34" aria-hidden="true">
                      <rect width="34" height="34" rx="9" fill="#0B7A5A" />
                      <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" />
                      <circle cx="25" cy="9" r="3" fill="#F4B63F" />
                    </svg>
                    <span className="text-xl font-bold">Oja</span>
                  </Link>
                  <button
                    type="button"
                    aria-label="Close navigation"
                    onClick={() => setDrawerOpen(false)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 text-white"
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
                      className="flex min-h-[44px] items-center justify-between rounded-lg px-3.5 text-[15px] font-medium text-[#D3E4DC] hover:bg-white/10 hover:text-white"
                      activeProps={{
                        className:
                          "flex min-h-[44px] items-center justify-between rounded-lg px-3.5 text-[15px] font-semibold bg-white/15 text-white",
                        "aria-current": "page",
                      }}
                    >
                      <span>{label}</span>
                      {to === "/inbox" && needsCount > 0 && (
                        <span className="rounded-md bg-[#F4B63F] px-2 py-0.5 text-xs font-bold text-[#412402] tabular-nums">
                          {needsCount}
                        </span>
                      )}
                    </Link>
                  ))}
                </nav>
              </div>
              <div className="border-t border-white/15 pt-4">
                <BusinessName />
                <button
                  type="button"
                  onClick={() => {
                    setDrawerOpen(false);
                    void signOut();
                  }}
                  className="mt-3 inline-flex min-h-[40px] w-full items-center gap-2 rounded-lg bg-white/10 px-3 text-sm font-medium text-[#F4B63F] hover:bg-white/15"
                >
                  <LogOut size={16} />
                  <span>Sign out</span>
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Desktop fixed-width sticky sidebar */}
        <aside className="dark hidden lg:flex lg:w-[248px] lg:shrink-0 lg:flex-col lg:justify-between lg:bg-[#08392C] lg:px-4 lg:py-6 lg:sticky lg:top-0 lg:h-screen">
          <div>
            <Link
              to="/"
              aria-label="Oja home"
              className="flex items-center gap-2.5 px-3.5 pb-5 text-white no-underline"
            >
              <svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true">
                <rect width="34" height="34" rx="9" fill="#0B7A5A" />
                <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" />
                <circle cx="25" cy="9" r="3" fill="#F4B63F" />
              </svg>
              <span className="text-[22px] font-bold tracking-tight">Oja</span>
            </Link>
            <nav aria-label="App" className="flex flex-col gap-1">
              {links.map(([to, label]) => (
                <Link
                  key={to}
                  to={to}
                  className="flex min-h-[44px] items-center justify-between rounded-lg px-3.5 text-[15px] font-medium text-[#D3E4DC] transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap"
                  activeProps={{
                    className:
                      "flex min-h-[44px] items-center justify-between rounded-lg px-3.5 text-[15px] font-semibold bg-white/15 text-white whitespace-nowrap",
                    "aria-current": "page",
                  }}
                >
                  <span>{label}</span>
                  {to === "/inbox" && needsCount > 0 && (
                    <span className="rounded-md bg-[#F4B63F] px-2 py-0.5 text-xs font-bold text-[#412402] tabular-nums">
                      {needsCount}
                    </span>
                  )}
                </Link>
              ))}
            </nav>
          </div>
          <div className="border-t border-white/15 px-3.5 pt-4">
            <BusinessName />
            <button
              type="button"
              onClick={() => {
                void signOut();
              }}
              className="mt-3 inline-flex min-h-[38px] w-full items-center gap-2 rounded-lg bg-white/10 px-3 text-xs font-semibold text-[#F4B63F] hover:bg-white/15"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          </div>
        </aside>

        <main
          className={
            fullBleed
              ? "flex-1 min-w-0 flex flex-col"
              : "flex-1 min-w-0 px-4 py-6 sm:px-6 lg:px-9 lg:py-8 pb-16"
          }
        >
          {!fullBleed && (
            <header className="mb-4 sm:mb-5 space-y-1.5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0E1B16] min-w-0">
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
