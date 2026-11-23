import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/integrations/supabase/client'
import { AppShell, Empty, naira } from '@/components/app-shell'

export const Route = createFileRoute('/_authenticated/inbox')({
  head: () => ({ meta: [
    { title: 'Oja inbox' },
    { name: 'description', content: 'Keep every customer conversation in one place.' },
    { property: 'og:title', content: 'Oja inbox' },
    { property: 'og:description', content: 'Keep every customer conversation in one place.' },
  ] }),
  component: Inbox,
})

const ago = (d: string) => { const m = Math.round((Date.now() - new Date(d).getTime()) / 6e4); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : new Date(d).toLocaleDateString('en-GB') }

function Inbox() {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'all' | 'needs'>('all')
  const [sel, setSel] = useState<string>('')
  const [draft, setDraft] = useState('')
  const [sender, setSender] = useState<'you' | 'customer'>('you')
  const [toast, setToast] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [nName, setNName] = useState(''); const [nCh, setNCh] = useState('WhatsApp'); const [nMsg, setNMsg] = useState('')
  const [orderOpen, setOrderOpen] = useState(false); const [oProd, setOProd] = useState(''); const [oQty, setOQty] = useState('1')
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2600) }

  const { data: convs = [], isLoading } = useQuery({ queryKey: ['conversations'], queryFn: async () => {
    const { data, error } = await supabase.from('conversations').select('*').order('updated_at', { ascending: false }); if (error) throw error; return data } })
  const { data: products = [] } = useQuery({ queryKey: ['products'], queryFn: async () => {
    const { data, error } = await supabase.from('products').select('*').order('created_at'); if (error) throw error; return data } })
  const current = convs.find(c => c.id === sel) ?? convs[0]
  const { data: msgs = [] } = useQuery({ enabled: !!current, queryKey: ['messages', current?.id], queryFn: async () => {
    const { data, error } = await supabase.from('messages').select('*').eq('conversation_id', current!.id).order('created_at'); if (error) throw error; return data } })
  const { data: stats } = useQuery({ enabled: !!current, queryKey: ['custStats', current?.customer_name], queryFn: async () => {
    const { data, error } = await supabase.from('orders').select('total,status').eq('customer_name', current!.customer_name); if (error) throw error
    return { orders: data.length, spent: data.filter(o => o.status !== 'awaiting').reduce((a, o) => a + o.total, 0) } } })

  const needs = convs.filter(c => c.mode === 'you')
  const shown = tab === 'needs' ? needs : convs
  const refresh = () => { qc.invalidateQueries({ queryKey: ['conversations'] }); qc.invalidateQueries({ queryKey: ['messages'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }) }

  async function send() {
    if (!current) return
    const body = draft.trim(); if (!body) { say('Type a message first'); return }
    const { error } = await supabase.from('messages').insert({ conversation_id: current.id, sender, body })
    if (error) { say('Could not save: ' + error.message); return }
    await supabase.from('conversations').update({ mode: sender === 'customer' ? 'you' : current.mode }).eq('id', current.id)
    setDraft(''); refresh(); say('Message saved')
  }
  async function setMode(mode: string) {
    if (!current) return
    const { error } = await supabase.from('conversations').update({ mode }).eq('id', current.id)
    if (error) { say(error.message); return }
    refresh(); say(mode === 'you' ? 'Marked as needing you' : 'Marked as handled')
  }
  async function create() {
    if (!nName.trim()) { say('Enter the customer name'); return }
    const { data, error } = await supabase.from('conversations').insert({ customer_name: nName.trim(), channel: nCh, mode: 'you' }).select().single()
    if (error) { say(error.message); return }
    if (nMsg.trim()) await supabase.from('messages').insert({ conversation_id: data.id, sender: 'customer', body: nMsg.trim() })
    setNewOpen(false); setNName(''); setNMsg(''); setSel(data.id); refresh(); say('Conversation added')
  }
  async function createOrder() {
    if (!current) return
    const p = products.find(x => x.id === oProd) ?? products[0]
    if (!p) { say('Add a product on the Website page first'); return }
    const qty = Math.max(1, parseInt(oQty, 10) || 1)
    const { data: last } = await supabase.from('orders').select('order_number').order('order_number', { ascending: false }).limit(1)
    const { error } = await supabase.from('orders').insert({ order_number: (last?.[0]?.order_number ?? 1000) + 1, customer_name: current.customer_name, items: `${qty} × ${p.name}`, total: p.price * qty, channel: current.channel })
    if (error) { say(error.message); return }
    setOrderOpen(false); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['custStats'] }); say('Order created for ' + current.customer_name)
  }

  return <AppShell title="Inbox" intro="Every customer chat in one place. Add a conversation and log messages as they come in.">
    {toast && <p role="status" style={{ marginBottom: 18, background: '#0E1B16', color: '#fff', borderRadius: 10, padding: '12px 16px' }}>{toast}</p>}
    <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
      <section className="card" style={{ flex: '1 1 300px', overflow: 'hidden' }}>
        <div style={{ display: 'flex', gap: 8, padding: 14, flexWrap: 'wrap' }}>
          <button type="button" className="tabbtn" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>All</button>
          <button type="button" className="tabbtn" aria-pressed={tab === 'needs'} onClick={() => setTab('needs')}>Needs you ({needs.length})</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewOpen(true)}>New chat</button>
        </div>
        {isLoading ? <Empty>Loading…</Empty> : shown.length === 0 ? <Empty>{tab === 'needs' ? 'Nothing needs you right now.' : 'No conversations yet. Click "New chat" to add one.'}</Empty> :
          shown.map(c => <button key={c.id} type="button" className="convo" aria-current={c.id === current?.id} style={{ background: c.id === current?.id ? '#EAF4EF' : '#fff' }} onClick={() => setSel(c.id)}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><b>{c.customer_name}</b><span className="muted" style={{ fontSize: 12 }}>{ago(c.updated_at)}</span></div>
            <div style={{ marginTop: 8, display: 'flex', gap: 6 }}><span className="tag">{c.channel}</span><span className={c.mode === 'you' ? 'tag tag-warn' : 'tag'}>{c.mode === 'you' ? 'Needs you' : 'Handled'}</span></div>
          </button>)}
      </section>
      {current && <section className="card" style={{ flex: '2 1 420px' }}>
        <div style={{ padding: '18px 22px', borderBottom: '1px solid #E5ECE8', display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
          <div><h2 style={{ fontSize: 20 }}>{current.customer_name}</h2><p className="muted">via {current.channel} · {stats?.orders ?? 0} orders · {naira(stats?.spent ?? 0)} spent</p></div>
          {current.mode === 'you' ? <button className="btn btn-ghost btn-sm" onClick={() => setMode('oja')}>Mark handled</button> : <button className="btn btn-ghost btn-sm" onClick={() => setMode('you')}>Mark needs me</button>}
        </div>
        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 10, minHeight: 240 }}>
          {msgs.length === 0 && <p className="muted">No messages yet.</p>}
          {msgs.map(m => { const cust = m.sender === 'customer'; return <div key={m.id} style={{ maxWidth: '78%', alignSelf: cust ? 'flex-start' : 'flex-end' }}>
            <p className="muted" style={{ fontSize: 12, marginBottom: 3, textAlign: cust ? 'left' : 'right' }}>{cust ? current.customer_name : 'You'} · {ago(m.created_at)}</p>
            <div style={{ borderRadius: 14, padding: '10px 14px', background: cust ? '#EEF2F0' : '#0B7A5A', color: cust ? '#0E1B16' : '#fff' }}>{m.body}</div></div> })}
        </div>
        <div style={{ padding: '18px 22px', borderTop: '1px solid #E5ECE8', background: '#FAFCFB', borderRadius: '0 0 14px 14px' }}>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="tabbtn" aria-pressed={sender === 'you'} onClick={() => setSender('you')}>My reply</button>
            <button type="button" className="tabbtn" aria-pressed={sender === 'customer'} onClick={() => setSender('customer')}>Customer's message</button>
          </div>
          <textarea className="field" aria-label="Message" style={{ marginTop: 10 }} placeholder={sender === 'you' ? 'Type your reply' : 'Paste what the customer said'} value={draft} onChange={e => setDraft(e.target.value)} />
          <div className="row" style={{ marginTop: 12, gap: 10 }}>
            <button className="btn btn-primary btn-sm" onClick={send}>Save message</button>
            <button className="btn btn-ghost btn-sm" onClick={() => { setOProd(products[0]?.id ?? ''); setOrderOpen(true) }}>Create order from chat</button>
          </div>
          <p className="muted" style={{ marginTop: 10, fontSize: 13 }}>Messages are saved here. Sending them to WhatsApp or Instagram automatically needs those accounts connected.</p>
        </div>
      </section>}
    </div>
    {(newOpen || orderOpen) && <div style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(14,27,22,0.45)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '60px 16px' }} onClick={() => { setNewOpen(false); setOrderOpen(false) }}>
      <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()} style={{ width: 480, maxWidth: '100%', background: '#fff', borderRadius: 16, padding: 28, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {newOpen ? <>
          <h2 style={{ fontSize: 22 }}>New conversation</h2>
          <label>Customer name<input className="field" value={nName} onChange={e => setNName(e.target.value)} /></label>
          <label>Channel<select className="field" value={nCh} onChange={e => setNCh(e.target.value)}><option>WhatsApp</option><option>Instagram</option><option>Facebook</option><option>Website chat</option><option>Phone</option></select></label>
          <label>First message from customer (optional)<textarea className="field" value={nMsg} onChange={e => setNMsg(e.target.value)} /></label>
          <button className="btn btn-primary" onClick={create}>Add conversation</button>
        </> : <>
          <h2 style={{ fontSize: 22 }}>New order for {current?.customer_name}</h2>
          {products.length === 0 ? <p>You have no products yet. Add them on the Website page.</p> : <>
            <label>Product<select className="field" value={oProd} onChange={e => setOProd(e.target.value)}>{products.map(p => <option key={p.id} value={p.id}>{p.name} ({naira(p.price)})</option>)}</select></label>
            <label>Quantity<input className="field" inputMode="numeric" value={oQty} onChange={e => setOQty(e.target.value)} /></label>
            <p style={{ fontWeight: 600 }}>Total: {naira((products.find(p => p.id === oProd)?.price ?? 0) * (parseInt(oQty, 10) || 1))}</p>
            <button className="btn btn-primary" onClick={createOrder}>Create order</button>
          </>}
        </>}
      </div>
    </div>}
  </AppShell>
}
