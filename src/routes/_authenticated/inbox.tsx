// @ts-nocheck -- Prototype state contains heterogeneous, page-local records.
import { Fragment, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import type { CSSProperties } from 'react'

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\ntextarea.field{padding:12px 14px;min-height:96px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#E5F2EC;color:#0B6048}\n.tag-warn{background:#FFF1D6;color:#7A4A00}\n.convo{display:block;width:100%;box-sizing:border-box;text-align:left;border:0;border-bottom:1px solid #E5ECE8;background:#fff;padding:14px 16px;cursor:pointer;min-height:44px}\n.convo:hover{background:#F4F9F6}\n.tabbtn{flex:1 1 auto;min-height:44px;border:1.5px solid #B7C6BE;background:#fff;border-radius:10px;font-weight:600;font-size:14px;cursor:pointer;color:#0E1B16}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n"

function toStyle(value: string): CSSProperties {
  return Object.fromEntries((value || '').split(';').filter(Boolean).map(part => {
    const colon = part.indexOf(':')
    return [part.slice(0, colon).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase()), part.slice(colon + 1).trim()]
  })) as CSSProperties
}

export const Route = createFileRoute('/_authenticated/inbox')({
  head: () => ({ meta: [
    { title: "Oja inbox" },
    { name: 'description', content: "Manage customer conversations across WhatsApp, Instagram and your website." },
    { property: 'og:title', content: "Oja inbox" },
    { property: 'og:description', content: "Manage customer conversations across WhatsApp, Instagram and your website." },
  ] }),
  component: Inbox,
})

function Inbox() {
  const [state, updateState] = useState({})
  const setState = (patch) => updateState(previous => ({ ...previous, ...patch }))

  function say(msg) {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: '' }), 2600);
  }
  function renderVals() {
    const s = state || {};
    const convs = [
      { id: 'c2', name: 'Chidi Eze', ch: 'WhatsApp', when: '1 hr ago', mode: 'you', orders: 3, spent: '₦71,500', likes: 'Ankara clutch', sug: 'I can do ₦22,000 for both clutches, delivery included. Shall I send the payment link?', msgs: [{ w: 'c', t: 'Hi, I want two ankara clutches.' }, { w: 'o', t: 'Great choice! They are ₦12,000 each, so ₦24,000 for two.' }, { w: 'c', t: 'Can you do ₦20,000 for both?' }] },
      { id: 'c4', name: 'Sade Johnson', ch: 'WhatsApp', when: '3 hrs ago', mode: 'you', orders: 2, spent: '₦37,000', likes: 'Green tote', sug: 'Hi Sade! The green clutch just arrived. Want photos?', msgs: [{ w: 'c', t: 'Hello, do you have a green clutch yet?' }] },
      { id: 'c1', name: 'Tolu Adeyemi', ch: 'Instagram', when: '12 min ago', mode: 'oja', orders: 1, spent: '₦18,500', likes: 'Green tote', sug: '', msgs: [{ w: 'c', t: 'Hi! Is the green tote still available?' }, { w: 'o', t: 'Yes, it is ₦18,500. Should I send you a payment link?' }, { w: 'c', t: 'Yes please!' }, { w: 'o', t: 'Payment received. Your receipt is on its way. Thank you, Tolu!' }] },
      { id: 'c6', name: 'Bola Adeyinka', ch: 'WhatsApp', when: '2 hrs ago', mode: 'you', orders: 1, spent: '₦0', likes: 'Mini tote', sug: 'Hi Bola! Your order #1039 is waiting. Here is the payment link whenever you are ready.', msgs: [{ w: 'c', t: 'Hi, is my order #1039 still reserved? I will pay today.' }] },
      { id: 'c3', name: 'Halima Sani', ch: 'Website chat', when: '40 min ago', mode: 'oja', orders: 1, spent: '₦9,500', likes: 'Mini tote', sug: '', msgs: [{ w: 'c', t: 'Do you deliver to Kano?' }, { w: 'o', t: 'Yes, delivery to Kano takes 3 to 4 days and costs ₦2,500.' }] },
      { id: 'c5', name: 'Funke Bello', ch: 'Instagram', when: 'Yesterday', mode: 'oja', orders: 4, spent: '₦92,000', likes: 'Ankara clutch', sug: '', msgs: [{ w: 'o', t: 'Your receipt for order #1038 has been sent. Thank you, Funke!' }] }
    ];
    const modes = s.modes || {};
    const extra = s.extra || {};
    const modeOf = (c) => modes[c.id] || c.mode;
    const sel = convs.filter((c) => c.id === (s.sel || 'c2'))[0];
    const tab = s.tab || 'all';
    const needs = convs.filter((c) => modeOf(c) === 'you');
    const shown = tab === 'needs' ? needs : convs;
    const rows = shown.map((c) => {
      const msgs = c.msgs.concat(extra[c.id] || []);
      const last = msgs[msgs.length - 1].t;
      const m = modeOf(c);
      return {
        name: c.name, when: c.when, channel: c.ch,
        last: last.length > 70 ? last.slice(0, 68) + '...' : last,
        status: m === 'you' ? 'Needs you' : 'Oja handling',
        tagCls: m === 'you' ? 'tag tag-warn' : 'tag',
        bg: c.id === sel.id ? '#EAF4EF' : '#fff',
        current: c.id === sel.id ? 'true' : 'false',
        pick: () => setState({ sel: c.id, draft: '' })
      };
    });
    const msgs = sel.msgs.concat(extra[sel.id] || []);
    const thread = msgs.map((m) => {
      const cust = m.w === 'c';
      const you = m.w === 'y';
      return {
        text: m.t,
        label: cust ? sel.name : (you ? 'You' : 'Oja'),
        align: cust ? 'flex-start' : 'flex-end',
        talign: cust ? 'left' : 'right',
        bg: cust ? '#EEF2F0' : (you ? '#0B7A5A' : '#D6EBE1'),
        fg: you ? '#fff' : '#0E1B16'
      };
    });
    const selMode = modeOf(sel);
    const prices = { 'Green tote': 18500, 'Ankara clutch': 12000, 'Mini tote': 9500 };
    const oItem = s.oItem || 'Green tote';
    const qty = parseInt(s.oQty || '1', 10) || 1;
    const total = '₦' + (prices[oItem] * qty).toLocaleString('en-US');
    const initials = sel.name.split(' ').map((p) => p[0]).join('');
    return {
      toast: s.toast || '',
      needsCount: needs.length,
      allOn: tab === 'all' ? 'true' : 'false',
      needsOn: tab === 'needs' ? 'true' : 'false',
      allStyle: tab === 'all' ? 'background:#0B7A5A;color:#fff;border-color:#0B7A5A' : '',
      needsStyle: tab === 'needs' ? 'background:#0B7A5A;color:#fff;border-color:#0B7A5A' : '',
      tabAll: () => setState({ tab: 'all' }),
      tabNeeds: () => setState({ tab: 'needs' }),
      rows,
      emptyList: shown.length === 0,
      selName: sel.name, selChannel: 'via ' + sel.ch,
      selInitials: initials, selOrders: String(sel.orders), selSpent: sel.spent, selLikes: sel.likes,
      thread,
      isOja: selMode === 'oja', isYou: selMode === 'you',
      takeOver: () => { setState({ modes: { ...modes, [sel.id]: 'you' } }); say('You took over this chat'); },
      handBack: () => { setState({ modes: { ...modes, [sel.id]: 'oja' } }); say('Oja is handling this chat again'); },
      suggestion: sel.sug || 'Thanks for your message! How can I help?',
      useSuggestion: () => setState({ draft: sel.sug || 'Thanks for your message! How can I help?' }),
      draft: s.draft || '',
      onDraft: (e) => setState({ draft: e.target.value }),
      send: () => {
        const t = (s.draft || '').trim();
        if (!t) { say('Type a reply first'); return; }
        setState({ extra: { ...extra, [sel.id]: (extra[sel.id] || []).concat([{ w: 'y', t }]) }, draft: '' });
        say('Reply sent');
      },
      orderOpen: !!s.orderOpen,
      openOrder: () => setState({ orderOpen: true }),
      closeOrder: () => setState({ orderOpen: false }),
      stop: (e) => e.stopPropagation(),
      oItem, oQty: s.oQty || '1', oTotal: total,
      onOItem: (e) => setState({ oItem: e.target.value }),
      onOQty: (e) => setState({ oQty: e.target.value }),
      createOrder: () => { setState({ orderOpen: false }); say('Order created and payment link sent to ' + sel.name); }
    };
  }
  const v = renderVals()
  return <><style>{css}</style>
<div style={{"position": "relative", "display": "flex", "flexWrap": "wrap", "minHeight": "1100px", "background": "#F4F7F5"}}>

<aside className="side dark">
<Link to="/" aria-label="Oja home" style={{"display": "flex", "alignItems": "center", "gap": "10px", "color": "#fff", "padding": "4px 14px 18px"}}>
<svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "22px"}}>Oja</span>
</Link>
<nav aria-label="App" style={{"display": "flex", "flexDirection": "column", "gap": "4px"}}>
<Link className="nav" to="/dashboard"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="8" rx="1.5"></rect><rect x="13.5" y="3.5" width="7" height="5" rx="1.5"></rect><rect x="13.5" y="11.5" width="7" height="9" rx="1.5"></rect><rect x="3.5" y="14.5" width="7" height="6" rx="1.5"></rect></svg><span>Dashboard</span></Link>
<Link className="nav nav-on" aria-current="page" to="/inbox"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"></path></svg><span style={{"flex": "1"}}>Inbox</span><span style={{"background": "#F4B63F", "color": "#412402", "borderRadius": "999px", "fontSize": "12px", "fontWeight": "700", "padding": "2px 8px"}}>{v.needsCount}</span></Link>
<Link className="nav" to="/orders"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4z"></path><path d="M4 8l8 4 8-4M12 12v8"></path></svg><span>Orders</span></Link>
<Link className="nav" to="/customers"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"></circle><path d="M3.5 19c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5"></path><circle cx="17" cy="9.5" r="2.5"></circle><path d="M16.5 14.2c2.4.1 3.8 1.6 4.3 4.3"></path></svg><span>Customers</span></Link>
<Link className="nav" to="/website"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"></path></svg><span>Website</span></Link>
<Link className="nav" to="/follow-ups"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 3L10 14"></path><path d="M21 3l-7 18-4-7-7-4z"></path></svg><span>Follow-ups</span></Link>
<Link className="nav" to="/insights"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 20V11M12 20V5M19 20v-7"></path></svg><span>Insights</span></Link>
<Link className="nav" to="/settings"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"></path></svg><span>Settings</span></Link>
</nav>
<div style={{"marginTop": "28px", "borderTop": "1px solid rgba(255,255,255,0.16)", "padding": "18px 14px 0"}}>
<p style={{"color": "#fff", "fontWeight": "600", "fontSize": "15px"}}>Ngozi Bags</p>
<p style={{"marginTop": "2px", "color": "#B4C8BF", "fontSize": "13px"}}>Early access · sample data</p>
<Link to="/signin" style={{"display": "inline-block", "marginTop": "14px", "color": "#F4B63F", "fontWeight": "600", "fontSize": "14px", "textDecoration": "underline"}}>Sign out</Link>
</div>
</aside>

<main style={{"flex": "999 1 560px", "minWidth": "0", "boxSizing": "border-box", "padding": "32px 36px 64px"}}>
<header style={{"marginBottom": "22px"}}>
<h1 style={{"fontSize": "32px", "lineHeight": "1.15", "fontWeight": "700"}}>Inbox</h1>
<p style={{"marginTop": "6px", "fontSize": "16px", "color": "#4B5B54"}}>What it is for: every customer chat from WhatsApp, Instagram and your website, in one place.</p>
</header>

{Boolean(v.toast) && <>
<p role="status" style={{"marginBottom": "18px", "background": "#0E1B16", "color": "#fff", "borderRadius": "10px", "padding": "12px 16px", "fontSize": "15px"}}>{v.toast}</p>
</>}

<div style={{"display": "flex", "flexWrap": "wrap", "gap": "18px", "alignItems": "flex-start"}}>

<section className="card" style={{"flex": "1 1 300px", "minWidth": "0", "overflow": "hidden"}}>
<div style={{"display": "flex", "gap": "8px", "padding": "14px"}}>
<button type="button" className="tabbtn" onClick={v.tabAll} aria-pressed={v.allOn} style={toStyle(v.allStyle)}>All</button>
<button type="button" className="tabbtn" onClick={v.tabNeeds} aria-pressed={v.needsOn} style={toStyle(v.needsStyle)}>Needs you ({v.needsCount})</button>
</div>
<div>
{v.rows.map((r, index) => <Fragment key={index}>
<button type="button" className="convo" onClick={r.pick} aria-current={r.current} style={{"background": r.bg}}>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "10px", "alignItems": "baseline"}}>
<span style={{"fontWeight": "600", "fontSize": "15px"}}>{r.name}</span>
<span style={{"fontSize": "12px", "color": "#4B5B54"}}>{r.when}</span>
</div>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.4", "color": "#33423B"}}>{r.last}</p>
<div style={{"marginTop": "8px", "display": "flex", "gap": "6px", "flexWrap": "wrap"}}><span className="tag">{r.channel}</span><span className={r.tagCls}>{r.status}</span></div>
</button>
</Fragment>)}
{Boolean(v.emptyList) && <><p style={{"padding": "20px 16px", "fontSize": "15px", "color": "#4B5B54"}}>Nothing needs you right now.</p></>}
</div>
</section>

<section className="card" style={{"flex": "2 1 420px", "minWidth": "0", "display": "flex", "flexDirection": "column"}}>
<div style={{"padding": "18px 22px", "borderBottom": "1px solid #E5ECE8", "display": "flex", "flexWrap": "wrap", "gap": "12px", "justifyContent": "space-between", "alignItems": "center"}}>
<div>
<h2 style={{"fontSize": "20px", "fontWeight": "700"}}>{v.selName}</h2>
<p style={{"marginTop": "2px", "fontSize": "14px", "color": "#4B5B54"}}>{v.selChannel}</p>
</div>
{Boolean(v.isOja) && <><button type="button" className="btn btn-ghost btn-sm" onClick={v.takeOver}>Take over</button></>}
{Boolean(v.isYou) && <><button type="button" className="btn btn-ghost btn-sm" onClick={v.handBack}>Hand back to Oja</button></>}
</div>
<div style={{"padding": "20px 22px", "display": "flex", "flexDirection": "column", "gap": "10px", "minHeight": "340px"}}>
{v.thread.map((m, index) => <Fragment key={index}>
<div style={{"maxWidth": "78%", "alignSelf": m.align}}>
<p style={{"fontSize": "12px", "color": "#4B5B54", "marginBottom": "3px", "textAlign": m.talign}}>{m.label}</p>
<div style={{"borderRadius": "14px", "padding": "10px 14px", "fontSize": "15px", "lineHeight": "1.5", "background": m.bg, "color": m.fg}}>{m.text}</div>
</div>
</Fragment>)}
</div>
<div style={{"padding": "18px 22px", "borderTop": "1px solid #E5ECE8", "background": "#FAFCFB", "borderRadius": "0 0 14px 14px"}}>
{Boolean(v.isOja) && <>
<p style={{"fontSize": "15px", "lineHeight": "1.5", "color": "#33423B"}}>Oja is handling this chat and replying for you. Take over if you want to reply yourself.</p>
</>}
{Boolean(v.isYou) && <>
<div style={{"border": "1.5px dashed #9FD0BD", "background": "#F1F7F4", "borderRadius": "12px", "padding": "12px 14px", "display": "flex", "flexWrap": "wrap", "gap": "10px", "alignItems": "center", "justifyContent": "space-between"}}>
<p style={{"flex": "1 1 240px", "fontSize": "14px", "lineHeight": "1.5", "color": "#33423B"}}><span style={{"fontWeight": "600"}}>Oja suggests:</span> {v.suggestion}</p>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.useSuggestion}>Use this</button>
</div>
<label htmlFor="ib-reply" style={{"display": "block", "marginTop": "14px", "fontWeight": "600", "fontSize": "15px"}}>Your reply</label>
<textarea id="ib-reply" className="field" style={{"marginTop": "8px"}} placeholder="Type your reply" value={v.draft} onChange={v.onDraft}></textarea>
<div style={{"marginTop": "12px", "display": "flex", "flexWrap": "wrap", "gap": "10px"}}>
<button type="button" className="btn btn-primary btn-sm" onClick={v.send}>Send reply</button>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.openOrder}>Create order from chat</button>
</div>
</>}
</div>
</section>

<aside className="card" style={{"flex": "1 1 260px", "minWidth": "0", "padding": "22px"}}>
<h2 style={{"fontSize": "18px", "fontWeight": "700"}}>Customer</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: know who you are talking to.</p>
<div aria-hidden="true" style={{"marginTop": "16px", "width": "52px", "height": "52px", "borderRadius": "50%", "background": "#E5F2EC", "color": "#0B6048", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontWeight": "700", "fontSize": "18px"}}>{v.selInitials}</div>
<p style={{"marginTop": "12px", "fontWeight": "600", "fontSize": "17px"}}>{v.selName}</p>
<div style={{"marginTop": "14px", "display": "flex", "flexDirection": "column", "gap": "10px", "fontSize": "15px"}}>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "10px"}}><span style={{"color": "#4B5B54"}}>Orders</span><span style={{"fontWeight": "600"}}>{v.selOrders}</span></div>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "10px"}}><span style={{"color": "#4B5B54"}}>Total spent</span><span style={{"fontWeight": "600"}}>{v.selSpent}</span></div>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "10px"}}><span style={{"color": "#4B5B54"}}>Likes</span><span style={{"fontWeight": "600", "textAlign": "right"}}>{v.selLikes}</span></div>
</div>
<div style={{"marginTop": "20px", "display": "flex", "flexDirection": "column", "gap": "10px"}}>
<Link className="btn btn-ghost btn-sm" to="/customers">View full profile</Link>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.openOrder}>Create order from chat</button>
</div>
</aside>
</div>

{Boolean(v.orderOpen) && <>
<div style={{"position": "absolute", "left": "0", "top": "0", "right": "0", "bottom": "0", "zIndex": "50", "background": "rgba(14,27,22,0.45)", "display": "flex", "justifyContent": "center", "alignItems": "flex-start", "padding": "0 16px", "boxSizing": "border-box"}} onClick={v.closeOrder}>
<div role="dialog" aria-modal="true" aria-label="Create order" onClick={v.stop} style={{"position": "sticky", "top": "60px", "marginTop": "60px", "width": "500px", "maxWidth": "100%", "boxSizing": "border-box", "background": "#fff", "borderRadius": "16px", "padding": "28px", "display": "flex", "flexDirection": "column", "gap": "18px"}}>
<div style={{"display": "flex", "alignItems": "center", "justifyContent": "space-between", "gap": "12px"}}>
<h2 style={{"fontSize": "24px", "fontWeight": "700"}}>New order for {v.selName}</h2>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.closeOrder}>Close</button>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="o-item" style={{"fontWeight": "600", "fontSize": "15px"}}>Product</label>
<select id="o-item" className="field" value={v.oItem} onChange={v.onOItem}>
<option value="Green tote">Green tote (₦18,500)</option>
<option value="Ankara clutch">Ankara clutch (₦12,000)</option>
<option value="Mini tote">Mini tote (₦9,500)</option>
</select>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="o-qty" style={{"fontWeight": "600", "fontSize": "15px"}}>Quantity</label>
<input id="o-qty" className="field" type="text" inputMode="numeric" value={v.oQty} onChange={v.onOQty} />
</div>
<p style={{"fontSize": "16px", "fontWeight": "600"}}>Total: {v.oTotal}</p>
<button type="button" className="btn btn-primary" onClick={v.createOrder}>Create order and send payment link</button>
</div>
</div>
</>}
</main>
</div>
</>
}
