import { createFileRoute, Link } from '@tanstack/react-router';
import { Fragment, useState } from 'react';
import type { ChangeEvent, MouseEvent } from 'react';

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{min-height:44px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 12px;font-size:15px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

type PageState = { toast: string; range: string; briefOpen: boolean };
const initialState: PageState = { toast: "", range: "7", briefOpen: false };

export const Route = createFileRoute('/_authenticated/insights')({
  head: () => ({ meta: [
    { title: 'Oja insights' },
    { name: 'description', content: "Understand sales, best sellers, and the next steps for your business." },
    { property: 'og:title', content: 'Oja insights' },
    { property: 'og:description', content: "Understand sales, best sellers, and the next steps for your business." },
  ] }),
  component: InsightsPage,
});

function usePageValues() {
  const [state, updateState] = useState<PageState>(initialState);
  const setState = (patch: Partial<PageState>) => updateState(previous => ({ ...previous, ...patch }));
  const say = (msg: string) => {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: '' }), 2600);
  };
  const s = state;
    const range = s.range || '7';
    const week = range === '7';
    const vals = week ? [24000, 31000, 18500, 42000, 29000, 52500, 15000] : [148000, 171000, 189000, 212000];
    const names = week ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Week 1', 'Week 2', 'Week 3', 'Week 4'];
    const max = Math.max.apply(null, vals);
    const n = vals.length;
    const slot = 560 / n;
    const bw = week ? 44 : 90;
    const bars = vals.map((v, i) => {
      const h = Math.round((v / max) * 150);
      const cx = slot * i + slot / 2;
      return { x: Math.round(cx - bw / 2), tx: Math.round(cx), w: bw, y: 190 - h, h, vy: 184 - h, val: '₦' + Math.round(v / 1000) + 'k', day: names[i], fill: v === max ? '#0B7A5A' : '#9FD0BD' };
    });
    const best = names[vals.indexOf(max)];
    const stats = week
      ? [{ label: 'Sales', value: '₦212,000', hint: 'Up 24% from the week before' }, { label: 'Orders', value: '12', hint: '3 more than the week before' }, { label: 'Average order', value: '₦17,667', hint: 'What a typical customer spends' }, { label: 'Repeat customers', value: '42%', hint: 'Customers who bought before' }]
      : [{ label: 'Sales', value: '₦720,000', hint: 'Over the last 30 days' }, { label: 'Orders', value: '41', hint: 'About 10 a week' }, { label: 'Average order', value: '₦17,561', hint: 'What a typical customer spends' }, { label: 'Repeat customers', value: '38%', hint: 'Customers who bought before' }];
    const products = week
      ? [{ name: 'Green tote', sold: 18, pct: 100 }, { name: 'Ankara clutch', sold: 11, pct: 61 }, { name: 'Mini tote', sold: 9, pct: 50 }]
      : [{ name: 'Green tote', sold: 52, pct: 100 }, { name: 'Ankara clutch', sold: 38, pct: 73 }, { name: 'Mini tote', sold: 27, pct: 52 }];
    return {
      toast: s.toast || '',
      range,
      onRange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setState({ range: e.target.value }),
      doExport: () => say('Report prepared (preview only, nothing was downloaded)'),
      stats, bars, products,
      chartTitle: week ? 'Sales, last 7 days' : 'Sales, last 30 days',
      chartUnit: week ? 'days' : 'weeks',
      chartLabel: 'Bar chart of sales. ' + best + ' was highest at ' + max.toLocaleString('en-US') + ' naira.',
      briefOpen: !!s.briefOpen,
      openBrief: () => setState({ briefOpen: true }),
      closeBrief: () => setState({ briefOpen: false }),
      stop: (e: MouseEvent) => e.stopPropagation()
    };
}

function InsightsPage() {
  const { bars, briefOpen, chartLabel, chartTitle, chartUnit, closeBrief, doExport, onRange, openBrief, products, range, stats, stop, toast } = usePageValues();
  return <><style>{css}</style>
<div style={{position: "relative", display: "flex", flexWrap: "wrap", minHeight: "1400px", background: "#F4F7F5"}}>

<aside className="side dark">
<Link to="/" aria-label="Oja home" style={{display: "flex", alignItems: "center", gap: "10px", color: "#fff", padding: "4px 14px 18px"}}>
<svg width="32" height="32" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{fontFamily: "'Space Grotesk',system-ui,sans-serif", fontWeight: "700", fontSize: "22px"}}>Oja</span>
</Link>
<nav aria-label="App" style={{display: "flex", flexDirection: "column", gap: "4px"}}>
<Link className="nav" to="/dashboard"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="8" rx="1.5"></rect><rect x="13.5" y="3.5" width="7" height="5" rx="1.5"></rect><rect x="13.5" y="11.5" width="7" height="9" rx="1.5"></rect><rect x="3.5" y="14.5" width="7" height="6" rx="1.5"></rect></svg><span>Dashboard</span></Link>
<Link className="nav" to="/inbox"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"></path></svg><span style={{flex: "1"}}>Inbox</span><span style={{background: "#F4B63F", color: "#412402", borderRadius: "999px", fontSize: "12px", fontWeight: "700", padding: "2px 8px"}}>3</span></Link>
<Link className="nav" to="/orders"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4z"></path><path d="M4 8l8 4 8-4M12 12v8"></path></svg><span>Orders</span></Link>
<Link className="nav" to="/customers"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"></circle><path d="M3.5 19c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5"></path><circle cx="17" cy="9.5" r="2.5"></circle><path d="M16.5 14.2c2.4.1 3.8 1.6 4.3 4.3"></path></svg><span>Customers</span></Link>
<Link className="nav" to="/website"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"></path></svg><span>Website</span></Link>
<Link className="nav" to="/follow-ups"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 3L10 14"></path><path d="M21 3l-7 18-4-7-7-4z"></path></svg><span>Follow-ups</span></Link>
<Link className="nav nav-on" aria-current="page" to="/insights"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 20V11M12 20V5M19 20v-7"></path></svg><span>Insights</span></Link>
<Link className="nav" to="/settings"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"></path></svg><span>Settings</span></Link>
</nav>
<div style={{marginTop: "28px", borderTop: "1px solid rgba(255,255,255,0.16)", padding: "18px 14px 0"}}>
<p style={{color: "#fff", fontWeight: "600", fontSize: "15px"}}>Ngozi Bags</p>
<p style={{marginTop: "2px", color: "#B4C8BF", fontSize: "13px"}}>Early access · sample data</p>
<Link to="/signin" style={{display: "inline-block", marginTop: "14px", color: "#F4B63F", fontWeight: "600", fontSize: "14px", textDecoration: "underline"}}>Sign out</Link>
</div>
</aside>

<main style={{flex: "999 1 560px", minWidth: "0", boxSizing: "border-box", padding: "32px 36px 64px"}}>
<header style={{display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "16px", marginBottom: "22px"}}>
<div>
<h1 style={{fontSize: "32px", lineHeight: "1.15", fontWeight: "700"}}>Insights</h1>
<p style={{marginTop: "6px", fontSize: "16px", color: "#4B5B54"}}>What it is for: understand your business and know what to do next.</p>
</div>
<div style={{display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px"}}>
<label htmlFor="in-range" style={{position: "absolute", left: "-9999px"}}>Date range</label>
<select id="in-range" className="field" value={range} onChange={onRange}>
<option value="7">Last 7 days</option>
<option value="30">Last 30 days</option>
</select>
<button type="button" className="btn btn-ghost btn-sm" onClick={doExport}>Export</button>
</div>
</header>

{toast && <>
<p role="status" style={{marginBottom: "18px", background: "#0E1B16", color: "#fff", borderRadius: "10px", padding: "12px 16px", fontSize: "15px"}}>{toast}</p>
</>}

<section className="card" style={{padding: "26px", background: "#0B7A5A", borderColor: "#0B7A5A", color: "#fff"}}>
<p style={{fontSize: "14px", fontWeight: "600", color: "#DDF0E8", letterSpacing: "0.04em", textTransform: "uppercase"}}>Your weekly brief</p>
<p style={{marginTop: "10px", fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: "26px", lineHeight: "1.3", fontWeight: "700", maxWidth: "760px"}}>You made ₦212,000 this week, up 24% from last week. The green tote sold most.</p>
<p style={{marginTop: "12px", fontSize: "16px", lineHeight: "1.6", color: "#E3F3EC", maxWidth: "760px"}}>Four customers have not paid yet (₦96,500). One customer has not ordered in over 60 days. What it is for: a short summary with the next step already suggested.</p>
<div style={{marginTop: "18px", display: "flex", flexWrap: "wrap", gap: "12px"}}>
<button type="button" className="btn" style={{background: "#fff", color: "#08392C"}} onClick={openBrief}>See the details</button>
<Link className="btn" to="/follow-ups" style={{background: "transparent", color: "#fff", border: "1.5px solid #fff"}}>Follow up now</Link>
</div>
</section>

<section aria-label="Key numbers" style={{marginTop: "20px", display: "flex", flexWrap: "wrap", gap: "20px"}}>
{stats.map((t, index) => <Fragment key={index}>
<div className="card" style={{flex: "1 1 220px", minWidth: "0", padding: "22px"}}>
<p style={{fontSize: "14px", fontWeight: "600", color: "#4B5B54"}}>{t.label}</p>
<p style={{marginTop: "6px", fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: "30px", fontWeight: "700", letterSpacing: "-0.02em"}}>{t.value}</p>
<p style={{marginTop: "6px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>{t.hint}</p>
</div>
</Fragment>)}
</section>

<section style={{marginTop: "20px", display: "flex", flexWrap: "wrap", gap: "20px", alignItems: "flex-start"}}>
<div className="card" style={{flex: "2 1 520px", minWidth: "0", padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>{chartTitle}</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: spot your best {chartUnit} at a glance.</p>
<svg width="100%" viewBox="0 0 560 230" role="img" aria-label={chartLabel} style={{marginTop: "18px"}}>
{bars.map((b, index) => <Fragment key={index}>
<g>
<rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" fill={b.fill}></rect>
<text x={b.tx} y={b.vy} textAnchor="middle" fontSize="12" fill="#33423B" fontFamily="Inter, system-ui, sans-serif">{b.val}</text>
<text x={b.tx} y="222" textAnchor="middle" fontSize="13" fill="#4B5B54" fontFamily="Inter, system-ui, sans-serif">{b.day}</text>
</g>
</Fragment>)}
</svg>
</div>
<div className="card" style={{flex: "1 1 320px", minWidth: "0", padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Best sellers</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: know what to restock and promote.</p>
<div style={{marginTop: "18px", display: "flex", flexDirection: "column", gap: "18px"}}>
{products.map((p, index) => <Fragment key={index}>
<div>
<div style={{display: "flex", justifyContent: "space-between", gap: "12px", fontSize: "15px"}}><span style={{fontWeight: "600"}}>{p.name}</span><span style={{color: "#4B5B54"}}>{p.sold} sold</span></div>
<svg width="100%" height="10" aria-hidden="true" style={{marginTop: "8px"}}><rect width="100%" height="10" rx="5" fill="#E5F2EC"></rect><rect width="{{ p.pct }}%" height="10" rx="5" fill="#0B7A5A"></rect></svg>
</div>
</Fragment>)}
</div>
</div>
</section>

<section style={{marginTop: "20px", display: "flex", flexWrap: "wrap", gap: "20px", alignItems: "flex-start"}}>
<div className="card" style={{flex: "1 1 340px", minWidth: "0", padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Unpaid orders</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: money you are owed.</p>
<p style={{marginTop: "14px", fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: "28px", fontWeight: "700"}}>₦96,500</p>
<p style={{marginTop: "4px", fontSize: "15px", color: "#33423B"}}>4 orders, oldest is 2 days</p>
<div style={{marginTop: "16px", display: "flex", flexWrap: "wrap", gap: "10px"}}><Link className="btn btn-primary btn-sm" to="/follow-ups">Send reminders</Link><Link className="btn btn-ghost btn-sm" to="/orders">View orders</Link></div>
</div>
<div className="card" style={{flex: "1 1 340px", minWidth: "0", padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Customers to win back</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: people who have gone quiet.</p>
<p style={{marginTop: "14px", fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: "28px", fontWeight: "700"}}>1</p>
<p style={{marginTop: "4px", fontSize: "15px", color: "#33423B"}}>Sade Johnson, last order 74 days ago</p>
<div style={{marginTop: "16px", display: "flex", flexWrap: "wrap", gap: "10px"}}><Link className="btn btn-primary btn-sm" to="/follow-ups">Message Sade</Link><Link className="btn btn-ghost btn-sm" to="/customers">View customers</Link></div>
</div>
</section>

{briefOpen && <>
<div style={{position: "absolute", left: "0", top: "0", right: "0", bottom: "0", zIndex: "50", background: "rgba(14,27,22,0.45)", display: "flex", justifyContent: "flex-end"}} onClick={closeBrief}>
<div role="dialog" aria-modal="true" aria-label="Brief details" onClick={stop} style={{position: "sticky", top: "0", alignSelf: "flex-start", width: "480px", maxWidth: "100%", minHeight: "900px", boxSizing: "border-box", background: "#fff", padding: "28px", display: "flex", flexDirection: "column", gap: "18px"}}>
<div style={{display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px"}}>
<h2 style={{fontSize: "24px", fontWeight: "700"}}>Brief details</h2>
<button type="button" className="btn btn-ghost btn-sm" onClick={closeBrief}>Close</button>
</div>
<div style={{border: "1px solid #E5ECE8", borderRadius: "12px", padding: "16px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "15px"}}>
<div style={{display: "flex", justifyContent: "space-between", gap: "10px"}}><span style={{color: "#4B5B54"}}>Sales this week</span><span style={{fontWeight: "600"}}>₦212,000</span></div>
<div style={{display: "flex", justifyContent: "space-between", gap: "10px"}}><span style={{color: "#4B5B54"}}>Sales last week</span><span style={{fontWeight: "600"}}>₦171,000</span></div>
<div style={{display: "flex", justifyContent: "space-between", gap: "10px"}}><span style={{color: "#4B5B54"}}>Best day</span><span style={{fontWeight: "600"}}>Saturday, ₦52,500</span></div>
<div style={{display: "flex", justifyContent: "space-between", gap: "10px"}}><span style={{color: "#4B5B54"}}>Best seller</span><span style={{fontWeight: "600"}}>Green tote, 18 sold</span></div>
<div style={{display: "flex", justifyContent: "space-between", gap: "10px"}}><span style={{color: "#4B5B54"}}>Unpaid</span><span style={{fontWeight: "600"}}>₦96,500 across 4 orders</span></div>
</div>
<h3 style={{fontSize: "17px", fontWeight: "700"}}>What Oja suggests</h3>
<ol style={{margin: "0", paddingLeft: "22px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "15px", lineHeight: "1.5", color: "#33423B"}}>
<li>Send reminders to the four customers who have not paid.</li>
<li>Restock the green tote, which sold fastest.</li>
<li>Message Sade about the new green clutch.</li>
</ol>
<Link className="btn btn-primary" to="/follow-ups">Act on these in Follow-ups</Link>
</div>
</div>
</>}
</main>
</div>
</>;
}
