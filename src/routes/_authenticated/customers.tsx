import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState, type CSSProperties } from "react";

const css =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\ntextarea.field{padding:12px 14px;min-height:110px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap;background:#E5F2EC;color:#0B6048}\n.tabbtn{min-height:44px;padding:0 16px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;color:#0E1B16}\ntable{border-collapse:collapse;width:100%;min-width:640px}\nth{text-align:left;font-size:13px;font-weight:600;color:#4B5B54;padding:12px 16px;border-bottom:1px solid #E5ECE8;background:#FAFCFB}\ntd{padding:14px 16px;border-bottom:1px solid #EEF3F0;font-size:15px;vertical-align:middle}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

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

export const Route = createFileRoute('/_authenticated/customers')({
  head: () => ({
    meta: [
      { title: "Customers | Oja" },
      {
        name: "description",
        content:
          "Remember every customer, manage tags, and bring shoppers back.",
      },
      { property: "og:title", content: "Customers | Oja" },
      {
        property: "og:description",
        content:
          "Remember every customer, manage tags, and bring shoppers back.",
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
        name: "Funke Bello",
        phone: "0803 555 0188",
        ch: "Instagram",
        orders: 4,
        spent: 92000,
        days: 5,
        owes: 0,
        note: "Prefers clutches",
        tags: ["Repeat", "VIP"],
      },
      {
        name: "Chidi Eze",
        phone: "0812 555 0120",
        ch: "WhatsApp",
        orders: 3,
        spent: 71500,
        days: 2,
        owes: 24000,
        note: "Asks for discounts",
        tags: ["Repeat"],
      },
      {
        name: "Tolu Adeyemi",
        phone: "0803 555 0142",
        ch: "Instagram",
        orders: 1,
        spent: 18500,
        days: 0,
        owes: 0,
        note: "Loves the green pattern",
        tags: ["New"],
      },
      {
        name: "Halima Sani",
        phone: "0907 555 0173",
        ch: "Website",
        orders: 1,
        spent: 0,
        days: 0,
        owes: 9500,
        note: "Delivery to Kano",
        tags: ["New"],
      },
      {
        name: "Sade Johnson",
        phone: "0701 555 0159",
        ch: "WhatsApp",
        orders: 2,
        spent: 37000,
        days: 74,
        owes: 0,
        note: "Liked the green tote",
        tags: ["Repeat"],
      },
      {
        name: "Emeka Obi",
        phone: "0816 555 0134",
        ch: "Instagram",
        orders: 2,
        spent: 41000,
        days: 9,
        owes: 34500,
        note: "",
        tags: [],
      },
      {
        name: "Bola Adeyinka",
        phone: "0802 555 0166",
        ch: "WhatsApp",
        orders: 1,
        spent: 0,
        days: 3,
        owes: 28500,
        note: "Pays on Fridays",
        tags: [],
      },
    ];
    const added = s.added || [];
    const tagMap = s.tagMap || {};
    const all = added
      .concat(base)
      .map((c: any) => ({ ...c, tags: tagMap[c.name] || c.tags }));
    const inSeg: Record<string, any> = {
      all: () => true,
      repeat: (c: any) => c.orders >= 2,
      lapsed: (c: any) => c.days >= 60,
      unpaid: (c: any) => c.owes > 0,
    };
    const defs = [
      ["all", "All"],
      ["repeat", "Repeat"],
      ["lapsed", "Lapsed 60+ days"],
      ["unpaid", "Unpaid"],
    ];
    const tab = s.tab || "all";
    const tabs = defs.map((d: any) => ({
      label: d[1],
      count: all.filter(inSeg[d[0]]).length,
      pressed: tab === d[0] ? "true" : "false",
      style:
        tab === d[0]
          ? "background:#0B7A5A;color:#fff;border-color:#0B7A5A"
          : "",
      pick: () => setState({ tab: d[0] }),
    }));
    const shown = all.filter(inSeg[tab]);
    const fmt = (n: any) => "₦" + n.toLocaleString("en-US");
    const lastTxt = (d: any, orders: any) =>
      orders === 0
        ? "No orders yet"
        : d === 0
          ? "Today"
          : d === 1
            ? "Yesterday"
            : d + " days ago";
    const rows = shown.map((c: any) => ({
      name: c.name,
      orders: String(c.orders),
      spent: fmt(c.spent),
      last: lastTxt(c.days, c.orders),
      tags: c.tags.map((t: any) => ({ t })),
      open: () => setState({ sel: c.name, msgOpen: false, tagDraft: "" }),
    }));
    const sel = all.filter((c: any) => c.name === s.sel)[0];
    const draftFor = (c: any) =>
      c.owes > 0
        ? "Hi " +
          c.name.split(" ")[0] +
          ", a quick reminder that your order is waiting. Here is the payment link whenever you are ready. Thank you!"
        : c.days >= 60
          ? "Hi " +
            c.name.split(" ")[0] +
            ", we have missed you! Our new green clutch just arrived. Want to see photos?"
          : "Hi " +
            c.name.split(" ")[0] +
            ", thank you for shopping with us! Tell me if you need anything.";
    const aName = s.aName || "";
    const aPhone = s.aPhone || "";
    const phoneOk = /^0?[789][01]\d{8}$/.test(aPhone.replace(/[\s-]/g, ""));
    const tried = !!s.aTried;
    return {
      toast: s.toast || "",
      tabs,
      rows,
      empty: shown.length === 0,
      importList: () =>
        say("Importing from a spreadsheet is available in the live product"),
      drawerOpen: !!sel,
      selName: sel ? sel.name : "",
      selPhone: sel ? sel.phone : "",
      selChannel: sel ? sel.ch : "",
      selOrders: sel ? String(sel.orders) : "",
      selSpent: sel ? fmt(sel.spent) : "",
      selNote: sel ? sel.note || "None yet" : "",
      selTags: sel
        ? sel.tags.length
          ? sel.tags.map((t: any) => ({ t }))
          : [{ t: "No tags" }]
        : [],
      tagDraft: s.tagDraft || "",
      onTag: (e: any) => setState({ tagDraft: e.target.value }),
      addTag: () => {
        const t = (s.tagDraft || "").trim();
        if (!t || !sel) return;
        setState({
          tagMap: { ...tagMap, [sel.name]: sel.tags.concat([t]) },
          tagDraft: "",
        });
      },
      msgOpen: !!s.msgOpen,
      msgClosed: !s.msgOpen,
      msg: s.msg || "",
      onMsg: (e: any) => setState({ msg: e.target.value }),
      draftMsg: () =>
        setState({ msgOpen: true, msg: sel ? draftFor(sel) : "" }),
      cancelMsg: () => setState({ msgOpen: false }),
      sendMsg: () => {
        setState({ msgOpen: false });
        say("Message sent to " + (sel ? sel.name : ""));
      },
      closeDrawer: () => setState({ sel: "", msgOpen: false }),
      stop: (e: any) => e.stopPropagation(),
      addOpen: !!s.addOpen,
      openAdd: () => setState({ addOpen: true }),
      closeAdd: () => setState({ addOpen: false, aTried: false }),
      aName,
      aPhone,
      aNameErr: tried && !aName.trim(),
      aNameCls: tried && !aName.trim() ? "field field-bad" : "field",
      aPhoneErr: tried && !phoneOk,
      aPhoneCls: tried && !phoneOk ? "field field-bad" : "field",
      onAName: (e: any) => setState({ aName: e.target.value }),
      onAPhone: (e: any) => setState({ aPhone: e.target.value }),
      saveAdd: () => {
        if (!aName.trim() || !phoneOk) {
          setState({ aTried: true });
          return;
        }
        const c = {
          name: aName.trim(),
          phone: aPhone.trim(),
          ch: "Added by you",
          orders: 0,
          spent: 0,
          days: 0,
          owes: 0,
          note: "",
          tags: ["New"],
        };
        setState({
          added: [c].concat(added),
          addOpen: false,
          aName: "",
          aPhone: "",
          aTried: false,
          tab: "all",
        });
        say(c.name + " added");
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
            <Link className="nav nav-on" aria-current="page" to="/customers">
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
                Customers
              </h1>
              <p
                style={{ marginTop: "6px", fontSize: "16px", color: "#4B5B54" }}
              >
                What it is for: remember every customer and bring them back.
              </p>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={v.importList}
              >
                Import customers
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={v.openAdd}
              >
                + Add customer
              </button>
            </div>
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

          <div className="card" style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Customer</th>
                  <th scope="col">Orders</th>
                  <th scope="col">Total spent</th>
                  <th scope="col">Last order</th>
                  <th scope="col">Tags</th>
                  <th scope="col">
                    <span style={{ position: "absolute", left: "-9999px" }}>
                      Action
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r: any, index: number) => (
                  <Fragment key={index}>
                    <tr>
                      <td style={{ fontWeight: 600 }}>{r.name}</td>
                      <td>{r.orders}</td>
                      <td>{r.spent}</td>
                      <td style={{ color: "#33423B" }}>{r.last}</td>
                      <td>
                        <span
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: "6px",
                          }}
                        >
                          {r.tags.map((g: any, index: number) => (
                            <Fragment key={index}>
                              <span className="tag">{g.t}</span>
                            </Fragment>
                          ))}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={r.open}
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
            {v.empty && (
              <>
                <p
                  style={{
                    padding: "24px 16px",
                    fontSize: "15px",
                    color: "#4B5B54",
                  }}
                >
                  No customers in this group.
                </p>
              </>
            )}
          </div>

          {v.drawerOpen && (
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
                onClick={v.closeDrawer}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Customer profile"
                  onClick={v.stop}
                  style={{
                    position: "sticky",
                    top: 0,
                    alignSelf: "flex-start",
                    width: "500px",
                    maxWidth: "100%",
                    minHeight: "1000px",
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
                      {v.selName}
                    </h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={v.closeDrawer}
                    >
                      Close
                    </button>
                  </div>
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
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Phone</span>
                      <span style={{ fontWeight: 600 }}>{v.selPhone}</span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Found you on</span>
                      <span style={{ fontWeight: 600 }}>{v.selChannel}</span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Orders</span>
                      <span style={{ fontWeight: 600 }}>{v.selOrders}</span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Total spent</span>
                      <span style={{ fontWeight: 600 }}>{v.selSpent}</span>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: "10px",
                      }}
                    >
                      <span style={{ color: "#4B5B54" }}>Notes</span>
                      <span style={{ fontWeight: 600, textAlign: "right" }}>
                        {v.selNote}
                      </span>
                    </div>
                  </div>
                  <div>
                    <h3 style={{ fontSize: "17px", fontWeight: 700 }}>Tags</h3>
                    <div
                      style={{
                        marginTop: "10px",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "8px",
                      }}
                    >
                      {v.selTags.map((g: any, index: number) => (
                        <Fragment key={index}>
                          <span className="tag">{g.t}</span>
                        </Fragment>
                      ))}
                    </div>
                    <div
                      style={{
                        marginTop: "12px",
                        display: "flex",
                        gap: "10px",
                      }}
                    >
                      <label
                        htmlFor="c-tag"
                        style={{ position: "absolute", left: "-9999px" }}
                      >
                        New tag
                      </label>
                      <input
                        id="c-tag"
                        className="field"
                        type="text"
                        placeholder="Add a tag"
                        value={v.tagDraft}
                        onChange={v.onTag}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ minHeight: "46px" }}
                        onClick={v.addTag}
                      >
                        Add
                      </button>
                    </div>
                  </div>
                  {v.msgOpen && (
                    <>
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                        }}
                      >
                        <label
                          htmlFor="c-msg"
                          style={{ fontWeight: 600, fontSize: "15px" }}
                        >
                          Message Oja drafted (you can edit it)
                        </label>
                        <textarea
                          id="c-msg"
                          className="field"
                          value={v.msg}
                          onChange={v.onMsg}
                        ></textarea>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: "10px",
                          }}
                        >
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={v.sendMsg}
                          >
                            Send message
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={v.cancelMsg}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                  {v.msgClosed && (
                    <>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "12px",
                        }}
                      >
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={v.draftMsg}
                        >
                          Send a message
                        </button>
                        <Link className="btn btn-ghost" to="/inbox">
                          View chats
                        </Link>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {v.addOpen && (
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
                onClick={v.closeAdd}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Add customer"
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
                    <h2 style={{ fontSize: "24px", fontWeight: 700 }}>
                      Add customer
                    </h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={v.closeAdd}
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
                      htmlFor="a-name"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      Full name
                    </label>
                    <input
                      id="a-name"
                      className={v.aNameCls}
                      type="text"
                      placeholder="e.g. Amaka Obi"
                      value={v.aName}
                      onChange={v.onAName}
                    />
                    {v.aNameErr && (
                      <>
                        <p
                          role="alert"
                          style={{ fontSize: "14px", color: "#B42318" }}
                        >
                          Enter the customer's name.
                        </p>
                      </>
                    )}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <label
                      htmlFor="a-phone"
                      style={{ fontWeight: 600, fontSize: "15px" }}
                    >
                      WhatsApp number
                    </label>
                    <input
                      id="a-phone"
                      className={v.aPhoneCls}
                      type="text"
                      inputMode="tel"
                      placeholder="0803 000 0000"
                      value={v.aPhone}
                      onChange={v.onAPhone}
                    />
                    {v.aPhoneErr && (
                      <>
                        <p
                          role="alert"
                          style={{ fontSize: "14px", color: "#B42318" }}
                        >
                          Enter a valid Nigerian number, for example 0803 000
                          0000.
                        </p>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={v.saveAdd}
                  >
                    Add customer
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
