import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty } from "@/components/app-shell";
import { normalizeNigerianWhatsApp } from "@/lib/storefront-types";
import { appendMessageToCustomerInbox, sendWhatsAppOrBuildLink } from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/follow-ups")({
  head: () => ({
    meta: [
      { title: "Oja follow-ups" },
      {
        name: "description",
        content: "Plan reminders, thank-you notes and broadcasts for your customers.",
      },
      { property: "og:title", content: "Oja follow-ups" },
      {
        property: "og:description",
        content: "Plan reminders, thank-you notes and broadcasts for your customers.",
      },
    ],
  }),
  component: FollowUps,
});

const tabs = [
  ["draft", "Drafts"],
  ["scheduled", "Scheduled"],
  ["sent", "Sent"],
] as const;

function FollowUps() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<string>("draft");
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [kind, setKind] = useState("Payment reminder");
  const [text, setText] = useState("");
  const [when, setWhen] = useState("");
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [phoneInputs, setPhoneInputs] = useState<Record<string, string>>({});
  const [toast, setToast] = useState("");
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(""), 3000);
  };

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["follow_ups"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("follow_ups")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("id,name,phone")
        .order("name");
      if (error) throw error;
      return data;
    },
  });
  const { data: unpaid = [] } = useQuery({
    queryKey: ["unpaidOrders"],
    queryFn: async () => {
      const { data, error } = await supabase.from("orders").select("*").eq("status", "awaiting");
      if (error) throw error;
      return data;
    },
  });

  const customerByLowerName = new Map(customers.map((c) => [c.name.trim().toLowerCase(), c]));

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["follow_ups"] });
    qc.invalidateQueries({ queryKey: ["conversations"] });
    qc.invalidateQueries({ queryKey: ["messages"] });
  };
  async function save() {
    if (!to.trim() || !text.trim()) {
      say("Choose a customer and write a message");
      return;
    }
    const status = when ? "scheduled" : "draft";
    const { error } = await supabase.from("follow_ups").insert({
      customer_name: to.trim(),
      kind,
      message: text.trim(),
      status,
      scheduled_for: when ? new Date(when).toISOString() : null,
    });
    if (error) {
      say(error.message);
      return;
    }
    setOpen(false);
    setTo("");
    setText("");
    setWhen("");
    setTab(status);
    refresh();
    say("Follow-up saved");
  }
  async function update(
    id: string,
    patch: { status?: string; scheduled_for?: string | null },
    msg: string,
  ) {
    const { error } = await supabase.from("follow_ups").update(patch).eq("id", id);
    if (error) {
      say(error.message);
      return;
    }
    refresh();
    say(msg);
  }
  async function remove(id: string) {
    const { error } = await supabase.from("follow_ups").delete().eq("id", id);
    if (error) {
      say(error.message);
      return;
    }
    refresh();
    say("Deleted");
  }
  async function remindUnpaid() {
    if (unpaid.length === 0) {
      say("No unpaid orders");
      return;
    }
    const { error } = await supabase.from("follow_ups").insert(
      unpaid.map((o) => ({
        customer_name: o.customer_name,
        kind: "Payment reminder",
        message: `Hi ${o.customer_name}, a gentle reminder that order #${o.order_number} (${o.items}) is waiting for payment of ₦${o.total.toLocaleString("en-US")}.`,
      })),
    );
    if (error) {
      say(error.message);
      return;
    }
    setTab("draft");
    refresh();
    say(`${unpaid.length} reminder drafts created`);
  }
  async function saveInlinePhone(customerName: string, itemId: string) {
    const phone = (phoneInputs[itemId] || "").trim();
    if (!phone) {
      say("Enter a WhatsApp number");
      return;
    }
    const existing = customerByLowerName.get(customerName.trim().toLowerCase());
    if (existing) {
      await supabase.from("customers").update({ phone }).eq("id", existing.id);
    } else {
      await supabase.from("customers").insert({ name: customerName, phone, channel: "WhatsApp" });
    }
    await qc.invalidateQueries({ queryKey: ["customerPhones"] });
    await qc.invalidateQueries({ queryKey: ["customers"] });
    setPhoneInputs((prev) => ({ ...prev, [itemId]: "" }));
    say("WhatsApp number saved");
  }
  async function sendViaApi(item: (typeof items)[number], phone: string) {
    if (!phone.trim()) {
      say("Add the customer phone number first");
      return;
    }
    setSendingId(item.id);
    try {
      const { data, error } = await sendWhatsAppOrBuildLink({
        customerName: item.customer_name,
        customerPhone: phone,
        message: item.message,
      });
      if (error || !data) {
        say(error || "Could not send message");
        return;
      }
      if (data.sentViaCloudApi) {
        await supabase
          .from("follow_ups")
          .update({ status: "sent", scheduled_for: new Date().toISOString() })
          .eq("id", item.id);
        await appendMessageToCustomerInbox({
          customerName: item.customer_name,
          body: data.finalMessage,
          sender: "you",
          channel: "WhatsApp",
          mode: "oja",
        });
        refresh();
        say("Sent on WhatsApp!");
      } else {
        say(data.cloudApiError || 'Use "Open in WhatsApp" next to send this message directly.');
      }
    } finally {
      setSendingId(null);
    }
  }
  async function markSentAndLog(item: (typeof items)[number]) {
    await supabase
      .from("follow_ups")
      .update({ status: "sent", scheduled_for: new Date().toISOString() })
      .eq("id", item.id);
    await appendMessageToCustomerInbox({
      customerName: item.customer_name,
      body: item.message,
      sender: "you",
      channel: "WhatsApp",
      mode: "oja",
    });
    refresh();
    say("Opened WhatsApp & logged to Inbox");
  }

  const shown = items.filter((i) => i.status === tab);

  return (
    <AppShell
      title="Follow-ups"
      intro="Messages to send customers later: payment reminders, thank-yous and offers."
    >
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
      <div className="row" style={{ marginBottom: 16 }}>
        {tabs.map(([k, l]) => (
          <button key={k} className="tabbtn" aria-pressed={tab === k} onClick={() => setTab(k)}>
            {l} ({items.filter((i) => i.status === k).length})
          </button>
        ))}
        <button className="btn btn-primary btn-sm" onClick={() => setOpen(true)}>
          New follow-up
        </button>
        <button className="btn btn-ghost btn-sm" onClick={remindUnpaid}>
          Draft reminders for {unpaid.length} unpaid orders
        </button>
      </div>
      <section className="card" style={{ overflow: "hidden" }}>
        {isLoading ? (
          <Empty>Loading…</Empty>
        ) : shown.length === 0 ? (
          <Empty>Nothing here yet.</Empty>
        ) : (
          shown.map((i) => {
            const cust = customerByLowerName.get(i.customer_name.trim().toLowerCase());
            const phone = cust?.phone || "";
            const waDigits = normalizeNigerianWhatsApp(phone);
            const waUrl = waDigits
              ? `https://wa.me/${waDigits}?text=${encodeURIComponent(i.message)}`
              : null;
            return (
              <div key={i.id} style={{ padding: "16px 18px", borderBottom: "1px solid #EEF3F0" }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b>{i.customer_name}</b>
                  <span className="tag">{i.kind}</span>
                  {phone && (
                    <span className="muted" style={{ fontSize: 13 }}>
                      {phone}
                    </span>
                  )}
                  {i.scheduled_for && (
                    <span className="muted" style={{ fontSize: 13 }}>
                      {i.status === "sent" ? "Sent" : "For"}{" "}
                      {new Date(i.scheduled_for).toLocaleString("en-GB")}
                    </span>
                  )}
                </div>
                <p style={{ marginTop: 6, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{i.message}</p>
                {!waUrl && i.status !== "sent" && (
                  <div className="row" style={{ marginTop: 10, gap: 8, alignItems: "center" }}>
                    <input
                      className="field"
                      style={{ maxWidth: 220, minHeight: 40, fontSize: 14 }}
                      type="tel"
                      placeholder="Add WhatsApp number"
                      value={phoneInputs[i.id] || ""}
                      onChange={(e) =>
                        setPhoneInputs((prev) => ({ ...prev, [i.id]: e.target.value }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => saveInlinePhone(i.customer_name, i.id)}
                    >
                      Save number
                    </button>
                  </div>
                )}
                <div className="row" style={{ marginTop: 10, gap: 8 }}>
                  {waUrl && i.status !== "sent" && (
                    <a
                      href={waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        void markSentAndLog(i);
                      }}
                    >
                      Open in WhatsApp
                    </a>
                  )}
                  {waUrl && i.status !== "sent" && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={sendingId === i.id}
                      onClick={() => {
                        void sendViaApi(i, phone);
                      }}
                    >
                      {sendingId === i.id ? "Sending…" : "Send via WhatsApp API"}
                    </button>
                  )}
                  {i.status !== "sent" && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        update(
                          i.id,
                          { status: "sent", scheduled_for: new Date().toISOString() },
                          "Marked as sent",
                        )
                      }
                    >
                      Mark as sent
                    </button>
                  )}
                  {i.status === "scheduled" && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        update(i.id, { status: "draft", scheduled_for: null }, "Moved to drafts")
                      }
                    >
                      Unschedule
                    </button>
                  )}
                  <button className="btn btn-ghost btn-sm" onClick={() => remove(i.id)}>
                    Delete
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>
      {open && (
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
          onClick={() => setOpen(false)}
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
            <h2 style={{ fontSize: 22 }}>New follow-up</h2>
            <label>
              Customer
              <input
                className="field"
                list="cust-names"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
            <datalist id="cust-names">
              {customers.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
            <label>
              Type
              <select className="field" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option>Payment reminder</option>
                <option>Thank you</option>
                <option>Restock alert</option>
                <option>Offer</option>
                <option>Follow-up</option>
              </select>
            </label>
            <label>
              Message
              <textarea className="field" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <label>
              Send on (leave empty to keep as draft)
              <input
                className="field"
                type="datetime-local"
                value={when}
                onChange={(e) => setWhen(e.target.value)}
              />
            </label>
            <button className="btn btn-primary" onClick={save}>
              Save
            </button>
          </div>
        </div>
      )}
    </AppShell>
  );
}
