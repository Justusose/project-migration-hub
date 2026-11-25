import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BusinessName } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import {
  connectTenantChannel,
  disconnectTenantChannel,
  fetchMyChannels,
} from "@/lib/storefront-sync";
import type { ChangeEvent, MouseEvent } from "react";

const css =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-danger{background:#B42318;color:#fff}\n.btn-danger:hover{background:#912018;color:#fff}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

type SocialKey = "whatsapp" | "instagram" | "facebook";

type PageState = {
  toast: string;
  biz: string;
  phone: string;
  city: string;
  ap: Record<string, string>;
  ch: string;
  modal: string;
  pTried: boolean;
  savingCh: boolean;
  waPhone: string;
  waPhoneNumberId: string;
  waAccessToken: string;
  waVerifyToken: string;
  waAppSecret: string;
  igAccountId: string;
  igHandle: string;
  igAccessToken: string;
  igVerifyToken: string;
  fbPageId: string;
  fbPageName: string;
  fbAccessToken: string;
  fbVerifyToken: string;
};

const initialState: PageState = {
  toast: "",
  biz: "",
  phone: "",
  city: "",
  ap: {
    receipts: "auto",
    reminders: "ask",
    replies: "auto",
    discounts: "ask",
    broadcasts: "ask",
  },
  ch: "",
  modal: "",
  pTried: false,
  savingCh: false,
  waPhone: "",
  waPhoneNumberId: "",
  waAccessToken: "",
  waVerifyToken: "",
  waAppSecret: "",
  igAccountId: "",
  igHandle: "",
  igAccessToken: "",
  igVerifyToken: "",
  fbPageId: "",
  fbPageName: "",
  fbAccessToken: "",
  fbVerifyToken: "",
};

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({
    meta: [
      { title: "Oja settings" },
      {
        name: "description",
        content: "Manage your business profile, connected channels, approvals, and account.",
      },
      { property: "og:title", content: "Oja settings" },
      {
        property: "og:description",
        content: "Manage your business profile, connected channels, approvals, and account.",
      },
    ],
  }),
  component: SettingsPage,
});

function usePageValues() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [state, updateState] = useState<PageState>(initialState);
  const setState = (patch: Partial<PageState>) =>
    updateState((previous) => ({ ...previous, ...patch }));
  const say = (msg: string) => {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: "" }), 3200);
  };

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) return;
      supabase
        .from("profiles")
        .select("business_name, phone")
        .eq("id", data.user.id)
        .maybeSingle()
        .then(({ data: p }) => {
          if (p) setState({ biz: p.business_name, phone: p.phone });
        });
    });
  }, []);

  const { data: channelsStatus } = useQuery({
    queryKey: ["tenantChannels"],
    queryFn: fetchMyChannels,
  });

  const { data: needsCount = 0 } = useQuery({
    queryKey: ["inboxNeedsCount"],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("mode", "you");
      if (error) return 0;
      return count ?? 0;
    },
  });

  const s = state;
  const biz = s.biz || "";
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const openConnectModal = (k: SocialKey) => {
    if (k === "whatsapp") {
      setState({
        modal: "connect",
        ch: k,
        waPhone: channelsStatus?.whatsapp.displayPhone || s.phone || "",
        waPhoneNumberId: channelsStatus?.whatsapp.phoneNumberId || "",
        waAccessToken: "",
        waVerifyToken: "",
        waAppSecret: "",
      });
    } else if (k === "instagram") {
      setState({
        modal: "connect",
        ch: k,
        igAccountId: channelsStatus?.instagram.accountId || "",
        igHandle: channelsStatus?.instagram.handle || "",
        igAccessToken: "",
        igVerifyToken: "",
      });
    } else {
      setState({
        modal: "connect",
        ch: k,
        fbPageId: channelsStatus?.facebook.pageId || "",
        fbPageName: channelsStatus?.facebook.pageName || "",
        fbAccessToken: "",
        fbVerifyToken: "",
      });
    }
  };

  const channels = [
    {
      k: "whatsapp",
      name: "WhatsApp Business",
      note: channelsStatus?.whatsapp.connected
        ? `Connected (${channelsStatus.whatsapp.displayPhone || "WhatsApp"})${channelsStatus.whatsapp.hasAccessToken ? " · Cloud API token saved" : " · Link mode"}`
        : "Orders, payment reminders, and incoming customer messages",
      status: channelsStatus?.whatsapp.connected ? "Connected" : "Not connected",
      bg: channelsStatus?.whatsapp.connected ? "#E5F2EC" : "#EEF2F0",
      fg: channelsStatus?.whatsapp.connected ? "#0B6048" : "#33423B",
      btn: channelsStatus?.whatsapp.connected ? "Manage" : "Connect",
      secondaryBtn: channelsStatus?.whatsapp.connected ? "Disconnect" : "",
      act: () => openConnectModal("whatsapp"),
      actDisc: () => setState({ modal: "disc", ch: "whatsapp" }),
    },
    {
      k: "instagram",
      name: "Instagram",
      note: channelsStatus?.instagram.connected
        ? `Connected (${channelsStatus.instagram.handle ? `@${channelsStatus.instagram.handle}` : channelsStatus.instagram.accountId})`
        : "Direct messages from your Instagram Professional account",
      status: channelsStatus?.instagram.connected ? "Connected" : "Not connected",
      bg: channelsStatus?.instagram.connected ? "#E5F2EC" : "#EEF2F0",
      fg: channelsStatus?.instagram.connected ? "#0B6048" : "#33423B",
      btn: channelsStatus?.instagram.connected ? "Manage" : "Connect",
      secondaryBtn: channelsStatus?.instagram.connected ? "Disconnect" : "",
      act: () => openConnectModal("instagram"),
      actDisc: () => setState({ modal: "disc", ch: "instagram" }),
    },
    {
      k: "facebook",
      name: "Facebook page",
      note: channelsStatus?.facebook.connected
        ? `Connected (${channelsStatus.facebook.pageName || channelsStatus.facebook.pageId})`
        : "Messenger conversations sent to your Facebook page",
      status: channelsStatus?.facebook.connected ? "Connected" : "Not connected",
      bg: channelsStatus?.facebook.connected ? "#E5F2EC" : "#EEF2F0",
      fg: channelsStatus?.facebook.connected ? "#0B6048" : "#33423B",
      btn: channelsStatus?.facebook.connected ? "Manage" : "Connect",
      secondaryBtn: channelsStatus?.facebook.connected ? "Disconnect" : "",
      act: () => openConnectModal("facebook"),
      actDisc: () => setState({ modal: "disc", ch: "facebook" }),
    },
    {
      k: "chat",
      name: "Website storefront & inquiry form",
      note: channelsStatus?.websiteChat.connected
        ? `Live at ${channelsStatus.websiteChat.shopPath}`
        : "Publish your website to receive orders & inquiries in Inbox",
      status: channelsStatus?.websiteChat.connected ? "Live" : "Unpublished",
      bg: channelsStatus?.websiteChat.connected ? "#E5F2EC" : "#EEF2F0",
      fg: channelsStatus?.websiteChat.connected ? "#0B6048" : "#33423B",
      btn: "Open Website builder",
      secondaryBtn: "",
      act: () => {
        void navigate({ to: "/website" });
      },
      actDisc: () => {},
    },
  ];

  const ap = s.ap;
  const apDefs: [string, string][] = [
    ["receipts", "Send receipts when a payment is matched"],
    ["replies", "Answer common customer questions"],
    ["reminders", "Remind customers about unpaid orders"],
    ["discounts", "Offer discounts to customers"],
    ["broadcasts", "Send messages to groups of customers"],
  ];
  const approvals = apDefs.map((d) => ({
    id: "ap-" + d[0],
    label: d[1],
    value: ap[d[0]],
    on: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setState({ ap: { ...ap, [d[0]]: e.target.value } });
      say("Approval setting saved");
    },
  }));

  const channelNames: Record<string, string> = {
    whatsapp: "WhatsApp Business",
    instagram: "Instagram",
    facebook: "Facebook page",
  };
  const activeChannelName = channelNames[s.ch] || "Channel";

  const titles: Record<string, string> = {
    connect: `Connect ${activeChannelName}`,
    disc: `Disconnect ${activeChannelName}?`,
    plan: "Change plan",
    del: "Delete your account?",
  };
  const bizBad = !!s.pTried && !biz.trim();

  async function saveChannelConnection() {
    const ch = s.ch as SocialKey;
    if (ch !== "whatsapp" && ch !== "instagram" && ch !== "facebook") return;
    setState({ savingCh: true });
    try {
      let payload: Record<string, string>;
      if (ch === "whatsapp") {
        payload = {
          displayPhone: s.waPhone.trim(),
          phoneNumberId: s.waPhoneNumberId.trim(),
          ...(s.waAccessToken.trim() ? { accessToken: s.waAccessToken.trim() } : {}),
          ...(s.waVerifyToken.trim() ? { verifyToken: s.waVerifyToken.trim() } : {}),
          ...(s.waAppSecret.trim() ? { appSecret: s.waAppSecret.trim() } : {}),
        };
      } else if (ch === "instagram") {
        payload = {
          accountId: s.igAccountId.trim(),
          handle: s.igHandle.trim(),
          ...(s.igAccessToken.trim() ? { accessToken: s.igAccessToken.trim() } : {}),
          ...(s.igVerifyToken.trim() ? { verifyToken: s.igVerifyToken.trim() } : {}),
        };
      } else {
        payload = {
          pageId: s.fbPageId.trim(),
          pageName: s.fbPageName.trim(),
          ...(s.fbAccessToken.trim() ? { accessToken: s.fbAccessToken.trim() } : {}),
          ...(s.fbVerifyToken.trim() ? { verifyToken: s.fbVerifyToken.trim() } : {}),
        };
      }

      const res = await connectTenantChannel(ch, payload);
      if (res.error) {
        say(res.error);
        setState({ savingCh: false });
        return;
      }

      if (ch === "whatsapp" && s.waPhone.trim()) {
        const { data: u } = await supabase.auth.getUser();
        if (u.user) {
          await supabase.from("profiles").update({ phone: s.waPhone.trim() }).eq("id", u.user.id);
          setState({ phone: s.waPhone.trim() });
        }
      }

      await qc.invalidateQueries({ queryKey: ["tenantChannels"] });
      await qc.invalidateQueries({ queryKey: ["profile"] });
      setState({ savingCh: false, modal: "" });
      say(`${activeChannelName} connected`);
    } catch {
      setState({ savingCh: false });
      say(`Could not connect ${activeChannelName}.`);
    }
  }

  async function confirmDisc() {
    const ch = s.ch as SocialKey;
    if (ch !== "whatsapp" && ch !== "instagram" && ch !== "facebook") return;
    setState({ savingCh: true });
    const res = await disconnectTenantChannel(ch);
    setState({ savingCh: false, modal: "" });
    if (res.error) {
      say(res.error);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["tenantChannels"] });
    say(`${activeChannelName} disconnected`);
  }

  const webhookUrlForActive =
    s.ch === "whatsapp"
      ? `${origin}${channelsStatus?.whatsapp.webhookPath || "/api/webhooks/whatsapp"}`
      : `${origin}${channelsStatus?.instagram.webhookPath || "/api/webhooks/meta"}`;

  return {
    toast: s.toast || "",
    needsCount,
    biz,
    phone: s.phone || "",
    city: s.city || "",
    bizErr: bizBad,
    bizCls: bizBad ? "field field-bad" : "field",
    onBiz: (e: ChangeEvent<HTMLInputElement>) => setState({ biz: e.target.value }),
    onPhone: (e: ChangeEvent<HTMLInputElement>) => setState({ phone: e.target.value }),
    onCity: (e: ChangeEvent<HTMLInputElement>) => setState({ city: e.target.value }),
    saveProfile: () => {
      if (!biz.trim()) {
        setState({ pTried: true });
        return;
      }
      setState({ pTried: false });
      supabase.auth.getUser().then(({ data }) => {
        if (!data.user) return;
        supabase
          .from("profiles")
          .update({ business_name: biz.trim(), phone: (s.phone || "").trim() })
          .eq("id", data.user.id)
          .then(async ({ error }) => {
            await qc.invalidateQueries({ queryKey: ["profile"] });
            await qc.invalidateQueries({ queryKey: ["tenantChannels"] });
            say(error ? "Could not save: " + error.message : "Profile saved");
          });
      });
    },
    channels,
    approvals,
    openPlan: () => setState({ modal: "plan" }),
    inviteSoon: () => say("Teammate accounts come after early access"),
    exportData: () => say("Export prepared (preview only, nothing was downloaded)"),
    openDelete: () => setState({ modal: "del" }),
    modal: !!s.modal,
    modalTitle: titles[s.modal] || "",
    mConnect: s.modal === "connect",
    mDisc: s.modal === "disc",
    mPlan: s.modal === "plan",
    mDel: s.modal === "del",
    activeCh: s.ch,
    discName: activeChannelName,
    savingCh: s.savingCh,
    webhookUrlForActive,
    hasSavedWaToken: Boolean(channelsStatus?.whatsapp.hasAccessToken),
    hasSavedIgToken: Boolean(channelsStatus?.instagram.hasAccessToken),
    hasSavedFbToken: Boolean(channelsStatus?.facebook.hasAccessToken),
    copyWebhook: () => {
      if (navigator.clipboard && webhookUrlForActive) {
        void navigator.clipboard.writeText(webhookUrlForActive);
        say("Business webhook URL copied");
      }
    },
    s,
    setState,
    saveChannelConnection,
    confirmDisc,
    confirmDelete: () => {
      setState({ modal: "" });
      say("Preview only. Nothing was deleted.");
    },
    closeModal: () => setState({ modal: "" }),
    stop: (e: MouseEvent) => e.stopPropagation(),
  };
}

function SignOutButton() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={async () => {
        await qc.cancelQueries();
        qc.clear();
        await supabase.auth.signOut();
        void navigate({ to: "/signin", replace: true });
      }}
    >
      Sign out
    </button>
  );
}

function SettingsPage() {
  const v = usePageValues();
  return (
    <>
      <style>{css}</style>
      <div
        style={{
          position: "relative",
          display: "flex",
          flexWrap: "wrap",
          minHeight: "1400px",
          background: "#F4F7F5",
        }}
      >
        <aside className="side dark">
          <Link
            to="/"
            aria-label="Oja home"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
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
                fontWeight: "700",
                fontSize: "22px",
              }}
            >
              Oja
            </span>
          </Link>
          <nav aria-label="App" style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
            <Link className="nav" to="/dashboard">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3.5" y="3.5" width="7" height="8" rx="1.5"></rect>
                <rect x="13.5" y="3.5" width="7" height="5" rx="1.5"></rect>
                <rect x="13.5" y="11.5" width="7" height="9" rx="1.5"></rect>
                <rect x="3.5" y="14.5" width="7" height="6" rx="1.5"></rect>
              </svg>
              <span>Dashboard</span>
            </Link>
            <Link className="nav" to="/inbox">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 5h16v11H9l-5 4z"></path>
              </svg>
              <span style={{ flex: "1" }}>Inbox</span>
              {v.needsCount > 0 && (
                <span
                  style={{
                    background: "#F4B63F",
                    color: "#412402",
                    borderRadius: "999px",
                    fontSize: "12px",
                    fontWeight: "700",
                    padding: "2px 8px",
                  }}
                >
                  {v.needsCount}
                </span>
              )}
            </Link>
            <Link className="nav" to="/orders">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 8l8-4 8 4v8l-8 4-8-4z"></path>
                <path d="M4 8l8 4 8-4M12 12v8"></path>
              </svg>
              <span>Orders</span>
            </Link>
            <Link className="nav" to="/customers">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="9" cy="8.5" r="3.2"></circle>
                <path d="M3.5 19c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5"></path>
                <circle cx="17" cy="9.5" r="2.5"></circle>
                <path d="M16.5 14.2c2.4.1 3.8 1.6 4.3 4.3"></path>
              </svg>
              <span>Customers</span>
            </Link>
            <Link className="nav" to="/website">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9"></circle>
                <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"></path>
              </svg>
              <span>Website</span>
            </Link>
            <Link className="nav" to="/follow-ups">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 3L10 14"></path>
                <path d="M21 3l-7 18-4-7-7-4z"></path>
              </svg>
              <span>Follow-ups</span>
            </Link>
            <Link className="nav" to="/insights">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 20V11M12 20V5M19 20v-7"></path>
              </svg>
              <span>Insights</span>
            </Link>
            <Link className="nav nav-on" aria-current="page" to="/settings">
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3"></circle>
                <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"></path>
              </svg>
              <span>Settings</span>
            </Link>
          </nav>
          <div
            style={{
              marginTop: "28px",
              borderTop: "1px solid rgba(255,255,255,0.16)",
              padding: "18px 14px 0",
            }}
          >
            <BusinessName />
            <Link
              to="/signin"
              style={{
                display: "inline-block",
                marginTop: "14px",
                color: "#F4B63F",
                fontWeight: "600",
                fontSize: "14px",
                textDecoration: "underline",
              }}
            >
              Sign out
            </Link>
          </div>
        </aside>

        <main
          style={{
            flex: "999 1 560px",
            minWidth: "0",
            boxSizing: "border-box",
            padding: "32px 36px 64px",
          }}
        >
          <header style={{ marginBottom: "22px" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
              }}
            >
              <h1 style={{ fontSize: "32px", lineHeight: "1.15", fontWeight: "700" }}>Settings</h1>
              <SignOutButton />
            </div>
            <p style={{ marginTop: "6px", fontSize: "16px", color: "#4B5B54" }}>
              Manage your business profile, connected social channels, and account preferences.
            </p>
          </header>

          {v.toast && (
            <p
              role="status"
              style={{
                marginBottom: "18px",
                background: "#0E1B16",
                color: "#fff",
                borderRadius: "10px",
                padding: "12px 16px",
                fontSize: "15px",
              }}
            >
              {v.toast}
            </p>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "900px" }}>
            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Business profile</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                Oja uses this on your public shop and customer WhatsApp links.
              </p>
              <div style={{ marginTop: "18px", display: "flex", flexWrap: "wrap", gap: "18px" }}>
                <div
                  style={{
                    flex: "1 1 260px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <label htmlFor="s-biz" style={{ fontWeight: "600", fontSize: "15px" }}>
                    Business name
                  </label>
                  <input
                    id="s-biz"
                    className={v.bizCls}
                    type="text"
                    value={v.biz}
                    onChange={v.onBiz}
                  />
                  {v.bizErr && (
                    <p role="alert" style={{ fontSize: "14px", color: "#B42318" }}>
                      Enter your business name.
                    </p>
                  )}
                </div>
                <div
                  style={{
                    flex: "1 1 260px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <label htmlFor="s-phone" style={{ fontWeight: "600", fontSize: "15px" }}>
                    WhatsApp number
                  </label>
                  <input
                    id="s-phone"
                    className="field"
                    type="text"
                    inputMode="tel"
                    value={v.phone}
                    onChange={v.onPhone}
                  />
                </div>
                <div
                  style={{
                    flex: "1 1 260px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <label htmlFor="s-city" style={{ fontWeight: "600", fontSize: "15px" }}>
                    City
                  </label>
                  <input
                    id="s-city"
                    className="field"
                    type="text"
                    value={v.city}
                    onChange={v.onCity}
                  />
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ marginTop: "18px" }}
                onClick={v.saveProfile}
              >
                Save profile
              </button>
            </section>

            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Connected channels</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                Connect your own business WhatsApp, Instagram, and Facebook accounts so customer
                messages and replies route strictly to your business Inbox.
              </p>
              <div style={{ marginTop: "14px", display: "flex", flexDirection: "column" }}>
                {v.channels.map((c, index) => (
                  <Fragment key={index}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "10px 16px",
                        padding: "16px 0",
                        borderTop: "1px solid #E5ECE8",
                      }}
                    >
                      <div style={{ flex: "1 1 220px", minWidth: "0" }}>
                        <p style={{ fontWeight: "600", fontSize: "16px" }}>{c.name}</p>
                        <p style={{ marginTop: "2px", fontSize: "14px", color: "#4B5B54" }}>
                          {c.note}
                        </p>
                      </div>
                      <span className="tag" style={{ background: c.bg, color: c.fg }}>
                        {c.status}
                      </span>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={c.act}>
                        {c.btn}
                      </button>
                      {c.secondaryBtn && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: "#B42318", borderColor: "#E0A29B" }}
                          onClick={c.actDisc}
                        >
                          {c.secondaryBtn}
                        </button>
                      )}
                    </div>
                  </Fragment>
                ))}
              </div>
            </section>

            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Approvals</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                Choose what Oja prepares automatically and what waits for your tap.
              </p>
              <div style={{ marginTop: "14px", display: "flex", flexDirection: "column" }}>
                {v.approvals.map((a, index) => (
                  <Fragment key={index}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "10px 16px",
                        padding: "14px 0",
                        borderTop: "1px solid #E5ECE8",
                      }}
                    >
                      <div style={{ flex: "1 1 240px", minWidth: "0" }}>
                        <label htmlFor={a.id} style={{ fontWeight: "600", fontSize: "15px" }}>
                          {a.label}
                        </label>
                      </div>
                      <select
                        id={a.id}
                        className="field"
                        style={{ flex: "0 1 220px" }}
                        value={a.value}
                        onChange={a.on}
                      >
                        <option value="ask">Ask me first</option>
                        <option value="auto">Do it automatically</option>
                      </select>
                    </div>
                  </Fragment>
                ))}
              </div>
            </section>

            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Plan and billing</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                See your current workspace plan.
              </p>
              <div
                style={{
                  marginTop: "16px",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <div>
                  <p style={{ fontWeight: "600", fontSize: "17px" }}>Early access</p>
                  <p style={{ marginTop: "2px", fontSize: "14px", color: "#4B5B54" }}>
                    Pricing for small businesses is not announced yet.
                  </p>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={v.openPlan}>
                  Change plan
                </button>
              </div>
            </section>

            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Team</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                Let teammates help run your business.
              </p>
              <div
                style={{
                  marginTop: "16px",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <p style={{ fontSize: "15px", color: "#33423B" }}>
                  You are the only person on this account.
                </p>
                <button type="button" className="btn btn-ghost btn-sm" onClick={v.inviteSoon}>
                  Invite a teammate
                </button>
              </div>
            </section>

            <section className="card" style={{ padding: "26px" }}>
              <h2 style={{ fontSize: "21px", fontWeight: "700" }}>Privacy and data</h2>
              <p
                style={{ marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54" }}
              >
                Your business data stays isolated to your account.
              </p>
              <div style={{ marginTop: "16px", display: "flex", flexWrap: "wrap", gap: "12px" }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={v.exportData}>
                  Export my data
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ color: "#B42318", borderColor: "#E0A29B" }}
                  onClick={v.openDelete}
                >
                  Delete my account and data
                </button>
              </div>
            </section>
          </div>

          {v.modal && (
            <div
              style={{
                position: "absolute",
                left: "0",
                top: "0",
                right: "0",
                bottom: "0",
                zIndex: "50",
                background: "rgba(14,27,22,0.45)",
                display: "flex",
                justifyContent: "center",
                alignItems: "flex-start",
                padding: "0 16px",
                boxSizing: "border-box",
              }}
              onClick={v.closeModal}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label={v.modalTitle}
                onClick={v.stop}
                style={{
                  position: "sticky",
                  top: "40px",
                  marginTop: "40px",
                  width: "540px",
                  maxWidth: "100%",
                  boxSizing: "border-box",
                  background: "#fff",
                  borderRadius: "16px",
                  padding: "28px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "14px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <h2 style={{ fontSize: "22px", lineHeight: "1.2", fontWeight: "700" }}>
                    {v.modalTitle}
                  </h2>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={v.closeModal}>
                    Close
                  </button>
                </div>

                {v.mConnect && (
                  <>
                    <div
                      style={{
                        background: "#F4FAF7",
                        border: "1px solid #B7D8C9",
                        borderRadius: "10px",
                        padding: "12px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "6px",
                      }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: "600", color: "#08392C" }}>
                        Your business webhook Callback URL
                      </span>
                      <code
                        style={{
                          fontSize: "12px",
                          wordBreak: "break-all",
                          color: "#0E1B16",
                        }}
                      >
                        {v.webhookUrlForActive}
                      </code>
                      <div
                        style={{
                          display: "flex",
                          gap: "8px",
                          alignItems: "center",
                          flexWrap: "wrap",
                        }}
                      >
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={v.copyWebhook}
                        >
                          Copy webhook URL
                        </button>
                        <span style={{ fontSize: "12px", color: "#4B5B54" }}>
                          Paste this in Meta Developer Console so messages route only to your Inbox.
                        </span>
                      </div>
                    </div>

                    {v.activeCh === "whatsapp" && (
                      <>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Business WhatsApp number
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="tel"
                            placeholder="e.g. 0803 123 4567"
                            value={v.s.waPhone}
                            onChange={(e) => v.setState({ waPhone: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Meta Phone Number ID (from WhatsApp API Setup)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="e.g. 123456789012345"
                            value={v.s.waPhoneNumberId}
                            onChange={(e) => v.setState({ waPhoneNumberId: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          WhatsApp Cloud API Access Token (optional, stored on server)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="password"
                            placeholder={
                              v.hasSavedWaToken
                                ? "Token saved — leave blank to keep current"
                                : "Paste Meta permanent access token"
                            }
                            value={v.s.waAccessToken}
                            onChange={(e) => v.setState({ waAccessToken: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Custom Webhook Verify Token (optional)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="Leave blank to use platform Verify Token"
                            value={v.s.waVerifyToken}
                            onChange={(e) => v.setState({ waVerifyToken: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Custom Meta App Secret (optional, for your own Meta App)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="password"
                            placeholder="Leave blank to use platform App Secret"
                            value={v.s.waAppSecret}
                            onChange={(e) => v.setState({ waAppSecret: e.target.value })}
                          />
                        </label>
                      </>
                    )}

                    {v.activeCh === "instagram" && (
                      <>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Instagram Professional Account ID
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="e.g. 17841400000000000"
                            value={v.s.igAccountId}
                            onChange={(e) => v.setState({ igAccountId: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Instagram handle
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="e.g. @mybrand.ng"
                            value={v.s.igHandle}
                            onChange={(e) => v.setState({ igHandle: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Instagram / Page Access Token (stored on server)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="password"
                            placeholder={
                              v.hasSavedIgToken
                                ? "Token saved — leave blank to keep current"
                                : "Paste Meta Page access token"
                            }
                            value={v.s.igAccessToken}
                            onChange={(e) => v.setState({ igAccessToken: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Custom Webhook Verify Token (optional)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="Leave blank to use platform Verify Token"
                            value={v.s.igVerifyToken}
                            onChange={(e) => v.setState({ igVerifyToken: e.target.value })}
                          />
                        </label>
                      </>
                    )}

                    {v.activeCh === "facebook" && (
                      <>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Facebook Page ID
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="e.g. 102938475610293"
                            value={v.s.fbPageId}
                            onChange={(e) => v.setState({ fbPageId: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Facebook Page name
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="e.g. Amaka Fashion Store"
                            value={v.s.fbPageName}
                            onChange={(e) => v.setState({ fbPageName: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Facebook Page Access Token (stored on server)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="password"
                            placeholder={
                              v.hasSavedFbToken
                                ? "Token saved — leave blank to keep current"
                                : "Paste Meta Page access token"
                            }
                            value={v.s.fbAccessToken}
                            onChange={(e) => v.setState({ fbAccessToken: e.target.value })}
                          />
                        </label>
                        <label style={{ fontWeight: "600", fontSize: "14px" }}>
                          Custom Webhook Verify Token (optional)
                          <input
                            className="field"
                            style={{ marginTop: "6px" }}
                            type="text"
                            placeholder="Leave blank to use platform Verify Token"
                            value={v.s.fbVerifyToken}
                            onChange={(e) => v.setState({ fbVerifyToken: e.target.value })}
                          />
                        </label>
                      </>
                    )}

                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={v.savingCh}
                      onClick={() => {
                        void v.saveChannelConnection();
                      }}
                    >
                      {v.savingCh ? "Saving..." : "Save & connect"}
                    </button>
                  </>
                )}

                {v.mDisc && (
                  <>
                    <p style={{ fontSize: "16px", lineHeight: "1.6", color: "#33423B" }}>
                      Oja will stop routing and replying to messages for {v.discName}. Past
                      conversations stay in your Inbox.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={v.savingCh}
                        onClick={() => {
                          void v.confirmDisc();
                        }}
                      >
                        {v.savingCh ? "Disconnecting..." : "Disconnect"}
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={v.closeModal}>
                        Cancel
                      </button>
                    </div>
                  </>
                )}

                {v.mPlan && (
                  <>
                    <div
                      style={{
                        border: "1.5px solid #0B7A5A",
                        borderRadius: "12px",
                        padding: "16px",
                      }}
                    >
                      <p style={{ fontWeight: "700", fontSize: "17px" }}>Early access</p>
                      <p style={{ marginTop: "4px", fontSize: "15px", color: "#33423B" }}>
                        Your current plan.
                      </p>
                    </div>
                    <button type="button" className="btn btn-ghost" onClick={v.closeModal}>
                      Close
                    </button>
                  </>
                )}

                {v.mDel && (
                  <>
                    <p style={{ fontSize: "16px", lineHeight: "1.6", color: "#33423B" }}>
                      This would permanently delete your account, website, customers and orders. In
                      this preview, nothing is deleted.
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}>
                      <button type="button" className="btn btn-danger" onClick={v.confirmDelete}>
                        Delete everything (preview)
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={v.closeModal}>
                        Keep my account
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </>
  );
}
