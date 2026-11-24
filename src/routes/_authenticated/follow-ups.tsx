import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/integrations/supabase/client'
import { AppShell, Empty } from '@/components/app-shell'

export const Route = createFileRoute('/_authenticated/follow-ups')({
  head: () => ({ meta: [
    { title: 'Oja follow-ups' },
    { name: 'description', content: 'Plan reminders, thank-you notes and broadcasts for your customers.' },
    { property: 'og:title', content: 'Oja follow-ups' },
    { property: 'og:description', content: 'Plan reminders, thank-you notes and broadcasts for your customers.' },
  ] }),
  component: FollowUps,
})

const tabs = [['draft', 'Drafts'], ['scheduled', 'Scheduled'], ['sent', 'Sent']] as const

function FollowUps() {
  const qc = useQueryClient()
  const [tab, setTab] = useState<string>('draft')
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState(''); const [kind, setKind] = useState('Payment reminder'); const [text, setText] = useState(''); const [when, setWhen] = useState('')
  const [toast, setToast] = useState('')
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2600) }

  const { data: items = [], isLoading } = useQuery({ queryKey: ['follow_ups'], queryFn: async () => {
    const { data, error } = await supabase.from('follow_ups').select('*').order('created_at', { ascending: false }); if (error) throw error; return data } })
  const { data: customers = [] } = useQuery({ queryKey: ['customerNames'], queryFn: async () => {
    const { data, error } = await supabase.from('customers').select('name').order('name'); if (error) throw error; return data.map(c => c.name) } })
  const { data: unpaid = [] } = useQuery({ queryKey: ['unpaidOrders'], queryFn: async () => {
    const { data, error } = await supabase.from('orders').select('*').eq('status', 'awaiting'); if (error) throw error; return data } })

  const refresh = () => qc.invalidateQueries({ queryKey: ['follow_ups'] })
  async function save() {
    if (!to.trim() || !text.trim()) { say('Choose a customer and write a message'); return }
    const status = when ? 'scheduled' : 'draft'
    const { error } = await supabase.from('follow_ups').insert({ customer_name: to.trim(), kind, message: text.trim(), status, scheduled_for: when ? new Date(when).toISOString() : null })
    if (error) { say(error.message); return }
    setOpen(false); setTo(''); setText(''); setWhen(''); setTab(status); refresh(); say('Follow-up saved')
  }
  async function update(id: string, patch: { status?: string; scheduled_for?: string | null }, msg: string) {
    const { error } = await supabase.from('follow_ups').update(patch).eq('id', id)
    if (error) { say(error.message); return }
    refresh(); say(msg)
  }
  async function remove(id: string) {
    const { error } = await supabase.from('follow_ups').delete().eq('id', id)
    if (error) { say(error.message); return }
    refresh(); say('Deleted')
  }
  async function remindUnpaid() {
    if (unpaid.length === 0) { say('No unpaid orders'); return }
    const { error } = await supabase.from('follow_ups').insert(unpaid.map(o => ({ customer_name: o.customer_name, kind: 'Payment reminder', message: `Hi ${o.customer_name}, a gentle reminder that order #${o.order_number} (${o.items}) is waiting for payment of ₦${o.total.toLocaleString('en-US')}.` })))
    if (error) { say(error.message); return }
    setTab('draft'); refresh(); say(`${unpaid.length} reminder drafts created`)
  }
  const shown = items.filter(i => i.status === tab)

  return <AppShell title="Follow-ups" intro="Messages to send customers later: payment reminders, thank-yous and offers.">
    {toast && <p role="status" style={{ marginBottom: 18, background: '#0E1B16', color: '#fff', borderRadius: 10, padding: '12px 16px' }}>{toast}</p>}
    <div className="row" style={{ marginBottom: 16 }}>
      {tabs.map(([k, l]) => <button key={k} className="tabbtn" aria-pressed={tab === k} onClick={() => setTab(k)}>{l} ({items.filter(i => i.status === k).length})</button>)}
      <button className="btn btn-primary btn-sm" onClick={() => setOpen(true)}>New follow-up</button>
      <button className="btn btn-ghost btn-sm" onClick={remindUnpaid}>Draft reminders for {unpaid.length} unpaid orders</button>
    </div>
    <section className="card" style={{ overflow: 'hidden' }}>
      {isLoading ? <Empty>Loading…</Empty> : shown.length === 0 ? <Empty>Nothing here yet.</Empty> : shown.map(i => <div key={i.id} style={{ padding: '16px 18px', borderBottom: '1px solid #EEF3F0' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><b>{i.customer_name}</b><span className="tag">{i.kind}</span>{i.scheduled_for && <span className="muted" style={{ fontSize: 13 }}>{i.status === 'sent' ? 'Sent' : 'For'} {new Date(i.scheduled_for).toLocaleString('en-GB')}</span>}</div>
        <p style={{ marginTop: 6, lineHeight: 1.5 }}>{i.message}</p>
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          {i.status !== 'sent' && <button className="btn btn-primary btn-sm" onClick={() => update(i.id, { status: 'sent', scheduled_for: new Date().toISOString() }, 'Marked as sent')}>Mark as sent</button>}
          {i.status === 'scheduled' && <button className="btn btn-ghost btn-sm" onClick={() => update(i.id, { status: 'draft', scheduled_for: null }, 'Moved to drafts')}>Unschedule</button>}
          <button className="btn btn-ghost btn-sm" onClick={() => remove(i.id)}>Delete</button>
        </div>
      </div>)}
    </section>
    {open && <div style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(14,27,22,0.45)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '60px 16px' }} onClick={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()} style={{ width: 480, maxWidth: '100%', background: '#fff', borderRadius: 16, padding: 28, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 style={{ fontSize: 22 }}>New follow-up</h2>
        <label>Customer<input className="field" list="cust-names" value={to} onChange={e => setTo(e.target.value)} /></label>
        <datalist id="cust-names">{customers.map(n => <option key={n} value={n} />)}</datalist>
        <label>Type<select className="field" value={kind} onChange={e => setKind(e.target.value)}><option>Payment reminder</option><option>Thank you</option><option>Restock alert</option><option>Offer</option><option>Follow-up</option></select></label>
        <label>Message<textarea className="field" value={text} onChange={e => setText(e.target.value)} /></label>
        <label>Send on (leave empty to keep as draft)<input className="field" type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} /></label>
        <button className="btn btn-primary" onClick={save}>Save</button>
      </div>
    </div>}
  </AppShell>
}
