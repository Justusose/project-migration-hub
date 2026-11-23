import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState, type CSSProperties } from "react";

const css =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\ntextarea.field{padding:12px 14px;min-height:120px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap}\n.tabbtn{min-height:44px;padding:0 16px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;color:#0E1B16}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

function parseStyle(value: string): CSSProperties {
  return Object.fromEntries(
    value
      .split(";")
      .filter(Boolean)
      .map((part) => {
        const colon = part.indexOf(":");
        return [
          part
            .slice(0, colon)
            .trim()
            .replace(/-([a-z])/g, (_, char: string) => char.toUpperCase()),
          part.slice(colon + 1).trim(),
        ];
      }),
  ) as CSSProperties;
}

export const Route = createFileRoute('/_authenticated/follow-ups')({
  head: () => ({
    meta: [
      { title: "Follow-ups | Oja" },
      {
        name: "description",
        content: "Review, schedule, and send personalized customer follow-ups.",
      },
      { property: "og:title", content: "Follow-ups | Oja" },
      {
        property: "og:description",
        content: "Review, schedule, and send personalized customer follow-ups.",
      },
    ],
  }),
  component: Page,
});

function Page() {
  const [state, updateState] = useState<any>({});
  const setState = (patch: Record<string, any>) =>
    updateState((previous: any) => ({ ...previous, ...patch }));
  const say = (msg: string) => {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: "" }), 2600);
  };
  const v = (() => {
    const s = state;
    const base = [
      {
        id: "f1",
        to: "Chidi Eze",
        text: "Hi Chidi, a quick reminder that your order #1041 is waiting for you. Here is the payment link whenever you are ready. Thank you!",
        status: "draft",
        when: "Drafted by Oja this morning",
      },
      {
        id: "f2",
        to: "Sade Johnson",
        text: "Hi Sade, our new green clutch just arrived and I thought of you. Want me to send photos?",
        status: "draft",
        when: "Drafted by Oja this morning",
      },
      {
        id: "f3",
        to: "Bola Adeyinka",
        text: "Hi Bola, your order #1039 is still reserved. Here is the payment link whenever you are ready.",
        status: "draft",
        when: "Drafted by Oja yesterday",
      },
      {
        id: "f4",
        to: "Repeat customers (5)",
        text: "Our December sale is on! Enjoy 15% off all bags until 31 December.",
        status: "scheduled",
        when: "Friday, 9:00 am",
      },
      {
        id: "f5",
        to: "Tolu Adeyemi",
        text: "Payment received. Your receipt is on its way. Thank you, Tolu!",
        status: "sent",
        when: "Sent 12 minutes ago",
      },
      {
        id: "f6",
        to: "Funke Bello",
        text: "Thank you for your order, Funke! Tell me what you think of the clutch.",
        status: "sent",
        when: "Sent yesterday",
      },
    ];
    const added = s.added || [];
    const over = s.over || {};
    const all = added
      .concat(base)
      .map((x: any) => ({ ...x, ...(over[x.id] || {}) }));
    const tab = s.tab || "draft";
    const defs = [
      ["draft", "Drafted"],
      ["scheduled", "Scheduled"],
      ["sent", "Sent"],
    ];
    const tabs = defs.map((d: any) => ({
      label: d[1],
      count: all.filter((x: any) => x.status === d[0]).length,
      pressed: tab === d[0] ? "true" : "false",
      style:
        tab === d[0]
          ? "background:#0B7A5A;color:#fff;border-color:#0B7A5A"
          : "",
      pick: () => setState({ tab: d[0] }),
    }));
    const look: Record<string, any> = {
      draft: ["Needs approval", "#FFF1D6", "#7A4A00"],
      scheduled: ["Scheduled", "#E3EEFB", "#164A8A"],
      sent: ["Sent", "#E5F2EC", "#0B6048"],
    };
    const shown = all.filter((x: any) => x.status === tab);
    const patch = (id: any, p: any) =>
      setState({ over: { ...over, [id]: { ...(over[id] || {}), ...p } } });
    const rows = shown.map((x: any) => ({
      to: x.to,
      text: x.text,
      when: x.when,
      label: look[x.status][0],
      bg: look[x.status][1],
      fg: look[x.status][2],
      canEdit: x.status !== "sent",
      sendLabel: x.status === "draft" ? "Approve and send" : "Send now",
      edit: () => setState({ sel: x.id, draft: x.text, when: "now" }),
      send: () => {
        patch(x.id, { status: "sent", when: "Sent just now" });
        say("Sent to " + x.to);
      },
    }));
    const sel = all.filter((x: any) => x.id === s.sel)[0];
    const when = s.when || "now";
    const tpls: Record<string, any> = {
      sale: "Our December sale is on! Enjoy 15% off all bags until 31 December. Reply to order.",
      arrival: "New arrival! Our green clutch just landed. Want to see photos?",
      thanks: "Thank you for shopping with Ngozi Bags! We appreciate you.",
    };
    const bText = s.bText || "";
    const bBad = !!s.bTried && !bText.trim();
    return {
      toast: s.toast || "",
      tabs,
      rows,
      empty: shown.length === 0,
      editOpen: !!sel,
      selTo: sel ? sel.to : "",
      draft: s.draft || "",
      onDraft: (e: any) => setState({ draft: e.target.value }),
      when,
      onWhen: (e: any) => setState({ when: e.target.value }),
      confirmLabel: when === "now" ? "Send now" : "Schedule",
      confirmEdit: () => {
        if (!sel) return;
        if (when === "now") {
          patch(sel.id, {
            text: s.draft,
            status: "sent",
            when: "Sent just now",
          });
          say("Sent to " + sel.to);
        } else {
          patch(sel.id, { text: s.draft, status: "scheduled", when });
          say("Scheduled for " + when);
        }
        setState({ sel: "" });
      },
      saveDraft: () => {
        if (sel) {
          patch(sel.id, { text: s.draft, status: "draft" });
        }
        setState({ sel: "" });
        say("Draft saved");
      },
      closeEdit: () => setState({ sel: "" }),
      stop: (e: any) => e.stopPropagation(),
      bOpen: !!s.bOpen,
      openBroadcast: () => setState({ bOpen: true, bTried: false }),
      closeBroadcast: () => setState({ bOpen: false }),
      bAud: s.bAud || "Repeat customers (5)",
      bTpl: s.bTpl || "",
      bText,
      bErr: bBad,
      bCls: bBad ? "field field-bad" : "field",
      onBAud: (e: any) => setState({ bAud: e.target.value }),
      onBTpl: (e: any) =>
        setState({
          bTpl: e.target.value,
          bText: tpls[e.target.value] || s.bText || "",
        }),
      onBText: (e: any) => setState({ bText: e.target.value }),
      saveBroadcast: () => {
        if (!bText.trim()) {
          setState({ bTried: true });
          return;
        }
        const item = {
          id: "n" + (added.length + 1),
          to: s.bAud || "Repeat customers (5)",
          text: bText.trim(),
          status: "draft",
          when: "Drafted just now",
        };
        setState({
          added: [item].concat(added),
          bOpen: false,
          bText: "",
          bTpl: "",
          tab: "draft",
        });
        say("Broadcast saved. It waits for your approval.");
      },
    };
  })();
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
            aria-label="Oja home"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              color: "#fff",
              padding: "4px 14px 18px",
            }}
            to="/"
          >
            <svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#0B7A5A"></rect>
              <circle
                cx="17"
                cy="17"
                r="7"
                fill="none"
                stroke="#fff"
                strokeWidth="3"
              ></circle>
              <circle cx="25" cy="9" r="3" fill="#F4B63F"></circle>
            </svg>
            <span
              style={{
                fontFamily: "'Space Grotesk',system-ui,sans-serif",
                fontWeight: 700,
                fontSize: "22px",
              }}
            >
              Oja
            </span>
          </Link>
          <nav
            aria-label="App"
            style={{ display: "flex", flexDirection: "column", gap: "4px" }}
          >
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
              <span style={{ flex: 1 }}>Inbox</span>
              <span
                style={{
                  background: "#F4B63F",
                  color: "#412402",
                  borderRadius: "999px",
                  fontSize: "12px",
                  fontWeight: 700,
                  padding: "2px 8px",
                }}
              >
                3
              </span>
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
            <Link className="nav nav-on" aria-current="page" to="/follow-ups">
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
            <p style={{ color: "#fff", fontWeight: 600, fontSize: "15px" }}>
              Ngozi Bags
            </p>
            <p style={{ marginTop: "2px", color: "#B4C8BF", fontSize: "13px" }}>
              Early access · sample data
            </p>
            <Link
              style={{
                display: "inline-block",
                marginTop: "14px",
                color: "#F4B63F",
                fontWeight: 600,
                fontSize: "14px",
                textDecoration: "underline",
              }}
              to="/signin"
            >
              Sign out
            </Link>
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
              <h1
                style={{ fontSize: "32px", lineHeight: 1.15, fontWeight: 700 }}
              >
                Follow-ups
              </h1>
              <p
                style={{ marginTop: "6px", fontSize: "16px", color: "#4B5B54" }}
              >
                What it is for: bring customers back with messages Oja writes
                and you approve.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={v.openBroadcast}
            >
              + New broadcast
            </button>
          </header>

          {v.toast && (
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

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "8px",
              marginBottom: "18px",
            }}
          >
            {v.tabs.map((t: any, index: number) => (
              <Fragment key={index}>
                <button
                  type="button"
                  className="tabbtn"
                  aria-pressed={t.pressed}
                  onClick={t.pick}
                  style={parseStyle(t.style)}
                >
                  {t.label} ({t.count})
                </button>
              </Fragment>
            ))}
          </div>

          <div
            style={{ display: "flex", flexDirection: "column", gap: "14px" }}
          >
            {v.rows.map((r: any, index: number) => (
              <Fragment key={index}>
                <div
                  className="card"
                  style={{
                    padding: "20px 22px",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: "14px 20px",
                  }}
                >
                  <div style={{ flex: "1 1 360px", minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: "10px",
                      }}
                    >
                      <p style={{ fontWeight: 700, fontSize: "16px" }}>
                        {r.to}
                      </p>
                      <span
                        className="tag"
                        style={{ background: r.bg, color: r.fg }}
                      >
                        {r.label}
                      </span>
                    </div>
                    <p
                      style={{
                        marginTop: "6px",
                        fontSize: "15px",
                        lineHeight: 1.5,
                        color: "#33423B",
                      }}
                    >
                      {r.text}
                    </p>
                    <p
                      style={{
                        marginTop: "6px",
                        fontSize: "13px",
                        color: "#4B5B54",
                      }}
                    >
                      {r.when}
                    </p>
                  </div>
                  {r.canEdit && (
                    <>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "10px",
                        }}
                      >
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={r.edit}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={r.send}
                        >
                          {r.sendLabel}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </Fragment>
            ))}
            {v.empty && (
              <>
                <p
                  className="card"
                  style={{
                    padding: "24px",
                    fontSize: "15px",
                    color: "#4B5B54",
                  }}
                >
                  Nothing here yet.
                </p>
              </>
            )}
          </div>

          {v.editOpen && (
            <>
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 50,
                  background: "rgba(14,27,22,0.45)",
                  display: "flex",
                  justifyContent: "flex-end",
                }}
                onClick={v.closeEdit}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Edit message"
                  onClick={v.stop}
                  style={{
                    position: "sticky",
                    top: 0,
                    alignSelf: "flex-start",
                    width: "480px",
                    maxWidth: "100%",
                    minHeight: "800px",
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
                    <h2 style={{ fontSize: "24px", fontWeight: 700 }}>
                      Message to {v.selTo}
                    </h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={v.closeEdit}
                    >
                      Close
                    </button>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="f-text"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Message
                    </label>
                    <textarea
                      id="f-text"
                      className="field"
                      value={v.draft}
                      onChange={v.onDraft}
                    ></textarea>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="f-when"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Send time
                    </label>
                    <select
                      id="f-when"
                      className="field"
                      value={v.when}
                      onChange={v.onWhen}
                    >
                      <option value="now">Send now</option>
                      <option value="Tomorrow, 9:00 am">
                        Tomorrow, 9:00 am
                      </option>
                      <option value="Friday, 9:00 am">Friday, 9:00 am</option>
                      <option value="Saturday, 10:00 am">
                        Saturday, 10:00 am
                      </option>
                    </select>
                  </div>
                  <div
                    style={{ display: "flex", flexWrap: "wrap", gap: "12px" }}
                  >
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={v.confirmEdit}
                    >
                      {v.confirmLabel}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={v.saveDraft}
                    >
                      Save draft
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}

          {v.bOpen && (
            <>
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 50,
                  background: "rgba(14,27,22,0.45)",
                  display: "flex",
                  justifyContent: "center",
                  alignItems: "flex-start",
                  padding: "0 16px",
                  boxSizing: "border-box",
                }}
                onClick={v.closeBroadcast}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="New broadcast"
                  onClick={v.stop}
                  style={{
                    position: "sticky",
                    top: "60px",
                    marginTop: "60px",
                    width: "540px",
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
                    <h2 style={{ fontSize: "24px", fontWeight: 700 }}>
                      New broadcast
                    </h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={v.closeBroadcast}
                    >
                      Close
                    </button>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="b-aud"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Who should get it?
                    </label>
                    <select
                      id="b-aud"
                      className="field"
                      value={v.bAud}
                      onChange={v.onBAud}
                    >
                      <option value="Repeat customers (5)">
                        Repeat customers (5)
                      </option>
                      <option value="Lapsed 60+ days (1)">
                        Lapsed 60+ days (1)
                      </option>
                      <option value="Unpaid orders (4)">
                        Unpaid orders (4)
                      </option>
                      <option value="All customers (7)">
                        All customers (7)
                      </option>
                    </select>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="b-tpl"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Start from a template
                    </label>
                    <select
                      id="b-tpl"
                      className="field"
                      value={v.bTpl}
                      onChange={v.onBTpl}
                    >
                      <option value="">Write my own</option>
                      <option value="sale">December sale announcement</option>
                      <option value="arrival">New arrival</option>
                      <option value="thanks">Thank you</option>
                    </select>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="b-text"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Message
                    </label>
                    <textarea
                      id="b-text"
                      className={v.bCls}
                      value={v.bText}
                      onChange={v.onBText}
                    ></textarea>
                    {v.bErr && (
                      <>
                        <p
                          role="alert"
                          style={{ fontSize: "14px", color: "#B42318" }}
                        >
                          Write a message or pick a template.
                        </p>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={v.saveBroadcast}
                  >
                    Save as draft for approval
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
