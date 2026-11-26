import { createFileRoute } from '@tanstack/react-router'
import { PublicLayout, CtaBand } from '@/components/public-site'

const TITLE = 'How Oja works — a day in your shop'
const DESC = 'Follow Ngozi, a Lagos fashion seller, through one day with Oja: faster replies, confirmed payments, locked deliveries and buyers who come back.'

export const Route = createFileRoute('/how-it-works')({
  head: () => ({ meta: [
    { title: TITLE }, { name: 'description', content: DESC },
    { property: 'og:title', content: TITLE }, { property: 'og:description', content: DESC },
    { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: How,
})

const scenes = [
  ['Morning', 'The enquiry', 'Tunde asks on Instagram if size 44 is available. Before, he waited and left. Now it sits at the top of Ngozi’s inbox with a reply ready. She taps Send, and he has an answer in minutes.'],
  ['Midday', 'The order', 'Chioma wants the Ankara two-piece in size 12. Oja fills the order card at ₦28,000, asks for the delivery area, adds ₦3,000 for Yaba and drafts a ₦31,000 quote with a payment link. Ngozi checks it and approves.'],
  ['Afternoon', 'The payment', 'Chioma pays. When the money actually settles, the card turns Paid, a receipt goes to Chioma and Ngozi gets a notification. If Chioma only sends a screenshot, the card says “Awaiting bank confirmation”.'],
  ['Evening', 'The delivery', 'Ngozi packs the order and taps “Mark delivered”, a button that stays locked until payment is confirmed. Chioma gets a delivery update.'],
  ['Weeks later', 'The repeat order', 'Kemi bought three weeks ago. Oja drafts a friendly reorder reminder, Ngozi approves it, and Kemi orders again.'],
]

function How() {
  return <PublicLayout>
    <section style={{ background: '#F1F7F4' }}><div className="wrap" style={{ maxWidth: 820 }}>
      <span className="eyebrow">How it works</span>
      <h1 style={{ marginTop: 16, fontSize: 'clamp(38px,5vw,58px)', lineHeight: 1.05, fontWeight: 700 }}>One day in a shop that runs on Oja.</h1>
      <p className="lead" style={{ marginTop: 18 }}>Ngozi sells Ankara outfits from her phone in Lagos. No staff, no time to learn software. Here's what changes.</p>
    </div></section>
    <section><div className="wrap" style={{ maxWidth: 860 }}>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 18 }}>
        {scenes.map(([when, t, d], i) => <li key={t} className="card" style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
          <div style={{ flex: '0 0 120px' }}><p style={{ fontWeight: 700, color: '#0B7A5A' }}>{when}</p><p style={{ marginTop: 4, color: '#7C8F86', fontSize: 14 }}>Step {i + 1}</p></div>
          <div style={{ flex: '1 1 360px' }}><h2 style={{ fontSize: 24 }}>{t}</h2><p style={{ marginTop: 10, color: '#33423B', lineHeight: 1.65, fontSize: 17 }}>{d}</p></div>
        </li>)}
      </ol>
    </div></section>
    <section className="dark"><div className="wrap">
      <h2 className="h2" style={{ maxWidth: 680 }}>What your customers notice</h2>
      <div className="grid" style={{ marginTop: 32 }}>
        {[['Same chat', 'The number they already know. No app to install, nothing to sign up for.'], ['Clear payment', 'An exact amount and a safe way to pay, with confirmation when it lands.'], ['Receipts and updates', 'Proof the order is real and on its way.'], ['Respectful reminders', 'Relevant, occasional, and easy to stop.']].map(([t, d]) => <div key={t} style={{ background: 'rgba(255,255,255,.06)', borderRadius: 16, padding: 24, border: '1px solid rgba(255,255,255,.12)' }}><h3 style={{ fontSize: 20, color: '#F4B63F' }}>{t}</h3><p style={{ marginTop: 10, color: '#C9DDD4', lineHeight: 1.55 }}>{d}</p></div>)}
      </div>
    </div></section>
    <CtaBand />
  </PublicLayout>
}
