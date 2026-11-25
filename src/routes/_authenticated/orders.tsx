import { Fragment, useState } from "react";
import type { ChangeEvent, CSSProperties, MouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { BusinessName, useProfile } from "@/components/app-shell";
import { normalizeNigerianWhatsApp } from "@/lib/storefront-types";
import { appendMessageToCustomerInbox, sendWhatsAppOrBuildLink } from "@/lib/storefront-sync";

function BusinessLabel() {
  const { data } = useProfile();
  return <>{data?.business_name || ""}</>;
}

const css =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap}\n.tabbtn{min-height:44px;padding:0 16px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;color:#0E1B16}\ntable{border-collapse:collapse;width:100%;min-width:640px}\nth{text-align:left;font-size:13px;font-weight:600;color:#4B5B54;padding:12px 16px;border-bottom:1px solid #E5ECE8;background:#FAFCFB}\ntd{padding:14px 16px;border-bottom:1px solid #EEF3F0;font-size:15px;vertical-align:middle}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

function toStyle(value: string): CSSProperties {
  return Object.fromEntries(
    (value || "")
      .split(";")
      .filter(Boolean)
      .map((part) => {
        const colon = part.indexOf(":");
        return [
          part
            .slice(0, colon)
            .trim()
            .replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()),
          part.slice(colon + 1).trim(),
        ];
      }),
  ) as CSSProperties;
}

export const Route = createFileRoute("/_authenticated/orders")({
  head: () => ({
    meta: [
      { title: "Oja orders" },
      { name: "description", content: "Track orders, payments, receipts and deliveries." },
      { property: "og:title", content: "Oja orders" },
      { property: "og:description", content: "Track orders, payments, receipts and deliveries." },
    ],
  }),
  component: Orders,
});

interface ReminderBoxState {
  orderId: string;
  phone: string;
  finalMessage: string;
  whatsappUrl: string | null;
  paymentUrl: string | null;
  sentViaCloudApi: boolean;
  cloudApiError?: string | undefined;
}

interface OrdersPageState {
  toast?: string;
  tab?: string;
  sel?: string;
  receipt?: boolean;
  newOpen?: boolean;
  nTried?: boolean;
  nCust?: string;
  nPhone?: string;
  nItem?: string;
  nQty?: string;
  remSending?: boolean;
  remPhone?: string;
  remPhoneInput?: string;
  reminderBox?: ReminderBoxState | null;
}

const STATUS_LABELS: Record<string, [string, string, string]> = {
  awaiting: ["Awaiting payment", "#FFF1D6", "#7A4A00"],
  paid: ["Paid", "#E5F2EC", "#0B6048"],
  delivery: ["In delivery", "#E3EEFB", "#164A8A"],
  delivered: ["Delivered", "#EEF2F0", "#33423B"],
};

const STATUS_RANK: Record<string, number> = {
  awaiting: 0,
  paid: 1,
  delivery: 2,
  delivered: 3,
};

function Orders() {
  const [state, updateState] = useState<OrdersPageState>({});
  const setState = (patch: Partial<OrdersPageState>) =>
    updateState((previous) => ({ ...previous, ...patch }));
  const qc = useQueryClient();
  const { data: dbOrders } = useQuery({
    queryKey: ["orders"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("order_number", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const { data: dbProducts } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("created_at");
      if (error) throw error;
      return data;
    },
  });

  const { data: dbCustomers } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error } = await supabase.from("customers").select("id,name,phone");
      if (error) throw error;
      return data;
    },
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

  const fmt = (n: number) => "₦" + n.toLocaleString("en-US");
  function say(msg: string) {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: "" }), 3200);
  }
  function renderVals() {
    const s = state;
    const all = (dbOrders || []).map((o) => ({
      dbId: o.id,
      num: o.order_number,
      id: "#" + o.order_number,
      customer: o.customer_name,
      items: o.items,
      total: o.total,
      status: o.status,
      ch: o.channel,
    }));
    const tab = s.tab || "all";
    const tabDefs = [
      ["all", "All"],
      ["awaiting", "Awaiting payment"],
      ["paid", "Paid"],
      ["delivery", "In delivery"],
      ["delivered", "Delivered"],
    ] as const;
    const count = (k: string) =>
      k === "all" ? all.length : all.filter((o) => o.status === k).length;
    const tabs = tabDefs.map((d) => ({
      label: d[1],
      count: count(d[0]),
      pressed: (tab === d[0] ? "true" : "false") as "true" | "false",
      style: tab === d[0] ? "background:#0B7A5A;color:#fff;border-color:#0B7A5A" : "",
      pick: () => setState({ tab: d[0] }),
    }));
    const shown = tab === "all" ? all : all.filter((o) => o.status === tab);
    const rows = shown.map((o) => {
      const badge = STATUS_LABELS[o.status] ?? ["Awaiting payment", "#FFF1D6", "#7A4A00"];
      return {
        id: o.id,
        customer: o.customer,
        items: o.items,
        total: fmt(o.total),
        label: badge[0],
        bg: badge[1],
        fg: badge[2],
        open: () => setState({ sel: o.id, receipt: false, reminderBox: null, remPhone: "" }),
      };
    });
    const sel = all.find((o) => o.id === s.sel);
    const matchedCustomer = sel
      ? (dbCustomers || []).find(
          (c) => c.name.trim().toLowerCase() === sel.customer.trim().toLowerCase(),
        )
      : null;
    const customerPhone =
      s.remPhone !== undefined && s.remPhone !== "" ? s.remPhone : matchedCustomer?.phone || "";
    const st = sel ? sel.status : "";
    const rank = STATUS_RANK[st] || 0;
    const tl: Array<{ text: string }> = [];
    if (sel) {
      tl.push({ text: "Order created from " + sel.ch });
      tl.push({ text: "Payment link sent" });
      if (rank >= 1) tl.push({ text: "Payment received and matched" });
      if (rank >= 2) tl.push({ text: "Delivery booked" });
      if (rank >= 3) tl.push({ text: "Delivered to customer" });
    }
    const set = async (status: string, msg: string) => {
      if (!sel) return;
      const { error } = await supabase.from("orders").update({ status }).eq("id", sel.dbId);
      if (error) {
        say("Could not update order: " + error.message);
        return;
      }
      await qc.invalidateQueries({ queryKey: ["orders"] });
      setState({ receipt: false });
      say(msg);
    };
    const sendReminder = async (overridePhone?: string) => {
      if (!sel || s.remSending) return;
      const activePhone = (overridePhone !== undefined ? overridePhone : customerPhone).trim();
      setState({ remSending: true });
      try {
        const baseMsg =
          "Hi " +
          sel.customer +
          ", a gentle reminder that order " +
          sel.id +
          " (" +
          sel.items +
          ") is awaiting payment of " +
          fmt(sel.total) +
          ".";
        const { data, error } = await sendWhatsAppOrBuildLink({
          customerName: sel.customer,
          customerPhone: activePhone || undefined,
          message: baseMsg,
          orderNumber: sel.num,
          itemsSummary: sel.items,
          amount: sel.total,
          attachPaystackLink: true,
        });
        if (error || !data) {
          say(error || "Could not prepare reminder.");
          setState({ remSending: false });
          return;
        }
        await supabase.from("follow_ups").insert({
          customer_name: sel.customer,
          kind: "Payment reminder",
          message: data.finalMessage,
          status: data.sentViaCloudApi ? "sent" : "draft",
          scheduled_for: data.sentViaCloudApi ? new Date().toISOString() : null,
        });
        await appendMessageToCustomerInbox({
          customerName: sel.customer,
          body: data.finalMessage,
          sender: "you",
          channel: "WhatsApp",
          mode: "oja",
        });
        await qc.invalidateQueries({ queryKey: ["follow_ups"] });
        await qc.invalidateQueries({ queryKey: ["conversations"] });
        await qc.invalidateQueries({ queryKey: ["messages"] });
        setState({
          remSending: false,
          reminderBox: {
            orderId: sel.id,
            phone: activePhone,
            finalMessage: data.finalMessage,
            whatsappUrl: data.whatsappUrl,
            paymentUrl: data.paymentUrl,
            sentViaCloudApi: data.sentViaCloudApi,
            cloudApiError: data.cloudApiError,
          },
        });
        say(
          data.sentViaCloudApi
            ? "Payment reminder sent on WhatsApp!"
            : data.whatsappUrl
              ? "Reminder ready — click Open in WhatsApp below."
              : "Add customer WhatsApp phone below to send.",
        );
      } catch (err) {
        setState({ remSending: false });
        say(err instanceof Error ? err.message : "Could not send reminder.");
      }
    };
    const saveCustomerPhoneAndRefresh = async () => {
      if (!sel) return;
      const phone = (s.remPhoneInput || "").trim();
      if (!phone) {
        say("Enter a WhatsApp number");
        return;
      }
      if (matchedCustomer) {
        await supabase.from("customers").update({ phone }).eq("id", matchedCustomer.id);
      } else {
        await supabase.from("customers").insert({ name: sel.customer, phone, channel: "WhatsApp" });
      }
      await qc.invalidateQueries({ queryKey: ["customerPhones"] });
      await qc.invalidateQueries({ queryKey: ["customers"] });
      setState({ remPhone: phone, remPhoneInput: "" });
      await sendReminder(phone);
    };
    const prices = Object.fromEntries((dbProducts || []).map((p) => [p.name, p.price]));
    const nItem = s.nItem || ((dbProducts || [])[0]?.name ?? "");
    const nQty = parseInt(s.nQty || "1", 10) || 1;
    const nCust = s.nCust || "";
    const nPhone = s.nPhone || "";
    const nBad = !!s.nTried && !nCust.trim();
    const reminderBox =
      s.reminderBox && sel && s.reminderBox.orderId === sel.id ? s.reminderBox : null;
    const liveWaDigits = normalizeNigerianWhatsApp(reminderBox?.phone || customerPhone);
    const reminderWaUrl =
      reminderBox?.whatsappUrl ||
      (liveWaDigits && reminderBox?.finalMessage
        ? "https://wa.me/" + liveWaDigits + "?text=" + encodeURIComponent(reminderBox.finalMessage)
        : null);
    const selBadge = STATUS_LABELS[st] ?? ["Awaiting payment", "#FFF1D6", "#7A4A00"];
    return {
      toast: s.toast || "",
      needsCount,
      tabs,
      rows,
      empty: shown.length === 0,
      drawerOpen: !!sel,
      selId: sel ? sel.id : "",
      selCustomer: sel ? sel.customer : "",
      selPhone: customerPhone,
      selItems: sel ? sel.items : "",
      selChannel: sel ? sel.ch : "",
      selTotal: sel ? fmt(sel.total) : "",
      selFirst: sel ? (sel.customer.split(" ")[0] ?? sel.customer) : "",
      selLabel: sel ? selBadge[0] : "",
      selBg: sel ? selBadge[1] : "",
      selFg: sel ? selBadge[2] : "",
      timeline: tl,
      showReceipt: !!s.receipt,
      isAwaiting: st === "awaiting",
      isPaid: st === "paid",
      isDelivery: st === "delivery",
      isDelivered: st === "delivered",
      remSending: !!s.remSending,
      reminderBox,
      reminderWaUrl,
      remPhoneInput: s.remPhoneInput || "",
      onRemPhoneInput: (e: ChangeEvent<HTMLInputElement>) =>
        setState({ remPhoneInput: e.target.value }),
      saveCustomerPhoneAndRefresh,
      copyReminder: () => {
        if (reminderBox?.finalMessage && navigator.clipboard) {
          void navigator.clipboard.writeText(reminderBox.finalMessage);
          say("Reminder message copied");
        }
      },
      remind: () => {
        void sendReminder();
      },
      markPaid: () => {
        void set("paid", "Payment matched. Receipt sent.");
      },
      bookDelivery: () => {
        void set("delivery", "Delivery booked");
      },
      markDelivered: () => {
        void set("delivered", "Marked as delivered");
      },
      toggleReceipt: () => setState({ receipt: !s.receipt }),
      closeDrawer: () => setState({ sel: "", receipt: false, reminderBox: null }),
      stop: (e: MouseEvent) => e.stopPropagation(),
      newOpen: !!s.newOpen,
      openNew: () => setState({ newOpen: true }),
      closeNew: () => setState({ newOpen: false, nTried: false }),
      nCust,
      nPhone,
      nQty: s.nQty || "1",
      nItem,
      nCustErr: nBad,
      nCustCls: nBad ? "field field-bad" : "field",
      nTotal: fmt((prices[nItem] || 0) * nQty),
      onNCust: (e: ChangeEvent<HTMLInputElement>) => setState({ nCust: e.target.value }),
      onNPhone: (e: ChangeEvent<HTMLInputElement>) => setState({ nPhone: e.target.value }),
      onNItem: (e: ChangeEvent<HTMLSelectElement>) => setState({ nItem: e.target.value }),
      onNQty: (e: ChangeEvent<HTMLInputElement>) => setState({ nQty: e.target.value }),
      createOrder: () => {
        if (!nCust.trim()) {
          setState({ nTried: true });
          return;
        }
        if (!nItem) {
          say("Add a product on the Website page first");
          return;
        }
        const num = all.reduce((m, o) => Math.max(m, o.num), 1000) + 1;
        supabase
          .from("orders")
          .insert({
            order_number: num,
            customer_name: nCust.trim(),
            items: nItem + " x" + nQty,
            total: (prices[nItem] || 0) * nQty,
            status: "awaiting",
            channel: "Manual",
          })
          .then(async ({ error }) => {
            if (error) {
              say("Could not create order: " + error.message);
              return;
            }
            if (nPhone.trim()) {
              const existingC = (dbCustomers || []).find(
                (c) => c.name.trim().toLowerCase() === nCust.trim().toLowerCase(),
              );
              if (existingC) {
                await supabase
                  .from("customers")
                  .update({ phone: nPhone.trim() })
                  .eq("id", existingC.id);
              } else {
                await supabase
                  .from("customers")
                  .insert({ name: nCust.trim(), phone: nPhone.trim(), channel: "Manual" });
              }
              await qc.invalidateQueries({ queryKey: ["customerPhones"] });
            }
            await qc.invalidateQueries({ queryKey: ["orders"] });
            setState({
              newOpen: false,
              nCust: "",
              nPhone: "",
              nQty: "1",
              nTried: false,
              tab: "all",
            });
            say("Order #" + num + " created");
          });
      },
    };
  }
  const v = renderVals();
  return (
    <>
      <style>{css}</style>
      <div
        style={{
          position: "relative",
          display: "flex",
          flexWrap: "wrap",
          minHeight: "1200px",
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
            <Link className="nav nav-on" aria-current="page" to="/orders">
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
            <Link className="nav" to="/settings">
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
          <header
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "16px",
              marginBottom: "22px",
            }}
          >
            <div>
              <h1 style={{ fontSize: "32px", lineHeight: "1.15", fontWeight: "700" }}>Orders</h1>
              <p style={{ marginTop: "6px", fontSize: "16px", color: "#4B5B54" }}>
                What it is for: follow every order from payment to delivery.
              </p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={v.openNew}>
              + New order
            </button>
          </header>

          {Boolean(v.toast) && (
            <>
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
            </>
          )}

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "18px" }}>
            {v.tabs.map((t, index) => (
              <Fragment key={index}>
                <button
                  type="button"
                  className="tabbtn"
                  aria-pressed={t.pressed}
                  onClick={t.pick}
                  style={toStyle(t.style)}
                >
                  {t.label} ({t.count})
                </button>
              </Fragment>
            ))}
          </div>

          <div className="card" style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Items</th>
                  <th scope="col">Total</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span style={{ position: "absolute", left: "-9999px" }}>Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r, index) => (
                  <Fragment key={index}>
                    <tr>
                      <td style={{ fontWeight: "600" }}>{r.id}</td>
                      <td>{r.customer}</td>
                      <td style={{ color: "#33423B" }}>{r.items}</td>
                      <td style={{ fontWeight: "600" }}>{r.total}</td>
                      <td>
                        <span className="tag" style={{ background: r.bg, color: r.fg }}>
                          {r.label}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={r.open}>
                          Open
                        </button>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
            {Boolean(v.empty) && (
              <>
                <p style={{ padding: "24px 16px", fontSize: "15px", color: "#4B5B54" }}>
                  No orders in this view.
                </p>
              </>
            )}
          </div>

          {Boolean(v.drawerOpen) && (
            <>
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
                  justifyContent: "flex-end",
                }}
                onClick={v.closeDrawer}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Order details"
                  onClick={v.stop}
                  style={{
                    position: "sticky",
                    top: "0",
                    alignSelf: "flex-start",
                    width: "480px",
                    maxWidth: "100%",
                    minHeight: "900px",
                    boxSizing: "border-box",
                    background: "#fff",
                    padding: "28px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "18px",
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
                    <h2 style={{ fontSize: "24px", fontWeight: "700" }}>Order {v.selId}</h2>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={v.closeDrawer}>
                      Close
                    </button>
                  </div>
                  <span
                    className="tag"
                    style={{ alignSelf: "flex-start", background: v.selBg, color: v.selFg }}
                  >
                    {v.selLabel}
                  </span>
                  <div
                    style={{
                      border: "1px solid #E5ECE8",
                      borderRadius: "12px",
                      padding: "16px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                      fontSize: "15px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                      <span style={{ color: "#4B5B54" }}>Customer</span>
                      <span style={{ fontWeight: "600" }}>{v.selCustomer}</span>
                    </div>
                    {Boolean(v.selPhone) && (
                      <div
                        style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}
                      >
                        <span style={{ color: "#4B5B54" }}>WhatsApp</span>
                        <span style={{ fontWeight: "600" }}>{v.selPhone}</span>
                      </div>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                      <span style={{ color: "#4B5B54" }}>Items</span>
                      <span style={{ fontWeight: "600", textAlign: "right" }}>{v.selItems}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "10px" }}>
                      <span style={{ color: "#4B5B54" }}>From</span>
                      <span style={{ fontWeight: "600" }}>{v.selChannel}</span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                        borderTop: "1px solid #E5ECE8",
                        paddingTop: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Total</span>
                      <span style={{ fontWeight: "700" }}>{v.selTotal}</span>
                    </div>
                  </div>
                  <div>
                    <h3 style={{ fontSize: "17px", fontWeight: "700" }}>Timeline</h3>
                    <div
                      style={{
                        marginTop: "10px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px",
                      }}
                    >
                      {v.timeline.map((e, index) => (
                        <Fragment key={index}>
                          <div
                            style={{
                              display: "flex",
                              gap: "12px",
                              alignItems: "baseline",
                              fontSize: "15px",
                              lineHeight: "1.4",
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                flex: "0 0 10px",
                                width: "10px",
                                height: "10px",
                                borderRadius: "50%",
                                background: "#0B7A5A",
                              }}
                            ></span>
                            <span>{e.text}</span>
                          </div>
                        </Fragment>
                      ))}
                    </div>
                  </div>
                  {Boolean(v.showReceipt) && (
                    <>
                      <div
                        style={{
                          border: "1.5px dashed #9FD0BD",
                          background: "#F6FBF8",
                          borderRadius: "12px",
                          padding: "16px",
                          fontSize: "15px",
                          lineHeight: "1.6",
                        }}
                      >
                        <p style={{ fontWeight: "700" }}>Receipt (preview)</p>
                        <p>
                          <BusinessLabel /> · Order {v.selId}
                        </p>
                        <p>{v.selItems}</p>
                        <p style={{ fontWeight: "600" }}>
                          Paid {v.selTotal}. Thank you, {v.selFirst}!
                        </p>
                      </div>
                    </>
                  )}
                  {v.reminderBox && (
                    <>
                      <div
                        style={{
                          border: "1px solid #B7D8C9",
                          background: "#F4FAF7",
                          borderRadius: "12px",
                          padding: "14px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "10px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            flexWrap: "wrap",
                          }}
                        >
                          <strong style={{ fontSize: "14px", color: "#08392C" }}>
                            {v.reminderBox.sentViaCloudApi
                              ? "Sent automatically on WhatsApp"
                              : v.reminderWaUrl
                                ? "WhatsApp payment reminder ready"
                                : "Customer phone needed for WhatsApp"}
                          </strong>
                          {Boolean(v.reminderBox.paymentUrl) && (
                            <span
                              className="tag"
                              style={{ background: "#E5F2EC", color: "#0B6048" }}
                            >
                              Paystack link included
                            </span>
                          )}
                        </div>
                        {Boolean(v.reminderBox.cloudApiError) && (
                          <p style={{ fontSize: "13px", color: "#7A4A00" }}>
                            {v.reminderBox.cloudApiError} Use the WhatsApp link below instead.
                          </p>
                        )}
                        <p
                          style={{
                            fontSize: "13px",
                            lineHeight: "1.5",
                            color: "#0E1B16",
                            whiteSpace: "pre-wrap",
                            background: "#fff",
                            border: "1px solid #DCE6E0",
                            borderRadius: "8px",
                            padding: "10px",
                          }}
                        >
                          {v.reminderBox.finalMessage}
                        </p>
                        {!v.reminderWaUrl && (
                          <>
                            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                              <input
                                className="field"
                                style={{ flex: "1 1 180px", minHeight: "40px", fontSize: "14px" }}
                                type="tel"
                                placeholder="e.g. 0803 123 4567"
                                value={v.remPhoneInput}
                                onChange={v.onRemPhoneInput}
                              />
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  void v.saveCustomerPhoneAndRefresh();
                                }}
                              >
                                Save & build link
                              </button>
                            </div>
                          </>
                        )}
                        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                          {v.reminderWaUrl && (
                            <a
                              href={v.reminderWaUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-primary btn-sm"
                            >
                              Open in WhatsApp
                            </a>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={v.copyReminder}
                          >
                            Copy message
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", marginTop: "6px" }}>
                    {Boolean(v.isAwaiting) && (
                      <>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={v.remSending}
                          onClick={v.remind}
                        >
                          {v.remSending ? "Preparing reminder..." : "Send payment reminder"}
                        </button>
                        <button type="button" className="btn btn-ghost" onClick={v.markPaid}>
                          Match a payment manually
                        </button>
                      </>
                    )}
                    {Boolean(v.isPaid) && (
                      <>
                        <button type="button" className="btn btn-primary" onClick={v.bookDelivery}>
                          Book delivery
                        </button>
                        <button type="button" className="btn btn-ghost" onClick={v.toggleReceipt}>
                          Preview receipt
                        </button>
                      </>
                    )}
                    {Boolean(v.isDelivery) && (
                      <>
                        <button type="button" className="btn btn-primary" onClick={v.markDelivered}>
                          Mark as delivered
                        </button>
                      </>
                    )}
                    {Boolean(v.isDelivered) && (
                      <>
                        <button type="button" className="btn btn-ghost" onClick={v.toggleReceipt}>
                          Preview receipt
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {Boolean(v.newOpen) && (
            <>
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
                onClick={v.closeNew}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="New order"
                  onClick={v.stop}
                  style={{
                    position: "sticky",
                    top: "60px",
                    marginTop: "60px",
                    width: "500px",
                    maxWidth: "100%",
                    boxSizing: "border-box",
                    background: "#fff",
                    borderRadius: "16px",
                    padding: "28px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "18px",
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
                    <h2 style={{ fontSize: "24px", fontWeight: "700" }}>New order</h2>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={v.closeNew}>
                      Close
                    </button>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label htmlFor="n-cust" style={{ fontWeight: "600", fontSize: "15px" }}>
                      Customer name
                    </label>
                    <input
                      id="n-cust"
                      className={v.nCustCls}
                      type="text"
                      placeholder="e.g. Amaka Obi"
                      value={v.nCust}
                      onChange={v.onNCust}
                    />
                    {Boolean(v.nCustErr) && (
                      <>
                        <p role="alert" style={{ fontSize: "14px", color: "#B42318" }}>
                          Enter the customer's name.
                        </p>
                      </>
                    )}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label htmlFor="n-phone" style={{ fontWeight: "600", fontSize: "15px" }}>
                      Customer WhatsApp / phone (optional)
                    </label>
                    <input
                      id="n-phone"
                      className="field"
                      type="tel"
                      placeholder="e.g. 0803 123 4567"
                      value={v.nPhone}
                      onChange={v.onNPhone}
                    />
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label htmlFor="n-item" style={{ fontWeight: "600", fontSize: "15px" }}>
                      Product
                    </label>
                    <select id="n-item" className="field" value={v.nItem} onChange={v.onNItem}>
                      {(dbProducts || []).map((p) => (
                        <option key={p.id} value={p.name}>
                          {p.name} ({fmt(p.price)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <label htmlFor="n-qty" style={{ fontWeight: "600", fontSize: "15px" }}>
                      Quantity
                    </label>
                    <input
                      id="n-qty"
                      className="field"
                      type="text"
                      inputMode="numeric"
                      value={v.nQty}
                      onChange={v.onNQty}
                    />
                  </div>
                  <p style={{ fontSize: "16px", fontWeight: "600" }}>Total: {v.nTotal}</p>
                  <button type="button" className="btn btn-primary" onClick={v.createOrder}>
                    Create order and send payment link
                  </button>
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </>
  );
}
