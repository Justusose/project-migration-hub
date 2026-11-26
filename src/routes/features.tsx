import { createFileRoute } from '@tanstack/react-router'
import { PublicLayout, CtaBand, Check } from '@/components/public-site'

const TITLE = 'Features — Oja for social sellers'
const DESC = 'One inbox for WhatsApp and Instagram, order cards, confirmed payments, customer records, approved follow-ups, a shop page and a weekly brief.'

export const Route = createFileRoute('/features')({
  head: () => ({ meta: [
    { title: TITLE }, { name: 'description', content: DESC },
    { property: 'og:title', content: TITLE }, { property: 'og:description', content: DESC },
    { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary_large_image' },
  ] }),
  component: Features,
})

const features: [string, string, string[]][] = [
  ['Today', 'The one screen you open morning and evening.', ['Replies and follow-ups waiting for your OK', 'Money confirmed today, waiting and unpaid', 'What needs action across every chat']],
  ['One inbox', 'WhatsApp and Instagram together, under your own number and name.', ['Sorted by what needs you first', 'Suggested replies from your product list', 'Saved quick replies and private notes']],
  ['Orders', 'Every sale on a card, from enquiry to repeat purchase.', ['Items, sizes, delivery area and total', 'Moves itself as things happen', 'Delivery fee and “Mark delivered”']],
  ['Payments', 'Know who has paid without opening your bank app.', ['A payment link for every order', 'Paid, part-paid, overpaid or expired', 'Automatic receipts after confirmation']],
  ['Customers', 'Remember every buyer and bring them back.', ['Profiles built from orders and chats', 'Tags, sizes and notes', 'Opt-outs respected right away']],
  ['Follow-ups', 'Turn one sale into repeat business.', ['Thank-you and review request', 'Unpaid-order nudge', 'Reorder reminder you approve']],
  ['Catalog & shop page', 'Correct prices in every quote, and a link to share.', ['Products with naira prices and photos', 'Delivery fees by area', 'A shop page that sends orders straight in']],
  ['Insights', 'Where your money and customers are, every week.', ['Sales and best sellers', 'Unpaid orders and quiet customers', 'One suggested next step']],
  ['Social ads', 'Included in every paid plan.', ['Facebook and Instagram ads run for you', 'Measured in ad days each month', 'Buyers land straight in your inbox']],
]

function Features() {
  return <PublicLayout>
    <section style={{ background: '#F1F7F4' }}><div className="wrap" style={{ maxWidth: 820 }}>
      <span className="eyebrow">Features</span>
      <h1 style={{ marginTop: 16, fontSize: 'clamp(38px,5vw,58px)', lineHeight: 1.05, fontWeight: 700 }}>Everything an order needs, nothing it doesn't.</h1>
      <p className="lead" style={{ marginTop: 18 }}>Oja is built around one cycle: a buyer asks, you quote, they pay, you deliver, they come back. Each tool below moves an order one step further.</p>
    </div></section>
    <section><div className="wrap"><div className="grid">
      {features.map(([t, d, list]) => <div key={t} className="card">
        <h2 style={{ fontSize: 22 }}>{t}</h2><p style={{ marginTop: 8, color: '#4B5B54', lineHeight: 1.55 }}>{d}</p>
        <ul style={{ listStyle: 'none', padding: 0, margin: '18px 0 0', display: 'flex', flexDirection: 'column', gap: 10 }}>{list.map(l => <li key={l} style={{ display: 'flex', gap: 10, fontSize: 15 }}><Check />{l}</li>)}</ul>
      </div>)}
    </div></div></section>
    <section style={{ background: '#FFFBF1' }}><div className="wrap" style={{ display: 'flex', flexWrap: 'wrap', gap: 32 }}>
      {[['You stay in control', 'Nothing goes to a customer without your approval. Every quote and money message waits for your tap.'], ['Your customers change nothing', 'Same number, same app, no downloads, no sign-up. Just faster replies and clear payment.'], ['Never locked in', 'Keep replying from your WhatsApp Business app too. Your records stay complete.']].map(([t, d]) => <div key={t} style={{ flex: '1 1 280px' }}><h3 style={{ fontSize: 22 }}>{t}</h3><p style={{ marginTop: 10, color: '#4B5B54', lineHeight: 1.6 }}>{d}</p></div>)}
    </div></section>
    <CtaBand />
  </PublicLayout>
}
