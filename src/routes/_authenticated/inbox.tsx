import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira } from "@/components/app-shell";
import { normalizeNigerianWhatsApp } from "@/lib/storefront-types";
import {
  reconcilePendingStorefrontItems,
  sendChannelReply,
  sendWhatsAppOrBuildLink,
} from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/inbox")({
  head: () => ({
    meta: [
      { title: "Oja inbox" },
      { name: "description", content: "Keep every customer conversation in one place." },
      { property: "og:title", content: "Oja inbox" },
      { property: "og:description", content: "Keep every customer conversation in one place." },
    ],
  }),
  component: Inbox,
});

const ago = (d: string) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 6e4);
  return m < 1
    ? "just now"
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} hr ago`
        : new Date(d).toLocaleDateString("en-GB");
};

function Inbox() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"all" | "needs">("all");
  const [sel, setSel] = useState<string>("");
  const [draft, setDraft] = useState("");
  const [sender, setSender] = useState<"you" | "customer">("you");
  const [toast, setToast] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [nName, setNName] = useState("");
  const [nPhone, setNPhone] = useState("");
  const [nCh, setNCh] = useState("WhatsApp");
  const [nMsg, setNMsg] = useState("");
  const [orderOpen, setOrderOpen] = useState(false);
  const [oProd, setOProd] = useState("");
  const [oQty, setOQty] = useState("1");
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(""), 2800);
  };

  const { data: convs = [], isLoading } = useQuery({
    queryKey: ["conversations"],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select("*")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("created_at");
      if (error) throw error;
      return data;
    },
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error } = await supabase.from("customers").select("id,name,phone");
      if (error) throw error;
      return data;
    },
  });

  const current = convs.find((c) => c.id === sel) ?? convs[0];
  const currentCustomer = current
    ? customers.find(
        (c) => c.name.trim().toLowerCase() === current.customer_name.trim().toLowerCase(),
      )
    : undefined;
  const currentPhone = currentCustomer?.phone || "";
  const currentWaDigits = normalizeNigerianWhatsApp(currentPhone);
  const liveDraftWaUrl =
    currentWaDigits && draft.trim()
      ? `https://wa.me/${currentWaDigits}?text=${encodeURIComponent(draft.trim())}`
      : null;

  const { data: msgs = [] } = useQuery({
    enabled: !!current,
    queryKey: ["messages", current?.id],
    refetchInterval: 15000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .eq("conversation_id", current!.id)
        .order("created_at");
      if (error) throw error;
      return data;
    },
  });
  const { data: stats } = useQuery({
    enabled: !!current,
    queryKey: ["custStats", current?.customer_name],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("total,status")
        .eq("customer_name", current!.customer_name);
      if (error) throw error;
      return {
        orders: data.length,
        spent: data.filter((o) => o.status !== "awaiting").reduce((a, o) => a + o.total, 0),
      };
    },
  });

  const needs = convs.filter((c) => c.mode === "you");
  const shown = tab === "needs" ? needs : convs;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["conversations"] });
    qc.invalidateQueries({ queryKey: ["messages"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
  };

  async function syncNow() {
    setSyncing(true);
    try {
      const count = await reconcilePendingStorefrontItems();
      refresh();
      await qc.invalidateQueries({ queryKey: ["orders"] });
      await qc.invalidateQueries({ queryKey: ["customers"] });
      await qc.invalidateQueries({ queryKey: ["customerPhones"] });
      say(count > 0 ? `Synced ${count} new message${count > 1 ? "s" : ""}` : "Inbox refreshed");
    } catch {
      say("Could not sync right now");
    } finally {
      setSyncing(false);
    }
  }

  async function savePhone() {
    if (!current || !phoneInput.trim()) {
      say("Enter a WhatsApp number");
      return;
    }
    const phone = phoneInput.trim();
    if (currentCustomer) {
      await supabase.from("customers").update({ phone }).eq("id", currentCustomer.id);
    } else {
      await supabase
        .from("customers")
        .insert({ name: current.customer_name, phone, channel: current.channel });
    }
    setPhoneInput("");
    await qc.invalidateQueries({ queryKey: ["customerPhones"] });
    await qc.invalidateQueries({ queryKey: ["customers"] });
    say("WhatsApp number saved");
  }

  async function send() {
    if (!current) return;
    const body = draft.trim();
    if (!body) {
      say("Type a message first");
      return;
    }
    const { error } = await supabase
      .from("messages")
      .insert({ conversation_id: current.id, sender, body });
    if (error) {
      say("Could not save: " + error.message);
      return;
    }
    await supabase
      .from("conversations")
      .update({
        mode: sender === "customer" ? "you" : current.mode,
        updated_at: new Date().toISOString(),
      })
      .eq("id", current.id);

    if (sender === "you" && (current.channel === "Instagram" || current.channel === "Facebook")) {
      const res = await sendChannelReply({
        channel: current.channel,
        customerName: current.customer_name,
        message: body,
      });
      setDraft("");
      setLastWaUrl(null);
      refresh();
      say(res.delivered ? `Reply sent on ${current.channel} & saved` : res.reason || "Reply saved");
      return;
    }

    if (sender === "you" && currentPhone) {
      const { data } = await sendWhatsAppOrBuildLink({
        customerName: current.customer_name,
        customerPhone: currentPhone,
        message: body,
      });
      setDraft("");
      refresh();
      if (data?.sentViaCloudApi) {
        setLastWaUrl(null);
        say("Reply sent on WhatsApp & saved");
        return;
      }
      setLastWaUrl(data?.whatsappUrl ?? null);
      say(
        data?.cloudApiError
          ? "Saved. Click Open WhatsApp below to send."
          : "Saved — click Open WhatsApp to send.",
      );
      return;
    }

    setDraft("");
    setLastWaUrl(null);
    refresh();
    say("Message saved");
  }
  async function setMode(mode: string) {
    if (!current) return;
    const { error } = await supabase.from("conversations").update({ mode }).eq("id", current.id);
    if (error) {
      say(error.message);
      return;
    }
    refresh();
    say(mode === "you" ? "Marked as needing you" : "Marked as handled");
  }
  async function create() {
    if (!nName.trim()) {
      say("Enter the customer name");
      return;
    }
    const { data, error } = await supabase
      .from("conversations")
      .insert({ customer_name: nName.trim(), channel: nCh, mode: "you" })
      .select()
      .single();
    if (error) {
      say(error.message);
      return;
    }
    if (nMsg.trim())
      await supabase
        .from("messages")
        .insert({ conversation_id: data.id, sender: "customer", body: nMsg.trim() });
    if (nPhone.trim()) {
      const existing = customers.find(
        (c) => c.name.trim().toLowerCase() === nName.trim().toLowerCase(),
      );
      if (existing) {
        await supabase.from("customers").update({ phone: nPhone.trim() }).eq("id", existing.id);
      } else {
        await supabase
          .from("customers")
          .insert({ name: nName.trim(), phone: nPhone.trim(), channel: nCh });
      }
      await qc.invalidateQueries({ queryKey: ["customerPhones"] });
    }
    setNewOpen(false);
    setNName("");
    setNPhone("");
    setNMsg("");
    setSel(data.id);
    refresh();
    say("Conversation added");
  }
  async function createOrder() {
    if (!current) return;
    const p = products.find((x) => x.id === oProd) ?? products[0];
    if (!p) {
      say("Add a product on the Website page first");
      return;
    }
    const qty = Math.max(1, parseInt(oQty, 10) || 1);
    const { data: last } = await supabase
      .from("orders")
      .select("order_number")
      .order("order_number", { ascending: false })
      .limit(1);
    const { error } = await supabase.from("orders").insert({
      order_number: (last?.[0]?.order_number ?? 1000) + 1,
      customer_name: current.customer_name,
      items: `${qty} × ${p.name}`,
      total: p.price * qty,
      channel: current.channel,
    });
    if (error) {
      say(error.message);
      return;
    }
    setOrderOpen(false);
    qc.invalidateQueries({ queryKey: ["orders"] });
    qc.invalidateQueries({ queryKey: ["custStats"] });
    say("Order created for " + current.customer_name);
  }

  return (
    <AppShell title="Inbox" intro="Every customer order, inquiry, and WhatsApp chat in one place.">
      {toast && (
        <p
          role="status"
          style={{
            marginBottom: 18,
            background: "#0E1B16",
            color: "#fff",
            borderRadius: 10,
            padding: "12px 16px",
          }}
        >
          {toast}
        </p>
      )}
      <div className="row" style={{ alignItems: "flex-start", gap: 18 }}>
        <section className="card" style={{ flex: "1 1 300px", overflow: "hidden" }}>
          <div style={{ display: "flex", gap: 8, padding: 14, flexWrap: "wrap" }}>
            <button
              type="button"
              className="tabbtn"
              aria-pressed={tab === "all"}
              onClick={() => setTab("all")}
            >
              All ({convs.length})
            </button>
            <button
              type="button"
              className="tabbtn"
              aria-pressed={tab === "needs"}
              onClick={() => setTab("needs")}
            >
              Needs you ({needs.length})
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setNewOpen(true)}
            >
              New chat
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={syncing}
              onClick={() => {
                void syncNow();
              }}
            >
              {syncing ? "Syncing…" : "Refresh"}
            </button>
          </div>
          {isLoading ? (
            <Empty>Loading…</Empty>
          ) : shown.length === 0 ? (
            <Empty>
              {tab === "needs"
                ? "Nothing needs you right now."
                : "No conversations yet. Storefront orders, WhatsApp messages, and new chats appear here."}
            </Empty>
          ) : (
            shown.map((c) => (
              <button
                key={c.id}
                type="button"
                className="convo"
                aria-current={c.id === current?.id}
                style={{ background: c.id === current?.id ? "#EAF4EF" : "#fff" }}
                onClick={() => {
                  setSel(c.id);
                  setLastWaUrl(null);
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <b>{c.customer_name}</b>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {ago(c.updated_at)}
                  </span>
                </div>
                <div style={{ marginTop: 8, display: "flex", gap: 6 }}>
                  <span className="tag">{c.channel}</span>
                  <span className={c.mode === "you" ? "tag tag-warn" : "tag"}>
                    {c.mode === "you" ? "Needs you" : "Handled"}
                  </span>
                </div>
              </button>
            ))
          )}
        </section>
        {current && (
          <section className="card" style={{ flex: "2 1 420px" }}>
            <div
              style={{
                padding: "18px 22px",
                borderBottom: "1px solid #E5ECE8",
                display: "flex",
                flexWrap: "wrap",
                gap: 12,
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div>
                <h2 style={{ fontSize: 20 }}>{current.customer_name}</h2>
                <p className="muted">
                  via {current.channel}
                  {currentPhone ? ` · ${currentPhone}` : ""} · {stats?.orders ?? 0} orders ·{" "}
                  {naira(stats?.spent ?? 0)} spent
                </p>
              </div>
              {current.mode === "you" ? (
                <button className="btn btn-ghost btn-sm" onClick={() => setMode("oja")}>
                  Mark handled
                </button>
              ) : (
                <button className="btn btn-ghost btn-sm" onClick={() => setMode("you")}>
                  Mark needs me
                </button>
              )}
            </div>
            {!currentPhone && (
              <div
                style={{
                  padding: "10px 22px",
                  background: "#FAFCFB",
                  borderBottom: "1px solid #E5ECE8",
                  display: "flex",
                  gap: 8,
                  flexWrap: "wrap",
                  alignItems: "center",
                }}
              >
                <input
                  className="field"
                  style={{ maxWidth: 230, minHeight: 38, fontSize: 14 }}
                  type="tel"
                  placeholder="Customer WhatsApp (e.g. 0803…)"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    void savePhone();
                  }}
                >
                  Save WhatsApp number
                </button>
              </div>
            )}
            <div
              style={{
                padding: "20px 22px",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                minHeight: 240,
              }}
            >
              {msgs.length === 0 && <p className="muted">No messages yet.</p>}
              {msgs.map((m) => {
                const cust = m.sender === "customer";
                return (
                  <div
                    key={m.id}
                    style={{ maxWidth: "78%", alignSelf: cust ? "flex-start" : "flex-end" }}
                  >
                    <p
                      className="muted"
                      style={{ fontSize: 12, marginBottom: 3, textAlign: cust ? "left" : "right" }}
                    >
                      {cust ? current.customer_name : "You"} · {ago(m.created_at)}
                    </p>
                    <div
                      style={{
                        borderRadius: 14,
                        padding: "10px 14px",
                        whiteSpace: "pre-wrap",
                        background: cust ? "#EEF2F0" : "#0B7A5A",
                        color: cust ? "#0E1B16" : "#fff",
                      }}
                    >
                      {m.body}
                    </div>
                  </div>
                );
              })}
            </div>
            <div
              style={{
                padding: "18px 22px",
                borderTop: "1px solid #E5ECE8",
                background: "#FAFCFB",
                borderRadius: "0 0 14px 14px",
              }}
            >
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="tabbtn"
                  aria-pressed={sender === "you"}
                  onClick={() => setSender("you")}
                >
                  My reply
                </button>
                <button
                  type="button"
                  className="tabbtn"
                  aria-pressed={sender === "customer"}
                  onClick={() => setSender("customer")}
                >
                  Customer's message
                </button>
              </div>
              <textarea
                className="field"
                aria-label="Message"
                style={{ marginTop: 10 }}
                placeholder={sender === "you" ? "Type your reply" : "Paste what the customer said"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              <div className="row" style={{ marginTop: 12, gap: 10, alignItems: "center" }}>
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    void send();
                  }}
                >
                  {sender === "you" && currentPhone ? "Save & send reply" : "Save message"}
                </button>
                {sender === "you" && liveDraftWaUrl && (
                  <a
                    href={liveDraftWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-ghost btn-sm"
                    onClick={() => {
                      void send();
                    }}
                  >
                    Send on WhatsApp
                  </a>
                )}
                {lastWaUrl && !liveDraftWaUrl && (
                  <a
                    href={lastWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-ghost btn-sm"
                  >
                    Open in WhatsApp
                  </a>
                )}
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    setOProd(products[0]?.id ?? "");
                    setOrderOpen(true);
                  }}
                >
                  Create order from chat
                </button>
              </div>
              <p className="muted" style={{ marginTop: 10, fontSize: 13 }}>
                {currentPhone
                  ? "Replies save here and send via WhatsApp (automatically if Cloud API token is set, or via WhatsApp Web/App)."
                  : "Add the customer WhatsApp number above to reply directly on WhatsApp."}
              </p>
            </div>
          </section>
        )}
      </div>
      {(newOpen || orderOpen) && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "rgba(14,27,22,0.45)",
            display: "flex",
            justifyContent: "center",
            alignItems: "flex-start",
            padding: "60px 16px",
          }}
          onClick={() => {
            setNewOpen(false);
            setOrderOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 480,
              maxWidth: "100%",
              background: "#fff",
              borderRadius: 16,
              padding: 28,
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            {newOpen ? (
              <>
                <h2 style={{ fontSize: 22 }}>New conversation</h2>
                <label>
                  Customer name
                  <input
                    className="field"
                    value={nName}
                    onChange={(e) => setNName(e.target.value)}
                  />
                </label>
                <label>
                  WhatsApp / phone (optional)
                  <input
                    className="field"
                    type="tel"
                    placeholder="e.g. 0803 123 4567"
                    value={nPhone}
                    onChange={(e) => setNPhone(e.target.value)}
                  />
                </label>
                <label>
                  Channel
                  <select className="field" value={nCh} onChange={(e) => setNCh(e.target.value)}>
                    <option>WhatsApp</option>
                    <option>Instagram</option>
                    <option>Facebook</option>
                    <option>Website chat</option>
                    <option>Phone</option>
                  </select>
                </label>
                <label>
                  First message from customer (optional)
                  <textarea
                    className="field"
                    value={nMsg}
                    onChange={(e) => setNMsg(e.target.value)}
                  />
                </label>
                <button className="btn btn-primary" onClick={create}>
                  Add conversation
                </button>
              </>
            ) : (
              <>
                <h2 style={{ fontSize: 22 }}>New order for {current?.customer_name}</h2>
                {products.length === 0 ? (
                  <p>You have no products yet. Add them on the Website page.</p>
                ) : (
                  <>
                    <label>
                      Product
                      <select
                        className="field"
                        value={oProd}
                        onChange={(e) => setOProd(e.target.value)}
                      >
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({naira(p.price)})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Quantity
                      <input
                        className="field"
                        inputMode="numeric"
                        value={oQty}
                        onChange={(e) => setOQty(e.target.value)}
                      />
                    </label>
                    <p style={{ fontWeight: 600 }}>
                      Total:{" "}
                      {naira(
                        (products.find((p) => p.id === oProd)?.price ?? 0) *
                          (parseInt(oQty, 10) || 1),
                      )}
                    </p>
                    <button className="btn btn-primary" onClick={createOrder}>
                      Create order
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
