import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { PLANS, naira } from '@/lib/plans'

export const siteCss = `
.oja{--g:#0B7A5A;--gd:#08614A;--dk:#08392C;--gold:#F4B63F;--ink:#0E1B16;--mut:#4B5B54;--line:#DCE7E1;--soft:#F1F7F4;font-family:'Inter',system-ui,sans-serif;color:var(--ink);background:#fff}
.oja h1,.oja h2,.oja h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.02em}
.oja p{margin:0}
.oja a{color:var(--g);text-decoration:none}
.oja .wrap{max-width:1180px;margin:0 auto;padding:0 24px}
.oja .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:52px;padding:0 26px;border-radius:10px;font-weight:600;font-size:16px;cursor:pointer;border:0;font-family:inherit}
.oja .btn-primary{background:var(--g);color:#fff}.oja .btn-primary:hover{background:var(--gd)}
.oja .btn-ghost{background:#fff;color:var(--ink);border:1.5px solid #B7C6BE}.oja .btn-ghost:hover{background:var(--soft)}
.oja .btn-gold{background:var(--gold);color:var(--dk)}.oja .btn-gold:hover{filter:brightness(.95)}
.oja .eyebrow{display:inline-block;font-weight:600;font-size:14px;color:var(--g);background:#E5F2EC;border-radius:999px;padding:6px 12px}
.oja .dark .eyebrow{background:rgba(255,255,255,.1);color:var(--gold)}
.oja section{padding:88px 0}
.oja .h2{font-size:clamp(30px,3.6vw,44px);line-height:1.1;font-weight:700}
.oja .lead{font-size:18px;line-height:1.6;color:var(--mut)}
.oja .grid{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}
.oja .card{border:1.5px solid var(--line);border-radius:16px;padding:26px;background:#fff}
.oja .dark{background:var(--dk);color:#fff}.oja .dark .lead{color:#C9DDD4}
.oja .nav a{color:#33423B;font-weight:500;font-size:15px}.oja .nav a:hover,.oja .nav a.active{color:var(--g)}
.oja .field{width:100%;box-sizing:border-box;min-height:48px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-family:inherit;font-size:16px;color:var(--ink);background:#fff}
.oja .field:focus{border-color:var(--g);outline:3px solid rgba(11,122,90,.28)}
.oja .field-bad{border-color:#B42318}
.oja .err{font-size:14px;color:#B42318}
.oja label.lbl{font-weight:600;font-size:15px}
.oja :focus-visible{outline:3px solid var(--g);outline-offset:3px}
@media (max-width:860px){.oja .nav{display:none}.oja section{padding:64px 0}}
`

export function Logo({ light }: { light?: boolean }) {
  return <Link to="/" aria-label="Oja home" style={{ display: 'flex', alignItems: 'center', gap: 10, color: light ? '#fff' : '#0E1B16' }}>
    <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A" /><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" /><circle cx="25" cy="9" r="3" fill="#F4B63F" /></svg>
    <span style={{ fontFamily: "'Space Grotesk',system-ui,sans-serif", fontWeight: 700, fontSize: 24, letterSpacing: '-0.02em' }}>Oja</span>
  </Link>
}

export function PublicLayout({ children }: { children: ReactNode }) {
  return <div className="oja">
    <style>{siteCss}</style>
    <header style={{ position: 'sticky', top: 0, zIndex: 20, background: 'rgba(255,255,255,.94)', backdropFilter: 'blur(8px)', borderBottom: '1px solid #E6EEEA' }}>
      <div className="wrap" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', height: 72, gap: 16 }}>
        <Logo />
        <nav className="nav" style={{ display: 'flex', gap: 28 }}>
          <Link to="/features" activeProps={{ className: 'active' }}>Features</Link>
          <Link to="/how-it-works" activeProps={{ className: 'active' }}>How it works</Link>
          <Link to="/pricing" activeProps={{ className: 'active' }}>Pricing</Link>
        </nav>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <Link to="/signin" search={{}} style={{ fontWeight: 600, padding: '0 10px' }}>Sign in</Link>
          <Link to="/signup" className="btn btn-primary" style={{ minHeight: 44, padding: '0 18px', fontSize: 15 }}>Start free</Link>
        </div>
      </div>
    </header>
    <main>{children}</main>
    <footer className="dark" style={{ padding: '56px 0 32px' }}>
      <div className="wrap">
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 32 }}>
          <div style={{ maxWidth: 340 }}><Logo light /><p style={{ marginTop: 14, color: '#C4D2CB', lineHeight: 1.6 }}>Orders, payments, customers and follow-ups for Nigerian social sellers, all from the chats you already use.</p></div>
          <div style={{ display: 'flex', gap: 48, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><b>Product</b>
              <Link to="/features" style={{ color: '#C4D2CB' }}>Features</Link>
              <Link to="/how-it-works" style={{ color: '#C4D2CB' }}>How it works</Link>
              <Link to="/pricing" style={{ color: '#C4D2CB' }}>Pricing</Link></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><b>Account</b>
              <Link to="/signup" style={{ color: '#C4D2CB' }}>Create account</Link>
              <Link to="/signin" search={{}} style={{ color: '#C4D2CB' }}>Sign in</Link></div>
          </div>
        </div>
        <p style={{ marginTop: 40, paddingTop: 20, borderTop: '1px solid rgba(255,255,255,.12)', fontSize: 14, color: '#9FB6AC' }}>© {new Date().getFullYear()} Oja. Built for Nigerian small businesses.</p>
      </div>
    </footer>
  </div>
}

export function CtaBand() {
  return <section className="dark"><div className="wrap" style={{ textAlign: 'center' }}>
    <h2 className="h2" style={{ maxWidth: 720, margin: '0 auto' }}>Stop losing orders between apps.</h2>
    <p className="lead" style={{ marginTop: 16, maxWidth: 560, marginInline: 'auto' }}>Start free today. No card needed. Your customers keep chatting with you on the same number.</p>
    <div style={{ marginTop: 28, display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
      <Link to="/signup" className="btn btn-gold">Create my free account</Link>
      <Link to="/pricing" className="btn btn-ghost">See plans</Link>
    </div>
  </div></section>
}

export const Check = ({ color = '#0B7A5A' }: { color?: string }) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 2 }}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>


export function PlanCards() {
  return <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', alignItems: 'stretch' }}>
    {PLANS.map(p => <div key={p.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 16, borderColor: p.highlight ? '#0B7A5A' : undefined, borderWidth: p.highlight ? 2 : undefined, position: 'relative' }}>
      {p.highlight && <span style={{ position: 'absolute', top: -13, left: 24, background: '#F4B63F', color: '#08392C', fontWeight: 700, fontSize: 13, borderRadius: 999, padding: '4px 12px' }}>Most popular</span>}
      <div><h3 style={{ fontSize: 22 }}>{p.name}</h3><p style={{ marginTop: 6, color: '#4B5B54', fontSize: 15 }}>{p.tagline}</p></div>
      <p><span style={{ fontFamily: "'Space Grotesk',system-ui,sans-serif", fontSize: 34, fontWeight: 700 }}>{p.price === 0 ? '₦0' : naira(p.price)}</span><span style={{ color: '#4B5B54', whiteSpace: 'nowrap' }}> /month</span></p>
      <div style={{ borderRadius: 10, padding: '12px 14px', background: p.adDays ? '#FFF4DA' : '#F1F7F4', fontSize: 15, lineHeight: 1.4 }}>
        {p.adDays ? <><b>{p.adDays} days</b> of Facebook and Instagram ads run for you, every month</> : <>No ads package. Upgrade any time to get ads.</>}
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
        {p.features.map(f => <li key={f} style={{ display: 'flex', gap: 10, fontSize: 15, lineHeight: 1.45 }}><Check />{f}</li>)}
      </ul>
      <Link to="/signup" className={p.highlight ? 'btn btn-primary' : 'btn btn-ghost'} style={{ width: '100%', boxSizing: 'border-box' }}>{p.price === 0 ? 'Start free' : `Choose ${p.name}`}</Link>
    </div>)}
  </div>
}
