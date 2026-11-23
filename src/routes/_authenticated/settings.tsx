import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { ChangeEvent, MouseEvent } from 'react';

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#F4F7F5}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.01em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\nbutton,input,select,textarea{font-family:inherit}\n.side{flex:0 0 248px;box-sizing:border-box;background:#08392C;padding:22px 16px;display:flex;flex-direction:column;gap:6px}\n@media (max-width:860px){.side{flex:1 1 100%}}\n.nav{display:flex;align-items:center;gap:12px;padding:0 14px;min-height:44px;border-radius:10px;color:#D3E4DC;font-weight:500;font-size:15px}\n.nav:hover{background:rgba(255,255,255,0.09);color:#fff}\n.nav-on{background:rgba(255,255,255,0.16);color:#fff}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:48px;padding:0 22px;border-radius:10px;font-weight:600;font-size:15px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-danger{background:#B42318;color:#fff}\n.btn-danger:hover{background:#912018;color:#fff}\n.btn-sm{min-height:40px;padding:0 16px;font-size:14px;border-radius:9px}\n.card{background:#fff;border:1px solid #DCE6E0;border-radius:14px}\n.field{width:100%;box-sizing:border-box;min-height:46px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.tag{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;white-space:nowrap}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

type PageState = { toast: string; biz: string; phone: string; city: string; chs: Record<string, boolean>; ap: Record<string, string>; ch: string; modal: string; step: number; pTried: boolean };
const initialState: PageState = { toast: '', biz: 'Ngozi Bags', phone: '0803 000 0000', city: 'Lagos', chs: { whatsapp: false, instagram: false, facebook: false, chat: true }, ap: { receipts: 'auto', reminders: 'ask', replies: 'auto', discounts: 'ask', broadcasts: 'ask' }, ch: '', modal: '', step: 1, pTried: false };

export const Route = createFileRoute('/_authenticated/settings')({
  head: () => ({ meta: [
    { title: 'Oja settings' },
    { name: 'description', content: "Manage your business profile, connected channels, approvals, and account." },
    { property: 'og:title', content: 'Oja settings' },
    { property: 'og:description', content: "Manage your business profile, connected channels, approvals, and account." },
  ] }),
  component: SettingsPage,
});

function usePageValues() {
  const [state, updateState] = useState<PageState>(initialState);
  const setState = (patch: Partial<PageState>) => updateState(previous => ({ ...previous, ...patch }));
  const say = (msg: string) => {
    setState({ toast: msg });
    setTimeout(() => setState({ toast: '' }), 2600);
  };
  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) return;
      supabase.from('profiles').select('business_name, phone').eq('id', data.user.id).maybeSingle().then(({ data: p }) => {
        if (p) setState({ biz: p.business_name, phone: p.phone });
      });
    });
  }, []);
  const s = state;
    const biz = s.biz === undefined ? 'Ngozi Bags' : s.biz;
    const chs = s.chs || { whatsapp: false, instagram: false, facebook: false, chat: true };
    const defs = [
      { k: 'whatsapp', name: 'WhatsApp Business', prov: 'WhatsApp', note: 'Orders and questions from customers' },
      { k: 'instagram', name: 'Instagram', prov: 'Instagram', note: 'Messages from your professional account' },
      { k: 'facebook', name: 'Facebook page', prov: 'Facebook', note: 'Messages sent to your page' },
      { k: 'chat', name: 'Website chat', prov: 'your website', note: 'The chat box on your Oja site' }
    ];
    const channels = defs.map((d) => {
      const on = chs[d.k];
      return {
        name: d.name, note: d.note,
        status: on ? 'Connected' : 'Not connected',
        bg: on ? '#E5F2EC' : '#EEF2F0', fg: on ? '#0B6048' : '#33423B',
        btn: on ? 'Disconnect' : 'Connect',
        act: () => on ? setState({ modal: 'disc', ch: d.k }) : setState({ modal: 'wiz', ch: d.k, step: 1 })
      };
    });
    const ap = s.ap || { receipts: 'auto', reminders: 'ask', replies: 'auto', discounts: 'ask', broadcasts: 'ask' };
    const apDefs: [string, string][] = [['receipts', 'Send receipts when a payment is matched'], ['replies', 'Answer common customer questions'], ['reminders', 'Remind customers about unpaid orders'], ['discounts', 'Offer discounts to customers'], ['broadcasts', 'Send messages to groups of customers']];
    const approvals = apDefs.map((d) => ({
      id: 'ap-' + d[0], label: d[1], value: ap[d[0]],
      on: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setState({ ap: { ...ap, [d[0]]: e.target.value } }); say('Approval setting saved'); }
    }));
    const chDef = defs.filter((d) => d.k === s.ch)[0];
    const modal = s.modal || '';
    const step = s.step || 1;
    const titles: Record<string, string> = { wiz: chDef ? 'Connect ' + chDef.name : '', disc: chDef ? 'Disconnect ' + chDef!.name + '?' : '', plan: 'Change plan', del: 'Delete your account?' };
    const bizBad = !!s.pTried && !biz.trim();
    return {
      toast: s.toast || '',
      biz, phone: s.phone === undefined ? '0803 000 0000' : s.phone, city: s.city === undefined ? 'Lagos' : s.city,
      bizErr: bizBad, bizCls: bizBad ? 'field field-bad' : 'field',
      onBiz: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setState({ biz: e.target.value }),
      onPhone: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setState({ phone: e.target.value }),
      onCity: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setState({ city: e.target.value }),
      saveProfile: () => { if (!biz.trim()) { setState({ pTried: true }); return; } setState({ pTried: false });
        supabase.auth.getUser().then(({ data }) => {
          if (!data.user) return;
          supabase.from('profiles').update({ business_name: biz.trim(), phone: (s.phone || '').trim() }).eq('id', data.user.id).then(({ error }) => say(error ? 'Could not save: ' + error.message : 'Profile saved'));
        }); },
      channels, approvals,
      openPlan: () => setState({ modal: 'plan' }),
      inviteSoon: () => say('Teammate accounts come after early access'),
      exportData: () => say('Export prepared (preview only, nothing was downloaded)'),
      openDelete: () => setState({ modal: 'del' }),
      modal: !!modal, modalTitle: titles[modal] || '',
      mWiz1: modal === 'wiz' && step === 1, mWiz2: modal === 'wiz' && step === 2, mWiz3: modal === 'wiz' && step === 3,
      mDisc: modal === 'disc', mPlan: modal === 'plan', mDel: modal === 'del',
      wizProvider: chDef ? chDef.prov : '', wizName: chDef ? chDef.name : '', discName: chDef ? chDef.name : '',
      wizNext: () => setState({ step: step + 1 }),
      wizDone: () => { setState({ chs: { ...chs, [s.ch]: true }, modal: '' }); say(chDef!.name + ' connected (preview)'); },
      confirmDisc: () => { setState({ chs: { ...chs, [s.ch]: false }, modal: '' }); say(chDef!.name + ' disconnected'); },
      confirmDelete: () => { setState({ modal: '' }); say('Preview only. Nothing was deleted.'); },
      closeModal: () => setState({ modal: '' }),
      stop: (e: MouseEvent) => e.stopPropagation()
    };
}

function SignOutButton() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return <button type="button" className="btn btn-ghost btn-sm" onClick={async () => {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    navigate({ to: '/signin', replace: true });
  }}>Sign out</button>;
}

function SettingsPage() {
  const { approvals, biz, bizCls, bizErr, channels, city, closeModal, confirmDelete, confirmDisc, discName, exportData, inviteSoon, mDel, mDisc, mPlan, mWiz1, mWiz2, mWiz3, modal, modalTitle, onBiz, onCity, onPhone, openDelete, openPlan, phone, saveProfile, stop, toast, wizDone, wizName, wizNext, wizProvider } = usePageValues();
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
<Link className="nav" to="/insights"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 20V11M12 20V5M19 20v-7"></path></svg><span>Insights</span></Link>
<Link className="nav nav-on" aria-current="page" to="/settings"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"></path></svg><span>Settings</span></Link>
</nav>
<div style={{marginTop: "28px", borderTop: "1px solid rgba(255,255,255,0.16)", padding: "18px 14px 0"}}>
<p style={{color: "#fff", fontWeight: "600", fontSize: "15px"}}>Ngozi Bags</p>
<p style={{marginTop: "2px", color: "#B4C8BF", fontSize: "13px"}}>Early access · sample data</p>
<Link to="/signin" style={{display: "inline-block", marginTop: "14px", color: "#F4B63F", fontWeight: "600", fontSize: "14px", textDecoration: "underline"}}>Sign out</Link>
</div>
</aside>

<main style={{flex: "999 1 560px", minWidth: "0", boxSizing: "border-box", padding: "32px 36px 64px"}}>
<header style={{marginBottom: "22px"}}>
<div style={{display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px"}}><h1 style={{fontSize: "32px", lineHeight: "1.15", fontWeight: "700"}}>Settings</h1><SignOutButton /></div>
<p style={{marginTop: "6px", fontSize: "16px", color: "#4B5B54"}}>What it is for: control how Oja works for your business.</p>
</header>

{toast && <>
<p role="status" style={{marginBottom: "18px", background: "#0E1B16", color: "#fff", borderRadius: "10px", padding: "12px 16px", fontSize: "15px"}}>{toast}</p>
</>}

<div style={{display: "flex", flexDirection: "column", gap: "20px", maxWidth: "900px"}}>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Business profile</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: Oja uses this on your website and in messages.</p>
<div style={{marginTop: "18px", display: "flex", flexWrap: "wrap", gap: "18px"}}>
<div style={{flex: "1 1 260px", display: "flex", flexDirection: "column", gap: "8px"}}><label htmlFor="s-biz" style={{fontWeight: "600", fontSize: "15px"}}>Business name</label><input id="s-biz" className={bizCls} type="text" value={biz} onChange={onBiz} />{bizErr && <><p role="alert" style={{fontSize: "14px", color: "#B42318"}}>Enter your business name.</p></>}</div>
<div style={{flex: "1 1 260px", display: "flex", flexDirection: "column", gap: "8px"}}><label htmlFor="s-phone" style={{fontWeight: "600", fontSize: "15px"}}>WhatsApp number</label><input id="s-phone" className="field" type="text" inputMode="tel" value={phone} onChange={onPhone} /></div>
<div style={{flex: "1 1 260px", display: "flex", flexDirection: "column", gap: "8px"}}><label htmlFor="s-city" style={{fontWeight: "600", fontSize: "15px"}}>City</label><input id="s-city" className="field" type="text" value={city} onChange={onCity} /></div>
</div>
<button type="button" className="btn btn-primary btn-sm" style={{marginTop: "18px"}} onClick={saveProfile}>Save profile</button>
</section>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Connected channels</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: where Oja reads and answers customer messages.</p>
<div style={{marginTop: "14px", display: "flex", flexDirection: "column"}}>
{channels.map((c, index) => <Fragment key={index}>
<div style={{display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 16px", padding: "16px 0", borderTop: "1px solid #E5ECE8"}}>
<div style={{flex: "1 1 220px", minWidth: "0"}}><p style={{fontWeight: "600", fontSize: "16px"}}>{c.name}</p><p style={{marginTop: "2px", fontSize: "14px", color: "#4B5B54"}}>{c.note}</p></div>
<span className="tag" style={{background: c.bg, color: c.fg}}>{c.status}</span>
<button type="button" className="btn btn-ghost btn-sm" onClick={c.act}>{c.btn}</button>
</div>
</Fragment>)}
</div>
</section>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Approvals</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: choose what Oja does alone and what waits for your tap. Start cautious and hand over more as you build trust.</p>
<div style={{marginTop: "14px", display: "flex", flexDirection: "column"}}>
{approvals.map((a, index) => <Fragment key={index}>
<div style={{display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 16px", padding: "14px 0", borderTop: "1px solid #E5ECE8"}}>
<div style={{flex: "1 1 240px", minWidth: "0"}}><label htmlFor={a.id} style={{fontWeight: "600", fontSize: "15px"}}>{a.label}</label></div>
<select id={a.id} className="field" style={{flex: "0 1 220px"}} value={a.value} onChange={a.on}>
<option value="ask">Ask me first</option>
<option value="auto">Do it automatically</option>
</select>
</div>
</Fragment>)}
</div>
</section>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Plan and billing</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: see your plan and change it.</p>
<div style={{marginTop: "16px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px"}}>
<div><p style={{fontWeight: "600", fontSize: "17px"}}>Early access</p><p style={{marginTop: "2px", fontSize: "14px", color: "#4B5B54"}}>Pricing for small businesses is not announced yet.</p></div>
<button type="button" className="btn btn-ghost btn-sm" onClick={openPlan}>Change plan</button>
</div>
</section>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Team</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: let someone help you run the business.</p>
<div style={{marginTop: "16px", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "12px"}}>
<p style={{fontSize: "15px", color: "#33423B"}}>You are the only person on this account.</p>
<button type="button" className="btn btn-ghost btn-sm" onClick={inviteSoon}>Invite a teammate</button>
</div>
</section>

<section className="card" style={{padding: "26px"}}>
<h2 style={{fontSize: "21px", fontWeight: "700"}}>Privacy and data</h2>
<p style={{marginTop: "4px", fontSize: "14px", lineHeight: "1.5", color: "#4B5B54"}}>What it is for: your data stays yours. Export it or delete it any time.</p>
<div style={{marginTop: "16px", display: "flex", flexWrap: "wrap", gap: "12px"}}>
<button type="button" className="btn btn-ghost btn-sm" onClick={exportData}>Export my data</button>
<button type="button" className="btn btn-ghost btn-sm" style={{color: "#B42318", borderColor: "#E0A29B"}} onClick={openDelete}>Delete my account and data</button>
</div>
</section>
</div>

{modal && <>
<div style={{position: "absolute", left: "0", top: "0", right: "0", bottom: "0", zIndex: "50", background: "rgba(14,27,22,0.45)", display: "flex", justifyContent: "center", alignItems: "flex-start", padding: "0 16px", boxSizing: "border-box"}} onClick={closeModal}>
<div role="dialog" aria-modal="true" aria-label={modalTitle} onClick={stop} style={{position: "sticky", top: "60px", marginTop: "60px", width: "520px", maxWidth: "100%", boxSizing: "border-box", background: "#fff", borderRadius: "16px", padding: "28px", display: "flex", flexDirection: "column", gap: "18px"}}>
<div style={{display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px"}}>
<h2 style={{fontSize: "24px", lineHeight: "1.2", fontWeight: "700"}}>{modalTitle}</h2>
<button type="button" className="btn btn-ghost btn-sm" onClick={closeModal}>Close</button>
</div>

{mWiz1 && <>
<p style={{fontSize: "16px", lineHeight: "1.6", color: "#33423B"}}>Step 1 of 3. Oja connects through {wizProvider}'s official business tools. It never asks for your password.</p>
<div style={{border: "1px solid #E5ECE8", borderRadius: "12px", padding: "16px", fontSize: "15px", lineHeight: "1.6", color: "#33423B"}}><p style={{fontWeight: "600", color: "#0E1B16"}}>Oja will be able to:</p><p>Read messages customers send to your business</p><p>Reply on your behalf, following your approval settings</p></div>
<button type="button" className="btn btn-primary" onClick={wizNext}>Continue</button>
</>}
{mWiz2 && <>
<p style={{fontSize: "16px", lineHeight: "1.6", color: "#33423B"}}>Step 2 of 3. You would now sign in to {wizProvider} and approve access. This preview skips that and does not contact any account.</p>
<button type="button" className="btn btn-primary" onClick={wizNext}>Approve access (preview)</button>
</>}
{mWiz3 && <>
<p style={{fontSize: "16px", lineHeight: "1.6", color: "#33423B"}}>Step 3 of 3. {wizName} is connected. New messages will appear in your Inbox.</p>
<button type="button" className="btn btn-primary" onClick={wizDone}>Done</button>
</>}

{mDisc && <>
<p style={{fontSize: "16px", lineHeight: "1.6", color: "#33423B"}}>Oja will stop reading and replying to messages on {discName}. Past conversations stay in your Inbox.</p>
<div style={{display: "flex", flexWrap: "wrap", gap: "12px"}}><button type="button" className="btn btn-danger" onClick={confirmDisc}>Disconnect</button><button type="button" className="btn btn-ghost" onClick={closeModal}>Cancel</button></div>
</>}

{mPlan && <>
<div style={{border: "1.5px solid #0B7A5A", borderRadius: "12px", padding: "16px"}}><p style={{fontWeight: "700", fontSize: "17px"}}>Early access</p><p style={{marginTop: "4px", fontSize: "15px", color: "#33423B"}}>Your current plan.</p></div>
<div style={{border: "1px solid #DCE6E0", borderRadius: "12px", padding: "16px"}}><p style={{fontWeight: "700", fontSize: "17px"}}>[PLAN NAME]</p><p style={{marginTop: "4px", fontSize: "15px", color: "#33423B"}}>[YOUR PRICE] per month. Plans are not available yet.</p></div>
<button type="button" className="btn btn-ghost" onClick={closeModal}>Close</button>
</>}

{mDel && <>
<p style={{fontSize: "16px", lineHeight: "1.6", color: "#33423B"}}>This would permanently delete your account, website, customers and orders. In this preview, nothing is deleted.</p>
<div style={{display: "flex", flexWrap: "wrap", gap: "12px"}}><button type="button" className="btn btn-danger" onClick={confirmDelete}>Delete everything (preview)</button><button type="button" className="btn btn-ghost" onClick={closeModal}>Keep my account</button></div>
</>}
</div>
</div>
</>}
</main>
</div>
</>;
}
