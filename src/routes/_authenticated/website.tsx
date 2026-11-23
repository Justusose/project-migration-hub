import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";

const css =
  "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-danger{background:#fff;color:#B42318;border:1.5px solid #E0A29B}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

export const Route = createFileRoute('/_authenticated/website')({
  head: () => ({
    meta: [
      { title: "Website | Oja" },
      {
        name: "description",
        content: "Build, customize, and publish your Oja storefront.",
      },
      { property: "og:title", content: "Website | Oja" },
      {
        property: "og:description",
        content: "Build, customize, and publish your Oja storefront.",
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
    const cur = s.cur || { banner: "", sections: [] };
    const history = s.history || [];
    const labels = s.labels || [];
    const products = s.products || [
      { name: "Green tote", price: 18500, visible: true },
      { name: "Ankara clutch", price: 12000, visible: true },
      { name: "Mini tote", price: 9500, visible: true },
    ];
    const fmt = (n: any) => "₦" + Number(n).toLocaleString("en-US");
    const published = !!s.published;
    const domain = s.domain || "ngozibags.oja.site";
    const apply = (next: any, label: any) =>
      setState({
        history: history.concat([cur]),
        labels: labels.concat([label]),
        cur: next,
      });
    const descs: Record<string, any> = {
      "Size guide": "A table that helps customers pick the right bag size.",
      "Custom order form":
        "Customers describe the bag they want and send it to you.",
      "December sale page":
        "A page that lists every sale item with a countdown.",
      FAQ: "Answers to common questions about delivery and payment.",
    };
    const add = (name: any) => {
      apply(
        {
          banner: cur.banner,
          sections: cur.sections.concat([{ name, desc: descs[name] }]),
        },
        "Added section: " + name,
      );
      setState({ modal: "" });
      say(name + " added to your site");
    };
    const chat = s.chat || [
      { who: "oja", text: "Hi Ngozi! Tell me what to change on your site." },
    ];
    const respond = (text: any) => {
      const t = (text || "").trim();
      if (!t) return;
      const l = t.toLowerCase();
      let reply = "Done. I would make that change and show you a preview.";
      if (
        l.indexOf("%") > -1 ||
        l.indexOf("sale") > -1 ||
        l.indexOf("off") > -1
      ) {
        reply = "Done. I added a December banner: 15% off all bags.";
        apply(
          { banner: "15% off all bags this December", sections: cur.sections },
          "Banner: 15% off December",
        );
      } else if (l.indexOf("size") > -1) {
        reply = "Done. I added a size guide to your site.";
        apply(
          {
            banner: cur.banner,
            sections: cur.sections.concat([
              { name: "Size guide", desc: descs["Size guide"] },
            ]),
          },
          "Added section: Size guide",
        );
      }
      setState({
        chat: chat.concat([
          { who: "you", text: t },
          { who: "oja", text: reply },
        ]),
        chatDraft: "",
      });
    };
    const visible = products.filter((p: any) => p.visible);
    const swatches = ["#9FD0BD", "#F4B63F", "#C9C3F2", "#F0997B"];
    const mode = s.modal || "";
    const editIdx = s.editIdx === undefined ? -1 : s.editIdx;
    const pn = s.pn || "";
    const pnBad = !!s.pTried && !pn.trim();
    const dom = s.domDraft || "";
    const domBad =
      !!s.dTried && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(dom.trim());
    const titles: Record<string, any> = {
      publish: published ? "Unpublish your site?" : "Publish your site?",
      domain: "Connect your own domain",
      section: "Add a page or section",
      product: editIdx >= 0 ? "Edit product" : "Add a product",
    };
    return {
      toast: s.toast || "",
      stLabel: published ? "Live" : "Draft",
      stBg: published ? "#E5F2EC" : "#FFF1D6",
      stFg: published ? "#0B6048" : "#7A4A00",
      publishBtn: published ? "Unpublish" : "Publish site",
      domain: published ? "https://" + domain : domain + " (draft)",
      hasBanner: !!cur.banner,
      banner: cur.banner,
      shopCards: visible.map((p: any, i: any) => ({
        name: p.name,
        price: fmt(p.price),
        swatch: swatches[i % 4],
      })),
      noVisible: visible.length === 0,
      sections: cur.sections,
      chat: chat.map((m: any) => ({
        text: m.text,
        bg: m.who === "you" ? "#0B7A5A" : "#EEF2F0",
        fg: m.who === "you" ? "#fff" : "#0E1B16",
        align: m.who === "you" ? "flex-end" : "flex-start",
      })),
      chatDraft: s.chatDraft || "",
      onChat: (e: any) => setState({ chatDraft: e.target.value }),
      sendChat: (e: any) => {
        e.preventDefault();
        respond(s.chatDraft);
      },
      tryBanner: () => respond("Put 15% off all bags for December"),
      trySize: () => respond("Add a size guide"),
      productRows: products.map((p: any, i: any) => ({
        name: p.name,
        price: fmt(p.price),
        vis: p.visible ? "Visible" : "Hidden",
        edit: () =>
          setState({
            modal: "product",
            editIdx: i,
            pn: p.name,
            pp: String(p.price),
            pv: p.visible,
            pTried: false,
          }),
      })),
      openNewProduct: () =>
        setState({
          modal: "product",
          editIdx: -1,
          pn: "",
          pp: "",
          pv: true,
          pTried: false,
        }),
      versions: labels.length
        ? labels
            .slice()
            .reverse()
            .map((t: any) => ({ text: t }))
        : [{ text: "No changes yet. Oja records each change here." }],
      undo: () => {
        if (!history.length) {
          say("Nothing to undo");
          return;
        }
        setState({
          cur: history[history.length - 1],
          history: history.slice(0, -1),
          labels: labels.slice(0, -1),
        });
        say("Last change undone");
      },
      openDomain: () =>
        setState({ modal: "domain", dTried: false, domDraft: "" }),
      openSection: () => setState({ modal: "section" }),
      openPublish: () => setState({ modal: "publish" }),
      modal: !!mode,
      modalTitle: titles[mode] || "",
      mPublish: mode === "publish",
      mDomain: mode === "domain",
      mSection: mode === "section",
      mProduct: mode === "product",
      closeModal: () => setState({ modal: "" }),
      stop: (e: any) => e.stopPropagation(),
      publishText: published
        ? "Customers will no longer be able to open your site until you publish it again."
        : "Your site goes live at " + domain + ". You can unpublish any time.",
      confirmPublish: () => {
        setState({ published: !published, modal: "" });
        say(published ? "Site unpublished" : "Your site is live");
      },
      domDraft: dom,
      domErr: domBad,
      domCls: domBad ? "field field-bad" : "field",
      onDom: (e: any) => setState({ domDraft: e.target.value }),
      saveDomain: () => {
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(dom.trim())) {
          setState({ dTried: true });
          return;
        }
        setState({ domain: dom.trim().toLowerCase(), modal: "" });
        say("Domain connected (preview only)");
      },
      sectionChoices: [
        "Size guide",
        "Custom order form",
        "December sale page",
        "FAQ",
      ].map((n: any) => ({ name: n, pick: () => add(n) })),
      pn,
      pp: s.pp || "",
      pv: s.pv === undefined ? true : !!s.pv,
      pnErr: pnBad,
      pnCls: pnBad ? "field field-bad" : "field",
      onPn: (e: any) => setState({ pn: e.target.value }),
      onPp: (e: any) => setState({ pp: e.target.value }),
      onPv: (e: any) => setState({ pv: e.target.checked }),
      saveProduct: () => {
        if (!pn.trim()) {
          setState({ pTried: true });
          return;
        }
        const item = {
          name: pn.trim(),
          price: parseInt((s.pp || "0").replace(/[^0-9]/g, ""), 10) || 0,
          visible: s.pv === undefined ? true : !!s.pv,
        };
        const next =
          editIdx >= 0
            ? products.map((p: any, i: any) => (i === editIdx ? item : p))
            : products.concat([item]);
        setState({ products: next, modal: "" });
        say("Product saved");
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
          minHeight: "1300px",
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
            <Link className="nav nav-on" aria-current="page" to="/website">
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
                Website
              </h1>
              <p
                style={{ marginTop: "6px", fontSize: "16px", color: "#4B5B54" }}
              >
                What it is for: your shop online, built and updated by chatting
                with Oja.
              </p>
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "10px",
              }}
            >
              <span
                className="tag"
                style={{ background: v.stBg, color: v.stFg }}
              >
                {v.stLabel}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={v.openSection}
              >
                Add page or section
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={v.openPublish}
              >
                {v.publishBtn}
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
              gap: "20px",
              alignItems: "flex-start",
            }}
          >
            <section style={{ flex: "2 1 480px", minWidth: 0 }}>
              <div className="card" style={{ overflow: "hidden" }}>
                <div
                  style={{
                    background: "#EEF2F0",
                    padding: "12px 16px",
                    display: "flex",
                    alignItems: "center",
                    gap: "10px",
                    borderBottom: "1px solid #DCE6E0",
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: "10px",
                      height: "10px",
                      borderRadius: "50%",
                      background: "#D3D1C7",
                    }}
                  ></span>
                  <span
                    aria-hidden="true"
                    style={{
                      width: "10px",
                      height: "10px",
                      borderRadius: "50%",
                      background: "#D3D1C7",
                    }}
                  ></span>
                  <span
                    aria-hidden="true"
                    style={{
                      width: "10px",
                      height: "10px",
                      borderRadius: "50%",
                      background: "#D3D1C7",
                    }}
                  ></span>
                  <p
                    style={{
                      flex: 1,
                      marginLeft: "8px",
                      background: "#fff",
                      borderRadius: "8px",
                      padding: "6px 12px",
                      fontSize: "13px",
                      color: "#33423B",
                    }}
                  >
                    {v.domain}
                  </p>
                </div>
                <div style={{ padding: "0 0 26px" }}>
                  {v.hasBanner && (
                    <>
                      <p
                        style={{
                          background: "#F4B63F",
                          color: "#412402",
                          textAlign: "center",
                          fontWeight: 600,
                          fontSize: "14px",
                          padding: "10px 12px",
                        }}
                      >
                        {v.banner}
                      </p>
                    </>
                  )}
                  <div
                    style={{
                      background: "#0B7A5A",
                      color: "#fff",
                      padding: "34px 28px",
                    }}
                  >
                    <p
                      style={{
                        fontFamily: "'Space Grotesk',system-ui,sans-serif",
                        fontWeight: 700,
                        fontSize: "30px",
                        letterSpacing: "-0.02em",
                      }}
                    >
                      Ngozi Bags
                    </p>
                    <p
                      style={{
                        marginTop: "8px",
                        fontSize: "16px",
                        lineHeight: 1.5,
                        color: "#E3F3EC",
                        maxWidth: "420px",
                      }}
                    >
                      Handmade ankara bags from Surulere, Lagos. Order on
                      WhatsApp in one tap.
                    </p>
                    <span
                      style={{
                        display: "inline-block",
                        marginTop: "16px",
                        background: "#fff",
                        color: "#08392C",
                        fontWeight: 600,
                        fontSize: "14px",
                        borderRadius: "9px",
                        padding: "10px 16px",
                      }}
                    >
                      Order on WhatsApp
                    </span>
                  </div>
                  <div style={{ padding: "22px 28px 0" }}>
                    <p
                      style={{
                        fontWeight: 700,
                        fontSize: "18px",
                        fontFamily: "'Space Grotesk',system-ui,sans-serif",
                      }}
                    >
                      Shop
                    </p>
                    <div
                      style={{
                        marginTop: "14px",
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "14px",
                      }}
                    >
                      {v.shopCards.map((p: any, index: number) => (
                        <Fragment key={index}>
                          <div
                            style={{
                              flex: "1 1 150px",
                              minWidth: 0,
                              border: "1px solid #DCE6E0",
                              borderRadius: "12px",
                              padding: "14px",
                            }}
                          >
                            <div
                              aria-hidden="true"
                              style={{
                                height: "84px",
                                borderRadius: "8px",
                                background: p.swatch,
                              }}
                            ></div>
                            <p
                              style={{
                                marginTop: "10px",
                                fontWeight: 600,
                                fontSize: "15px",
                              }}
                            >
                              {p.name}
                            </p>
                            <p
                              style={{
                                marginTop: "2px",
                                fontSize: "14px",
                                color: "#33423B",
                              }}
                            >
                              {p.price}
                            </p>
                          </div>
                        </Fragment>
                      ))}
                    </div>
                    {v.noVisible && (
                      <>
                        <p
                          style={{
                            marginTop: "12px",
                            fontSize: "15px",
                            color: "#4B5B54",
                          }}
                        >
                          No products are visible yet.
                        </p>
                      </>
                    )}
                  </div>
                  {v.sections.map((x: any, index: number) => (
                    <Fragment key={index}>
                      <div
                        style={{
                          margin: "18px 28px 0",
                          border: "1.5px dashed #9FD0BD",
                          background: "#F6FBF8",
                          borderRadius: "12px",
                          padding: "16px",
                        }}
                      >
                        <p style={{ fontWeight: 700, fontSize: "16px" }}>
                          {x.name}
                        </p>
                        <p
                          style={{
                            marginTop: "4px",
                            fontSize: "14px",
                            lineHeight: 1.5,
                            color: "#33423B",
                          }}
                        >
                          {x.desc}
                        </p>
                      </div>
                    </Fragment>
                  ))}
                </div>
              </div>
              <p
                style={{
                  marginTop: "10px",
                  fontSize: "13px",
                  color: "#4B5B54",
                }}
              >
                A simplified preview of the site Oja builds for you.
              </p>
            </section>

            <section
              style={{
                flex: "1 1 340px",
                minWidth: 0,
                display: "flex",
                flexDirection: "column",
                gap: "20px",
              }}
            >
              <div className="card" style={{ padding: "22px" }}>
                <h2 style={{ fontSize: "19px", fontWeight: 700 }}>
                  Edit with Oja
                </h2>
                <p
                  style={{
                    marginTop: "4px",
                    fontSize: "14px",
                    lineHeight: 1.5,
                    color: "#4B5B54",
                  }}
                >
                  What it is for: describe a change and Oja makes it.
                </p>
                <div
                  style={{
                    marginTop: "14px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    maxHeight: "230px",
                    overflow: "auto",
                  }}
                >
                  {v.chat.map((m: any, index: number) => (
                    <Fragment key={index}>
                      <div
                        style={{
                          maxWidth: "92%",
                          borderRadius: "12px",
                          padding: "9px 13px",
                          fontSize: "14px",
                          lineHeight: 1.5,
                          background: m.bg,
                          color: m.fg,
                          alignSelf: m.align,
                        }}
                      >
                        {m.text}
                      </div>
                    </Fragment>
                  ))}
                </div>
                <div
                  style={{
                    marginTop: "12px",
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={v.tryBanner}
                  >
                    15% off December
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={v.trySize}
                  >
                    Add a size guide
                  </button>
                </div>
                <form
                  onSubmit={v.sendChat}
                  style={{ marginTop: "12px", display: "flex", gap: "8px" }}
                >
                  <label
                    htmlFor="w-chat"
                    style={{ position: "absolute", left: "-9999px" }}
                  >
                    Tell Oja what to change
                  </label>
                  <input
                    id="w-chat"
                    className="field"
                    type="text"
                    placeholder="Tell Oja what to change"
                    value={v.chatDraft}
                    onChange={v.onChat}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    style={{ minHeight: "46px" }}
                  >
                    Send
                  </button>
                </form>
              </div>

              <div className="card" style={{ padding: "22px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    flexWrap: "wrap",
                  }}
                >
                  <h2 style={{ fontSize: "19px", fontWeight: 700 }}>
                    Products
                  </h2>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={v.openNewProduct}
                  >
                    + Add
                  </button>
                </div>
                <p
                  style={{
                    marginTop: "4px",
                    fontSize: "14px",
                    lineHeight: 1.5,
                    color: "#4B5B54",
                  }}
                >
                  What it is for: what customers can buy.
                </p>
                <div
                  style={{
                    marginTop: "12px",
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  {v.productRows.map((p: any, index: number) => (
                    <Fragment key={index}>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: "8px 12px",
                          padding: "12px 0",
                          borderTop: "1px solid #E5ECE8",
                        }}
                      >
                        <div style={{ flex: "1 1 120px", minWidth: 0 }}>
                          <p style={{ fontWeight: 600, fontSize: "15px" }}>
                            {p.name}
                          </p>
                          <p style={{ fontSize: "13px", color: "#4B5B54" }}>
                            {p.price} · {p.vis}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={p.edit}
                        >
                          Edit
                        </button>
                      </div>
                    </Fragment>
                  ))}
                </div>
              </div>

              <div className="card" style={{ padding: "22px" }}>
                <h2 style={{ fontSize: "19px", fontWeight: 700 }}>Domain</h2>
                <p
                  style={{
                    marginTop: "4px",
                    fontSize: "14px",
                    lineHeight: 1.5,
                    color: "#4B5B54",
                  }}
                >
                  What it is for: the web address customers type.
                </p>
                <p
                  style={{
                    marginTop: "12px",
                    fontWeight: 600,
                    fontSize: "15px",
                  }}
                >
                  {v.domain}
                </p>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ marginTop: "12px" }}
                  onClick={v.openDomain}
                >
                  Connect your own domain
                </button>
              </div>

              <div className="card" style={{ padding: "22px" }}>
                <h2 style={{ fontSize: "19px", fontWeight: 700 }}>
                  Version history
                </h2>
                <p
                  style={{
                    marginTop: "4px",
                    fontSize: "14px",
                    lineHeight: 1.5,
                    color: "#4B5B54",
                  }}
                >
                  What it is for: undo a change you don't like.
                </p>
                <div
                  style={{
                    marginTop: "12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  {v.versions.map((v: any, index: number) => (
                    <Fragment key={index}>
                      <p
                        style={{
                          fontSize: "14px",
                          lineHeight: 1.4,
                          padding: "8px 0",
                          borderTop: "1px solid #E5ECE8",
                        }}
                      >
                        {v.text}
                      </p>
                    </Fragment>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ marginTop: "12px" }}
                  onClick={v.undo}
                >
                  Undo last change
                </button>
              </div>
            </section>
          </div>

          {v.modal && (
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
                onClick={v.closeModal}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label={v.modalTitle}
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
                      {v.modalTitle}
                    </h2>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={v.closeModal}
                    >
                      Close
                    </button>
                  </div>

                  {v.mPublish && (
                    <>
                      <p
                        style={{
                          fontSize: "16px",
                          lineHeight: 1.6,
                          color: "#33423B",
                        }}
                      >
                        {v.publishText}
                      </p>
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
                          onClick={v.confirmPublish}
                        >
                          {v.publishBtn}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={v.closeModal}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {v.mDomain && (
                    <>
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                        }}
                      >
                        <label
                          htmlFor="w-dom"
                          style={{ fontWeight: 600, fontSize: "15px" }}
                        >
                          Your domain
                        </label>
                        <input
                          id="w-dom"
                          className={v.domCls}
                          type="text"
                          placeholder="e.g. ngozibags.com"
                          value={v.domDraft}
                          onChange={v.onDom}
                        />
                        {v.domErr && (
                          <>
                            <p
                              role="alert"
                              style={{ fontSize: "14px", color: "#B42318" }}
                            >
                              Enter a domain like ngozibags.com.
                            </p>
                          </>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={v.saveDomain}
                      >
                        Connect domain
                      </button>
                    </>
                  )}

                  {v.mSection && (
                    <>
                      <p
                        style={{
                          fontSize: "15px",
                          lineHeight: 1.5,
                          color: "#4B5B54",
                        }}
                      >
                        Choose what to add. Oja builds it into your site.
                      </p>
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "10px",
                        }}
                      >
                        {v.sectionChoices.map((c: any, index: number) => (
                          <Fragment key={index}>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              style={{
                                justifyContent: "flex-start",
                                textAlign: "left",
                              }}
                              onClick={c.pick}
                            >
                              {c.name}
                            </button>
                          </Fragment>
                        ))}
                      </div>
                    </>
                  )}

                  {v.mProduct && (
                    <>
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                        }}
                      >
                        <label
                          htmlFor="w-pn"
                          style={{ fontWeight: 600, fontSize: "15px" }}
                        >
                          Product name
                        </label>
                        <input
                          id="w-pn"
                          className={v.pnCls}
                          type="text"
                          value={v.pn}
                          onChange={v.onPn}
                        />
                        {v.pnErr && (
                          <>
                            <p
                              role="alert"
                              style={{ fontSize: "14px", color: "#B42318" }}
                            >
                              Enter a product name.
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
                          htmlFor="w-pp"
                          style={{ fontWeight: 600, fontSize: "15px" }}
                        >
                          Price (₦)
                        </label>
                        <input
                          id="w-pp"
                          className="field"
                          type="text"
                          inputMode="numeric"
                          value={v.pp}
                          onChange={v.onPp}
                        />
                      </div>
                      <label
                        htmlFor="w-pv"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "12px",
                          fontSize: "15px",
                          cursor: "pointer",
                        }}
                      >
                        <input
                          id="w-pv"
                          type="checkbox"
                          checked={v.pv}
                          onChange={v.onPv}
                          style={{
                            width: "22px",
                            height: "22px",
                            margin: 0,
                            accentColor: "#0B7A5A",
                          }}
                        />
                        <span>Show this product on my website</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={v.saveProduct}
                      >
                        Save product
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </>
  );
}
