import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { PublicLayout, CtaBand, PlanCards } from '@/components/public-site'

const TITLE = 'Pricing — Oja plans with social ads included'
const DESC = 'Start on Oja for free. Paid plans include days of Facebook and Instagram ads run for you every month. Prices in naira.'

export const Route = createFileRoute('/pricing')({
  head: () => ({ meta: [
    { title: TITLE }, { name: 'description', content: DESC },
    { property: 'og:title', content: TITLE }, { property: 'og:description', content: DESC },
    { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: Pricing,
})

const faqs = [
  ['What is an ad day?', 'One ad day is one full day of your Facebook and Instagram ad running to buyers near you. We set it up from your products, and people who tap it land in your inbox.'],
  ['Do unused ad days roll over?', 'Ad days are given each month on your plan. Talk to us when you sign up if you want to plan a bigger campaign.'],
  ['Is the Free plan really free?', 'Yes. No card needed. Use it on your real orders and upgrade only when it pays for itself.'],
  ['Will my customers need to download anything?', 'No. They keep chatting with you on the same WhatsApp number and Instagram account.'],
  ['Can I change plans later?', 'Yes, move up or down any time from Settings.'],
]

function Pricing() {
  const [open, setOpen] = useState<number | null>(0)
  return <PublicLayout>
    <section style={{ background: '#F1F7F4', paddingBottom: 48 }}><div className="wrap" style={{ textAlign: 'center', maxWidth: 780 }}>
      <span className="eyebrow">Pricing</span>
      <h1 style={{ marginTop: 16, fontSize: 'clamp(38px,5vw,58px)', lineHeight: 1.05, fontWeight: 700 }}>Simple plans. Ads included.</h1>
      <p className="lead" style={{ marginTop: 18 }}>Start free on your real orders. When you're ready to grow, every paid plan comes with days of social media ads run for you.</p>
    </div></section>
    <section style={{ paddingTop: 48 }}><div className="wrap"><PlanCards /></div></section>
    <section style={{ paddingTop: 0 }}><div className="wrap" style={{ maxWidth: 820 }}>
      <h2 className="h2" style={{ fontSize: 32 }}>Questions</h2>
      <div style={{ marginTop: 18, borderTop: '1.5px solid #DCE7E1' }}>
        {faqs.map(([q, a], i) => <div key={q} style={{ borderBottom: '1.5px solid #DCE7E1' }}>
          <button aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)} style={{ width: '100%', display: 'flex', justifyContent: 'space-between', gap: 16, textAlign: 'left', background: 'transparent', border: 0, padding: '20px 0', cursor: 'pointer', fontFamily: "'Space Grotesk',sans-serif", fontWeight: 500, fontSize: 19, color: '#0E1B16' }}>{q}<span aria-hidden="true">{open === i ? '−' : '+'}</span></button>
          {open === i && <p style={{ paddingBottom: 20, color: '#4B5B54', lineHeight: 1.6 }}>{a}</p>}
        </div>)}
      </div>
    </div></section>
    <CtaBand />
  </PublicLayout>
}
