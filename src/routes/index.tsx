import { createFileRoute, Link } from '@tanstack/react-router'
import { PublicLayout, CtaBand, PlanCards, Check } from '@/components/public-site'

const TITLE = 'Oja — Run your social shop from one chat'
const DESC = 'Oja puts your WhatsApp and Instagram chats, orders, payment confirmation and follow-ups in one place for Nigerian social sellers. Start free.'

export const Route = createFileRoute('/')({
  head: () => ({ meta: [
    { title: TITLE }, { name: 'description', content: DESC },
    { property: 'og:title', content: TITLE }, { property: 'og:description', content: DESC },
    { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: Home,
})

const pains = [
  ['Orders lost between apps', 'An Instagram DM goes unanswered while you reply on WhatsApp, and the buyer moves on.'],
  ['“Transfer done, please confirm”', 'You open your bank app again and again, and still worry the alert is fake.'],
  ['Typing the same thing all day', 'Account details, prices, sizes. Ten times a week, every week.'],
  ['Buyers who never come back', 'Nothing reminds you that a happy customer bought three weeks ago.'],
]

const steps = [
  ['A buyer messages you', 'On WhatsApp or Instagram, like always. It lands at the top of one inbox, with a reply ready.'],
  ['Oja builds the order', 'Item, size, price and delivery fee go on an order card. You check the quote and tap send.'],
  ['Money is confirmed for you', 'The buyer pays by link. When the money really lands, the order turns Paid and a receipt goes out.'],
  ['They come back', 'Oja drafts a thank-you, a reminder for unpaid orders and a reorder nudge. You approve with a tap.'],
]

function Phone() {
  const b = (me: boolean, t: string) => <div style={{ alignSelf: me ? 'flex-end' : 'flex-start', maxWidth: '82%', background: me ? '#0B7A5A' : '#fff', color: me ? '#fff' : '#0E1B16', borderRadius: me ? '16px 16px 4px 16px' : '16px 16px 16px 4px', padding: '10px 14px', fontSize: 15, lineHeight: 1.45, boxShadow: '0 1px 2px rgba(0,0,0,.06)' }}>{t}</div>
  return <div style={{ width: '100%', maxWidth: 380, borderRadius: 28, overflow: 'hidden', border: '8px solid #0E1B16', background: '#ECF3EF', boxShadow: '0 30px 60px -20px rgba(8,57,44,.45)' }}>
    <div style={{ background: '#08392C', color: '#fff', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
      <div style={{ width: 34, height: 34, borderRadius: '50%', background: '#F4B63F', color: '#08392C', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>C</div>
      <div><b style={{ fontSize: 15 }}>Chioma</b><p style={{ fontSize: 12, color: '#B4C8BF' }}>WhatsApp</p></div>
    </div>
    <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {b(false, 'Hello, I want the Ankara two-piece in size 12. Delivery to Yaba.')}
      {b(true, 'Lovely choice! ₦28,000 + ₦3,000 delivery = ₦31,000. Pay here: oja.ng/pay/1042')}
      <div style={{ background: '#fff', borderRadius: 14, padding: 14, border: '1.5px solid #CFE3D9' }}>
        <p style={{ fontSize: 12, fontWeight: 600, color: '#4B5B54' }}>ORDER #1042</p>
        <p style={{ marginTop: 4, fontWeight: 600 }}>Ankara two-piece · Size 12</p>
        <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><b>₦31,000</b><span style={{ background: '#E5F2EC', color: '#0B6048', fontWeight: 700, fontSize: 13, borderRadius: 999, padding: '4px 10px' }}>✓ Paid · bank confirmed</span></div>
      </div>
      {b(true, 'Payment received, thank you! Your receipt is attached. 🎉')}
    </div>
  </div>
}

function Home() {
  return <PublicLayout>
    <section style={{ background: 'linear-gradient(180deg,#F1F7F4 0%,#fff 100%)' }}>
      <div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 48 }}>
        <div style={{ flex: '1 1 480px' }}>
          <span className="eyebrow">For Nigerian business owners and social sellers</span>
          <h1 style={{ marginTop: 18, fontSize: 'clamp(40px,5.4vw,66px)', lineHeight: 1.03, fontWeight: 700 }}>Every chat. Every order. <span style={{ color: '#0B7A5A' }}>Every naira</span>, in one place.</h1>
          <p className="lead" style={{ marginTop: 20, maxWidth: 560 }}>Oja turns your WhatsApp and Instagram messages into orders, confirms real payment from the bank side, and brings buyers back with follow-ups you approve in one tap.</p>
          <div style={{ marginTop: 30, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Link to="/signup" className="btn btn-primary">Start free, no card needed</Link>
            <Link to="/how-it-works" className="btn btn-ghost">See how it works</Link>
          </div>
          <div style={{ marginTop: 26, display: 'flex', gap: 22, flexWrap: 'wrap', fontSize: 15, color: '#33423B' }}>
            {['Same business number', 'Nothing sent without you', 'Ship only when paid'].map(t => <span key={t} style={{ display: 'flex', gap: 8 }}><Check />{t}</span>)}
          </div>
        </div>
        <div style={{ flex: '1 1 340px', display: 'flex', justifyContent: 'center' }}><Phone /></div>
      </div>
    </section>

    <section>
      <div className="wrap">
        <span className="eyebrow">Sound familiar?</span>
        <h2 className="h2" style={{ marginTop: 14, maxWidth: 720 }}>Selling on social is great. Running it from five apps is not.</h2>
        <div className="grid" style={{ marginTop: 36 }}>
          {pains.map(([t, d]) => <div key={t} className="card" style={{ background: '#FFFBF1', borderColor: '#F2E2B8' }}><h3 style={{ fontSize: 20 }}>{t}</h3><p style={{ marginTop: 10, color: '#4B5B54', lineHeight: 1.55 }}>{d}</p></div>)}
        </div>
      </div>
    </section>

    <section style={{ background: '#F1F7F4' }}>
      <div className="wrap">
        <span className="eyebrow">How Oja works</span>
        <h2 className="h2" style={{ marginTop: 14, maxWidth: 720 }}>From “is this available?” to repeat buyer.</h2>
        <div className="grid" style={{ marginTop: 36 }}>
          {steps.map(([t, d], i) => <div key={t} className="card"><div style={{ width: 42, height: 42, borderRadius: '50%', background: '#0B7A5A', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontFamily: "'Space Grotesk',sans-serif", fontSize: 19 }}>{i + 1}</div><h3 style={{ marginTop: 16, fontSize: 20 }}>{t}</h3><p style={{ marginTop: 8, color: '#4B5B54', lineHeight: 1.55 }}>{d}</p></div>)}
        </div>
        <Link to="/how-it-works" className="btn btn-ghost" style={{ marginTop: 28 }}>Walk through a full day with Oja</Link>
      </div>
    </section>

    <section className="dark">
      <div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', gap: 48, alignItems: 'center' }}>
        <div style={{ flex: '1 1 420px' }}>
          <span className="eyebrow">No more fake alerts</span>
          <h2 className="h2" style={{ marginTop: 14 }}>A screenshot never marks an order as paid.</h2>
          <p className="lead" style={{ marginTop: 16 }}>Oja checks with the payment side. Only real, settled money turns an order Paid, and “Mark delivered” stays locked until it does. You stop guessing, and you stop shipping on trust.</p>
        </div>
        <div style={{ flex: '1 1 340px', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {[['Awaiting bank confirmation', '#F4B63F'], ['Paid · receipt sent', '#5FD3A5'], ['Part-paid · you decide', '#F4B63F']].map(([t, c]) => <div key={t} style={{ background: 'rgba(255,255,255,.07)', border: '1px solid rgba(255,255,255,.14)', borderRadius: 12, padding: '16px 18px', display: 'flex', gap: 12, alignItems: 'center' }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: c }} />{t}</div>)}
        </div>
      </div>
    </section>

    <section>
      <div className="wrap">
        <div style={{ textAlign: 'center', maxWidth: 720, margin: '0 auto' }}>
          <span className="eyebrow">Plans</span>
          <h2 className="h2" style={{ marginTop: 14 }}>Start free. Grow with ads built in.</h2>
          <p className="lead" style={{ marginTop: 14 }}>Every paid plan includes days of Facebook and Instagram ads run for you, so more buyers find your shop.</p>
        </div>
        <div style={{ marginTop: 44 }}><PlanCards /></div>
      </div>
    </section>

    <CtaBand />
  </PublicLayout>
}
