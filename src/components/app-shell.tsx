import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { useStorefrontSyncOnMount } from "@/lib/storefront-sync";

export const appCss =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn:disabled{opacity:.6;cursor:default}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\ntextarea.field{padding:12px 14px;min-height:96px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#E5F2EC;color:#0B6048;white-space:nowrap}\n.tag-warn{background:#FFF1D6;color:#7A4A00}\n.muted{color:#4B5B54}\n.row{display:flex;flex-wrap:wrap;gap:12px}\n.convo{display:block;width:100%;box-sizing:border-box;text-align:left;border:0;border-bottom:1px solid #E5ECE8;background:#fff;padding:14px 16px;cursor:pointer}\n.convo:hover{background:#F4F9F6}\n.tabbtn{min-height:44px;padding:0 16px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;color:#0E1B16}\n.tabbtn[aria-pressed=true]{background:#0B7A5A;color:#fff;border-color:#0B7A5A}\ntable{border-collapse:collapse;width:100%}\nth{text-align:left;font-size:13px;font-weight:600;color:#4B5B54;padding:12px 16px;border-bottom:1px solid #E5ECE8;background:#FAFCFB}\ntd{padding:12px 16px;border-bottom:1px solid #EEF3F0;font-size:15px}\n.stat{flex:1 1 180px;padding:18px 20px}\n.stat b{display:block;font-family:'Space Grotesk',sans-serif;font-size:28px;margin-top:6px}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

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
      <p style={{ color: "#fff", fontWeight: 600, fontSize: 15 }}>
        {data?.business_name || "Your business"}
      </p>
      <p style={{ marginTop: 2, color: "#B4C8BF", fontSize: 13 }}>{data?.full_name || ""}</p>
    </>
  );
}

const links = [
  ["/dashboard", "Dashboard"],
  ["/inbox", "Inbox"],
  ["/orders", "Orders"],
  ["/customers", "Customers"],
  ["/website", "Website"],
  ["/follow-ups", "Follow-ups"],
  ["/insights", "Insights"],
  ["/settings", "Settings"],
] as const;

export function AppShell({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <>
      <style>{appCss}</style>
      <div style={{ display: "flex", flexWrap: "wrap", minHeight: "100vh", background: "#F4F7F5" }}>
        <aside className="side dark">
          <Link
            to="/"
            aria-label="Oja home"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              color: "#fff",
              padding: "4px 14px 18px",
            }}
          >
            <svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#0B7A5A"></rect>
              <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle>
              <circle cx="25" cy="9" r="3" fill="#F4B63F"></circle>
            </svg>
            <span
              style={{
                fontFamily: "'Space Grotesk',system-ui,sans-serif",
                fontWeight: 700,
                fontSize: 22,
              }}
            >
              Oja
            </span>
          </Link>
          <nav aria-label="App" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {links.map(([to, label]) => (
              <Link
                key={to}
                to={to}
                className="nav"
                activeProps={{ className: "nav nav-on", "aria-current": "page" }}
              >
                {label}
              </Link>
            ))}
          </nav>
          <div
            style={{
              marginTop: 28,
              borderTop: "1px solid rgba(255,255,255,0.16)",
              padding: "18px 14px 0",
            }}
          >
            <BusinessName />
          </div>
        </aside>
        <main
          style={{
            flex: "999 1 560px",
            minWidth: 0,
            boxSizing: "border-box",
            padding: "32px 36px 64px",
          }}
        >
          <header style={{ marginBottom: 22 }}>
            <h1 style={{ fontSize: 32, lineHeight: 1.15, fontWeight: 700 }}>{title}</h1>
            <p className="muted" style={{ marginTop: 6, fontSize: 16 }}>
              {intro}
            </p>
          </header>
          {children}
        </main>
      </div>
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="muted" style={{ padding: "20px 16px", fontSize: 15 }}>
      {children}
    </p>
  );
}
