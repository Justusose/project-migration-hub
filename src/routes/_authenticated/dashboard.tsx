// @ts-nocheck -- Prototype state contains heterogeneous, page-local records.
import { Fragment, useState } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import type { CSSProperties } from 'react'

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\ntextarea.field{padding:12px 14px;min-height:110px;line-height:1.5;resize:vertical}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.iconbtn{width:44px;height:44px;border-radius:10px;border:1.5px solid #B7C6BE;background:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;position:relative}\n.iconbtn:hover{background:#EEF5F1}\n.pop{position:relative}\n.popmenu{position:absolute;right:0;top:52px;z-index:40;width:300px;box-sizing:border-box;background:#fff;border:1px solid #DCE6E0;border-radius:14px;padding:8px;box-shadow:0 8px 24px rgba(14,27,22,0.14)}\n.rowlink{display:block;padding:12px;border-radius:10px;color:#0E1B16;font-size:15px;line-height:1.4}\n.rowlink:hover{background:#F1F7F4;color:#0E1B16}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;background:#E5F2EC;color:#0B6048}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n"

function toStyle(value: string): CSSProperties {
  return Object.fromEntries((value || '').split(';').filter(Boolean).map(part => {
    const colon = part.indexOf(':')
    return [part.slice(0, colon).trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase()), part.slice(colon + 1).trim()]
  })) as CSSProperties
}

export const Route = createFileRoute('/_authenticated/dashboard')({
  head: () => ({ meta: [
    { title: "Oja dashboard" },
    { name: 'description', content: "Review sales, approvals, setup progress and recent activity for Ngozi Bags." },
    { property: 'og:title', content: "Oja dashboard" },
    { property: 'og:description', content: "Review sales, approvals, setup progress and recent activity for Ngozi Bags." },
  ] }),
  component: Dashboard,
})

function Dashboard() {
  const [state, updateState] = useState({})
  const setState = (patch) => updateState(previous => ({ ...previous, ...patch }))

  function top() { try { window.scrollTo(0, 0); } catch (e) {} }
  function say(msg) {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: '' }), 2600);
  }
  function shell(s) {
    const panel = s.panel || '';
    const msgs = s.askMsgs || [{ who: 'oja', text: 'Hi Ngozi! Ask me anything, or tell me what to do.' }];
    const send = (text) => {
      const t = (text || '').trim();
      if (!t) return;
      const l = t.toLowerCase();
      let r = 'I can do that. In the live product, I would prepare it and ask you to approve.';
      if (l.indexOf('paid') > -1) r = '4 orders are waiting for payment, ₦96,500 in total. Want me to send reminders?';
      else if (l.indexOf('sales') > -1) r = 'You made ₦212,000 this week, up from ₦171,000 last week. The green tote sold most.';
      else if (l.indexOf('sale') > -1 || l.indexOf('december') > -1) r = 'Draft: "Our December sale is on! 15% off all bags until 31 Dec." Want me to send it to repeat customers?';
      setState({ askMsgs: msgs.concat([{ who: 'you', text: t }, { who: 'oja', text: r }]), askDraft: '' });
    };
    return {
      showAsk: panel === 'ask',
      showNotif: panel === 'notif',
      showNew: panel === 'new',
      openAsk: () => { top(); setState({ panel: 'ask' }); },
      openNotif: () => setState({ panel: panel === 'notif' ? '' : 'notif' }),
      openNew: () => setState({ panel: panel === 'new' ? '' : 'new' }),
      closePanel: () => setState({ panel: '' }),
      askMsgs: msgs.map((m) => ({ text: m.text, bg: m.who === 'you' ? '#0B7A5A' : '#EEF2F0', fg: m.who === 'you' ? '#fff' : '#0E1B16', align: m.who === 'you' ? 'flex-end' : 'flex-start' })),
      askDraft: s.askDraft || '',
      onAskDraft: (e) => setState({ askDraft: e.target.value }),
      sendAsk: (e) => { e.preventDefault(); send(s.askDraft); },
      chipPaid: () => send('Who hasn’t paid?'),
      chipSales: () => send('Show this week’s sales'),
      chipDraft: () => send('Draft a December sale message'),
      stop: (e) => e.stopPropagation()
    };
  }
  function renderVals() {
    const s = state || {};
    const all = [
      { id: 'a1', tag: 'Payment', title: 'Tolu Adeyemi paid ₦18,500 for order #1042', detail: 'Oja matched this transfer to order #1042 (Green tote). Approving sends Tolu a receipt on Instagram.', action: 'Approve and send receipt', msg: '' },
      { id: 'a2', tag: 'Delivery', title: 'Book delivery for order #1042 to Ibadan', detail: 'Oja chose the delivery option you used last time for Ibadan. Approving books the pickup for tomorrow morning.', action: 'Approve booking', msg: '' },
      { id: 'a3', tag: 'Follow-up', title: 'Remind Chidi Eze about unpaid order #1041', detail: 'Order #1041 (Ankara clutch x2, ₦24,000) has been unpaid for 2 days.', action: 'Approve and send', msg: 'Hi Chidi, a quick reminder that your order #1041 is waiting for you. Here is the payment link whenever you are ready. Thank you!' },
      { id: 'a4', tag: 'Follow-up', title: 'Message Sade Johnson about a reorder', detail: 'Sade last ordered 74 days ago and liked the green tote. The new green clutch just arrived.', action: 'Approve and send', msg: 'Hi Sade, our new green clutch just arrived and I thought of you. Want me to send photos?' }
    ];
    const gone = s.gone || [];
    const left = all.filter((a) => gone.indexOf(a.id) < 0);
    const sel = all.filter((a) => a.id === s.sel)[0];
    const approvals = left.map((a) => ({ tag: a.tag, title: a.title, review: () => { top(); setState({ sel: a.id, draft: a.msg }); } }));
    const added = !!s.productAdded;
    const steps = [
      { label: 'Create your account', done: true },
      { label: 'Describe your business', done: true },
      { label: 'Connect WhatsApp', done: false, href: '/settings', btn: 'Connect' },
      { label: 'Connect Instagram', done: false, href: '/settings', btn: 'Connect' },
      { label: 'Add your first products', done: added, modal: true, btn: 'Add' },
      { label: 'Review and publish your site', done: false, href: '/website', btn: 'Review' }
    ];
    const doneCount = steps.filter((c) => c.done).length;
    const stepRows = steps.map((c) => ({
      label: c.label, done: c.done, todo: !c.done,
      hasLink: !c.done && !!c.href, hasModal: !c.done && !!c.modal,
      href: c.href || '', btn: c.btn || '',
      open: () => { top(); setState({ modal: 'product' }); }
    }));
    const vals = [24000, 31000, 18500, 42000, 29000, 52500, 15000];
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const max = 52500;
    const bars = vals.map((v, i) => {
      const h = Math.round((v / max) * 150);
      return { x: 24 + i * 76, tx: 46 + i * 76, y: 190 - h, h, vy: 184 - h, val: '₦' + Math.round(v / 1000) + 'k', day: days[i], fill: v === max ? '#0B7A5A' : '#9FD0BD' };
    });
    const products = [
      { name: 'Green tote', sold: 18, pct: 100 },
      { name: 'Ankara clutch', sold: 11, pct: 61 },
      { name: 'Mini tote', sold: 9, pct: 50 }
    ];
    const activity = [
      { text: 'Tolu Adeyemi paid ₦18,500', when: '12 min ago' },
      { text: 'New order #1043 from Halima Sani', when: '40 min ago' },
      { text: 'Chidi Eze replied on WhatsApp', when: '1 hr ago' },
      { text: 'Receipt sent to Funke Bello', when: '3 hrs ago' },
      { text: 'Website updated: December banner', when: 'Yesterday' }
    ];
    const pName = s.pName || '';
    return {
      ...shell(s),
      toast: s.toast || '',
      approvals,
      noApprovals: left.length === 0,
      approveAll: () => { setState({ gone: all.map((a) => a.id) }); say('All approvals sent'); },
      drawerOpen: !!sel,
      selTag: sel ? sel.tag : '',
      selTitle: sel ? sel.title : '',
      selDetail: sel ? sel.detail : '',
      selAction: sel ? sel.action : '',
      hasMsg: !!(sel && sel.msg),
      draft: s.draft || '',
      onDraft: (e) => setState({ draft: e.target.value }),
      closeDrawer: () => setState({ sel: '' }),
      approve: () => { setState({ gone: gone.concat([s.sel]), sel: '' }); say('Approved. Oja is on it.'); },
      skip: () => { setState({ gone: gone.concat([s.sel]), sel: '' }); say('Skipped'); },
      steps: stepRows,
      doneCount,
      pct: Math.round((doneCount / 6) * 100),
      bars,
      products,
      activity,
      productOpen: s.modal === 'product',
      openProduct: () => { top(); setState({ modal: 'product' }); },
      closeProduct: () => setState({ modal: '' }),
      pName,
      pPrice: s.pPrice || '',
      pDesc: s.pDesc || '',
      pNameErr: !!s.pTried && !pName.trim(),
      pNameCls: (!!s.pTried && !pName.trim()) ? 'field field-bad' : 'field',
      onPName: (e) => setState({ pName: e.target.value }),
      onPPrice: (e) => setState({ pPrice: e.target.value }),
      onPDesc: (e) => setState({ pDesc: e.target.value }),
      saveProduct: () => {
        if (!pName.trim()) { setState({ pTried: true }); return; }
        setState({ modal: '', productAdded: true, pName: '', pPrice: '', pDesc: '', pTried: false });
        say('Product added. Oja is writing the listing.');
      }
    };
  }
  const v = renderVals()
  return <><style>{css}</style>
<div style={{"position": "relative", "display": "flex", "flexWrap": "wrap", "minHeight": "1000px", "background": "#F4F7F5"}}>

<aside className="side dark">
<Link to="/" aria-label="Oja home" style={{"display": "flex", "alignItems": "center", "gap": "10px", "color": "#fff", "padding": "4px 14px 18px"}}>
<svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "22px"}}>Oja</span>
</Link>
<nav aria-label="App" style={{"display": "flex", "flexDirection": "column", "gap": "4px"}}>
<Link className="nav nav-on" aria-current="page" to="/dashboard"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="8" rx="1.5"></rect><rect x="13.5" y="3.5" width="7" height="5" rx="1.5"></rect><rect x="13.5" y="11.5" width="7" height="9" rx="1.5"></rect><rect x="3.5" y="14.5" width="7" height="6" rx="1.5"></rect></svg><span>Dashboard</span></Link>
<Link className="nav" to="/inbox"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"></path></svg><span style={{"flex": "1"}}>Inbox</span><span style={{"background": "#F4B63F", "color": "#412402", "borderRadius": "999px", "fontSize": "12px", "fontWeight": "700", "padding": "2px 8px"}}>3</span></Link>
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

<header style={{"display": "flex", "flexWrap": "wrap", "alignItems": "center", "justifyContent": "space-between", "gap": "16px", "marginBottom": "28px"}}>
<div>
<h1 style={{"fontSize": "32px", "lineHeight": "1.15", "fontWeight": "700"}}>Dashboard</h1>
<p style={{"marginTop": "6px", "fontSize": "16px", "color": "#4B5B54"}}>Welcome back, Ngozi. Here is how Ngozi Bags is doing.</p>
</div>
<div style={{"display": "flex", "flexWrap": "wrap", "alignItems": "center", "gap": "10px"}}>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.openAsk}>Ask Oja</button>
<div className="pop">
<button type="button" className="iconbtn" aria-label="Notifications" onClick={v.openNotif}>
<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0E1B16" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15z"></path><path d="M10 21h4"></path></svg>
<span style={{"position": "absolute", "top": "9px", "right": "10px", "width": "9px", "height": "9px", "borderRadius": "50%", "background": "#D92D20"}}></span>
</button>
{Boolean(v.showNotif) && <>
<div className="popmenu">
<Link className="rowlink" to="/orders">Payment received from Tolu Adeyemi</Link>
<Link className="rowlink" to="/inbox">Chidi Eze replied on WhatsApp</Link>
<Link className="rowlink" to="/follow-ups">3 follow-ups are ready to review</Link>
</div>
</>}
</div>
<div className="pop">
<button type="button" className="btn btn-primary btn-sm" onClick={v.openNew}>+ New</button>
{Boolean(v.showNew) && <>
<div className="popmenu" style={{"width": "220px"}}>
<Link className="rowlink" to="/orders">New order</Link>
<Link className="rowlink" to="/customers">Add customer</Link>
<Link className="rowlink" to="/website">Add product</Link>
<Link className="rowlink" to="/follow-ups">Write a message</Link>
</div>
</>}
</div>
<div aria-hidden="true" style={{"width": "44px", "height": "44px", "borderRadius": "50%", "background": "#0B7A5A", "color": "#fff", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontWeight": "600", "fontSize": "15px"}}>NO</div>
</div>
</header>

{Boolean(v.toast) && <>
<p role="status" style={{"marginBottom": "20px", "background": "#0E1B16", "color": "#fff", "borderRadius": "10px", "padding": "12px 16px", "fontSize": "15px"}}>{v.toast}</p>
</>}

<section aria-label="Key numbers" style={{"display": "flex", "flexWrap": "wrap", "gap": "20px"}}>
<div className="card" style={{"flex": "1 1 240px", "minWidth": "0", "padding": "22px", "display": "flex", "flexDirection": "column", "gap": "6px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#4B5B54"}}>Sales this week</p>
<p style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontSize": "34px", "fontWeight": "700", "letterSpacing": "-0.02em"}}>₦212,000</p>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048"}}>Up 24% from last week</p>
<p style={{"marginTop": "6px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: see what you have earned from paid orders.</p>
<Link className="btn btn-ghost btn-sm" to="/insights" style={{"marginTop": "10px", "alignSelf": "flex-start"}}>Open insights</Link>
</div>
<div className="card" style={{"flex": "1 1 240px", "minWidth": "0", "padding": "22px", "display": "flex", "flexDirection": "column", "gap": "6px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#4B5B54"}}>Awaiting payment</p>
<p style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontSize": "34px", "fontWeight": "700", "letterSpacing": "-0.02em"}}>₦96,500</p>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#9A5B00"}}>4 orders still unpaid</p>
<p style={{"marginTop": "6px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: find who still owes you, then send a reminder.</p>
<Link className="btn btn-ghost btn-sm" to="/orders" style={{"marginTop": "10px", "alignSelf": "flex-start"}}>Review orders</Link>
</div>
<div className="card" style={{"flex": "1 1 240px", "minWidth": "0", "padding": "22px", "display": "flex", "flexDirection": "column", "gap": "6px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#4B5B54"}}>New customers</p>
<p style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontSize": "34px", "fontWeight": "700", "letterSpacing": "-0.02em"}}>6</p>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048"}}>2 more than last week</p>
<p style={{"marginTop": "6px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: see who is buying from you for the first time.</p>
<Link className="btn btn-ghost btn-sm" to="/customers" style={{"marginTop": "10px", "alignSelf": "flex-start"}}>Open customers</Link>
</div>
<div className="card" style={{"flex": "1 1 240px", "minWidth": "0", "padding": "22px", "display": "flex", "flexDirection": "column", "gap": "6px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#4B5B54"}}>Messages waiting</p>
<p style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontSize": "34px", "fontWeight": "700", "letterSpacing": "-0.02em"}}>3</p>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048"}}>Oja replied to 11 others</p>
<p style={{"marginTop": "6px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: catch customers who need a reply from you.</p>
<Link className="btn btn-ghost btn-sm" to="/inbox" style={{"marginTop": "10px", "alignSelf": "flex-start"}}>Open inbox</Link>
</div>
</section>

<section style={{"marginTop": "24px", "display": "flex", "flexWrap": "wrap", "gap": "20px", "alignItems": "flex-start"}}>

<div className="card" style={{"flex": "2 1 520px", "minWidth": "0", "padding": "26px"}}>
<div style={{"display": "flex", "flexWrap": "wrap", "alignItems": "flex-start", "justifyContent": "space-between", "gap": "12px"}}>
<div>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Needs your approval</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: Oja prepared these. Approve each with one tap.</p>
</div>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.approveAll}>Approve all</button>
</div>
<div style={{"marginTop": "18px", "display": "flex", "flexDirection": "column"}}>
{v.approvals.map((a, index) => <Fragment key={index}>
<div style={{"display": "flex", "flexWrap": "wrap", "alignItems": "center", "gap": "12px 16px", "padding": "16px 0", "borderTop": "1px solid #E5ECE8"}}>
<span className="tag">{a.tag}</span>
<p style={{"flex": "1 1 260px", "minWidth": "0", "fontSize": "15px", "lineHeight": "1.45"}}>{a.title}</p>
<button type="button" className="btn btn-ghost btn-sm" onClick={a.review}>Review</button>
</div>
</Fragment>)}
{Boolean(v.noApprovals) && <>
<p style={{"padding": "24px 0 8px", "borderTop": "1px solid #E5ECE8", "fontSize": "15px", "color": "#4B5B54"}}>You are all caught up. Nothing needs approval right now.</p>
</>}
</div>
</div>

<div className="card" style={{"flex": "1 1 320px", "minWidth": "0", "padding": "26px"}}>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Get set up</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: finish these steps so Oja can run more for you.</p>
<p style={{"marginTop": "16px", "fontSize": "14px", "fontWeight": "600", "color": "#0B6048"}}>{v.doneCount} of 6 done</p>
<svg width="100%" height="10" aria-hidden="true" style={{"marginTop": "8px"}}><rect width="100%" height="10" rx="5" fill="#E5F2EC"></rect><rect width={v.pct + "%"} height="10" rx="5" fill="#0B7A5A"></rect></svg>
<div style={{"marginTop": "14px", "display": "flex", "flexDirection": "column"}}>
{v.steps.map((c, index) => <Fragment key={index}>
<div style={{"display": "flex", "flexWrap": "wrap", "alignItems": "center", "gap": "8px 12px", "padding": "12px 0", "borderTop": "1px solid #E5ECE8"}}>
{Boolean(c.done) && <><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-label="Done" role="img"><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg></>}
{Boolean(c.todo) && <><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#7C8F86" strokeWidth="2" aria-label="Not done" role="img"><circle cx="12" cy="12" r="9"></circle></svg></>}
<p style={{"flex": "1 1 120px", "minWidth": "0", "fontSize": "15px", "lineHeight": "1.4"}}>{c.label}</p>
{Boolean(c.hasLink) && <><Link className="btn btn-ghost btn-sm" to={c.href}>{c.btn}</Link></>}
{Boolean(c.hasModal) && <><button type="button" className="btn btn-ghost btn-sm" onClick={c.open}>{c.btn}</button></>}
</div>
</Fragment>)}
</div>
</div>
</section>

<section style={{"marginTop": "24px", "display": "flex", "flexWrap": "wrap", "gap": "20px", "alignItems": "flex-start"}}>

<div className="card" style={{"flex": "2 1 520px", "minWidth": "0", "padding": "26px"}}>
<div style={{"display": "flex", "flexWrap": "wrap", "alignItems": "flex-start", "justifyContent": "space-between", "gap": "12px"}}>
<div>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Sales, last 7 days</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: spot your best days at a glance.</p>
</div>
<Link className="btn btn-ghost btn-sm" to="/insights">Open insights</Link>
</div>
<svg width="100%" viewBox="0 0 560 230" role="img" aria-label="Bar chart of sales by day. Saturday was highest at 52,500 naira." style={{"marginTop": "18px"}}>
{v.bars.map((b, index) => <Fragment key={index}>
<g>
<rect x={b.x} y={b.y} width="44" height={b.h} rx="6" fill={b.fill}></rect>
<text x={b.tx} y={b.vy} textAnchor="middle" fontSize="12" fill="#33423B" fontFamily="Inter, system-ui, sans-serif">{b.val}</text>
<text x={b.tx} y="222" textAnchor="middle" fontSize="13" fill="#4B5B54" fontFamily="Inter, system-ui, sans-serif">{b.day}</text>
</g>
</Fragment>)}
</svg>
</div>

<div className="card" style={{"flex": "1 1 320px", "minWidth": "0", "padding": "26px"}}>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Quick actions</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: jump straight to the jobs you do most.</p>
<div style={{"marginTop": "18px", "display": "flex", "flexDirection": "column", "gap": "10px"}}>
<button type="button" className="btn btn-primary" onClick={v.openProduct}>Add a product</button>
<Link className="btn btn-ghost" to="/orders">Create an order</Link>
<Link className="btn btn-ghost" to="/follow-ups">Write a follow-up</Link>
<Link className="btn btn-ghost" to="/website">Edit website with Oja</Link>
</div>
</div>
</section>

<section style={{"marginTop": "24px", "display": "flex", "flexWrap": "wrap", "gap": "20px", "alignItems": "flex-start"}}>

<div className="card" style={{"flex": "1 1 360px", "minWidth": "0", "padding": "26px"}}>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Top products this month</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: know what to restock and promote.</p>
<div style={{"marginTop": "18px", "display": "flex", "flexDirection": "column", "gap": "18px"}}>
{v.products.map((p, index) => <Fragment key={index}>
<div>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "12px", "fontSize": "15px"}}><span style={{"fontWeight": "600"}}>{p.name}</span><span style={{"color": "#4B5B54"}}>{p.sold} sold</span></div>
<svg width="100%" height="10" aria-hidden="true" style={{"marginTop": "8px"}}><rect width="100%" height="10" rx="5" fill="#E5F2EC"></rect><rect width={p.pct + "%"} height="10" rx="5" fill="#0B7A5A"></rect></svg>
</div>
</Fragment>)}
</div>
</div>

<div className="card" style={{"flex": "1 1 360px", "minWidth": "0", "padding": "26px"}}>
<h2 style={{"fontSize": "21px", "fontWeight": "700"}}>Recent activity</h2>
<p style={{"marginTop": "4px", "fontSize": "14px", "lineHeight": "1.5", "color": "#4B5B54"}}>What it is for: see what Oja and your customers did today.</p>
<div style={{"marginTop": "14px", "display": "flex", "flexDirection": "column"}}>
{v.activity.map((x, index) => <Fragment key={index}>
<div style={{"display": "flex", "justifyContent": "space-between", "gap": "16px", "padding": "12px 0", "borderTop": "1px solid #E5ECE8", "fontSize": "15px", "lineHeight": "1.4"}}><span>{x.text}</span><span style={{"flex": "0 0 auto", "color": "#4B5B54", "fontSize": "13px"}}>{x.when}</span></div>
</Fragment>)}
</div>
</div>
</section>

</main>

{Boolean(v.showAsk) && <>
<div style={{"position": "absolute", "left": "0", "top": "0", "right": "0", "bottom": "0", "zIndex": "50", "background": "rgba(14,27,22,0.45)", "display": "flex", "justifyContent": "flex-end"}} onClick={v.closePanel}>
<div role="dialog" aria-modal="true" aria-label="Ask Oja" onClick={v.stop} style={{"position": "sticky", "top": "0", "alignSelf": "flex-start", "width": "460px", "maxWidth": "100%", "minHeight": "760px", "boxSizing": "border-box", "background": "#fff", "padding": "26px", "display": "flex", "flexDirection": "column", "gap": "16px"}}>
<div style={{"display": "flex", "alignItems": "center", "justifyContent": "space-between", "gap": "12px"}}>
<h2 style={{"fontSize": "22px", "fontWeight": "700"}}>Ask Oja</h2>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.closePanel}>Close</button>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "10px", "minHeight": "300px"}}>
{v.askMsgs.map((m, index) => <Fragment key={index}>
<div style={{"maxWidth": "88%", "borderRadius": "14px", "padding": "10px 14px", "fontSize": "15px", "lineHeight": "1.5", "background": m.bg, "color": m.fg, "alignSelf": m.align}}>{m.text}</div>
</Fragment>)}
</div>
<div style={{"display": "flex", "flexWrap": "wrap", "gap": "8px"}}>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.chipPaid}>Who hasn't paid?</button>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.chipSales}>This week's sales</button>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.chipDraft}>Draft a sale message</button>
</div>
<form onSubmit={v.sendAsk} style={{"display": "flex", "gap": "10px"}}>
<label htmlFor="ask-in" style={{"position": "absolute", "left": "-9999px"}}>Message to Oja</label>
<input id="ask-in" className="field" type="text" placeholder="Ask or tell Oja what to do" value={v.askDraft} onChange={v.onAskDraft} />
<button type="submit" className="btn btn-primary btn-sm" style={{"minHeight": "46px"}}>Send</button>
</form>
</div>
</div>
</>}

{Boolean(v.drawerOpen) && <>
<div style={{"position": "absolute", "left": "0", "top": "0", "right": "0", "bottom": "0", "zIndex": "50", "background": "rgba(14,27,22,0.45)", "display": "flex", "justifyContent": "flex-end"}} onClick={v.closeDrawer}>
<div role="dialog" aria-modal="true" aria-label="Review approval" onClick={v.stop} style={{"position": "sticky", "top": "0", "alignSelf": "flex-start", "width": "480px", "maxWidth": "100%", "minHeight": "760px", "boxSizing": "border-box", "background": "#fff", "padding": "28px", "display": "flex", "flexDirection": "column", "gap": "18px"}}>
<div style={{"display": "flex", "alignItems": "center", "justifyContent": "space-between", "gap": "12px"}}>
<span className="tag">{v.selTag}</span>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.closeDrawer}>Close</button>
</div>
<h2 style={{"fontSize": "24px", "lineHeight": "1.25", "fontWeight": "700"}}>{v.selTitle}</h2>
<p style={{"fontSize": "16px", "lineHeight": "1.6", "color": "#33423B"}}>{v.selDetail}</p>
{Boolean(v.hasMsg) && <>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="ap-msg" style={{"fontWeight": "600", "fontSize": "15px"}}>Message Oja will send (you can edit it)</label>
<textarea id="ap-msg" className="field" value={v.draft} onChange={v.onDraft}></textarea>
</div>
</>}
<div style={{"display": "flex", "flexWrap": "wrap", "gap": "12px", "marginTop": "8px"}}>
<button type="button" className="btn btn-primary" onClick={v.approve}>{v.selAction}</button>
<button type="button" className="btn btn-ghost" onClick={v.skip}>Skip</button>
</div>
</div>
</div>
</>}

{Boolean(v.productOpen) && <>
<div style={{"position": "absolute", "left": "0", "top": "0", "right": "0", "bottom": "0", "zIndex": "50", "background": "rgba(14,27,22,0.45)", "display": "flex", "justifyContent": "center", "alignItems": "flex-start", "padding": "0 16px", "boxSizing": "border-box"}} onClick={v.closeProduct}>
<div role="dialog" aria-modal="true" aria-label="Add a product" onClick={v.stop} style={{"position": "sticky", "top": "60px", "marginTop": "60px", "width": "520px", "maxWidth": "100%", "boxSizing": "border-box", "background": "#fff", "borderRadius": "16px", "padding": "28px", "display": "flex", "flexDirection": "column", "gap": "18px"}}>
<div style={{"display": "flex", "alignItems": "center", "justifyContent": "space-between", "gap": "12px"}}>
<h2 style={{"fontSize": "24px", "fontWeight": "700"}}>Add a product</h2>
<button type="button" className="btn btn-ghost btn-sm" onClick={v.closeProduct}>Close</button>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="pr-name" style={{"fontWeight": "600", "fontSize": "15px"}}>Product name</label>
<input id="pr-name" className={v.pNameCls} type="text" placeholder="e.g. Ankara weekender bag" value={v.pName} onChange={v.onPName} />
{Boolean(v.pNameErr) && <><p role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>Enter a product name.</p></>}
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="pr-price" style={{"fontWeight": "600", "fontSize": "15px"}}>Price (₦)</label>
<input id="pr-price" className="field" type="text" inputMode="numeric" placeholder="18500" value={v.pPrice} onChange={v.onPPrice} />
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="pr-desc" style={{"fontWeight": "600", "fontSize": "15px"}}>Describe it and Oja writes the listing</label>
<textarea id="pr-desc" className="field" placeholder="Handmade ankara tote, fits a laptop, comes in green and blue" value={v.pDesc} onChange={v.onPDesc}></textarea>
</div>
<button type="button" className="btn btn-primary" onClick={v.saveProduct}>Add product</button>
</div>
</div>
</>}

</div>
</>
}
