import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/integrations/supabase/client'
import { AppShell, Empty, naira, useProfile } from '@/components/app-shell'

export const Route = createFileRoute('/_authenticated/website')({
  head: () => ({ meta: [
    { title: 'Oja website' },
    { name: 'description', content: 'Manage your products and your shop page.' },
    { property: 'og:title', content: 'Oja website' },
    { property: 'og:description', content: 'Manage your products and your shop page.' },
  ] }),
  component: Website,
})

function Website() {
  const qc = useQueryClient()
  const { data: profile } = useProfile()
  const [toast, setToast] = useState('')
  const say = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2600) }
  const [headline, setHeadline] = useState(''); const [about, setAbout] = useState(''); const [domain, setDomain] = useState('')
  useEffect(() => { if (profile) { setHeadline(profile.site_headline); setAbout(profile.site_about); setDomain(profile.site_domain) } }, [profile])
  const [edit, setEdit] = useState<null | { id?: string; name: string; price: string; description: string; visible: boolean }>(null)

  const { data: products = [], isLoading } = useQuery({ queryKey: ['products'], queryFn: async () => {
    const { data, error } = await supabase.from('products').select('*').order('created_at'); if (error) throw error; return data } })

  async function saveSite(patch: { site_headline?: string; site_about?: string; site_domain?: string; site_published?: boolean }, msg: string) {
    if (!profile) return
    const { error } = await supabase.from('profiles').update(patch).eq('id', profile.id)
    if (error) { say(error.message); return }
    qc.invalidateQueries({ queryKey: ['profile'] }); say(msg)
  }
  async function saveProduct() {
    if (!edit) return
    if (!edit.name.trim()) { say('Enter a product name'); return }
    const row = { name: edit.name.trim(), price: Math.max(0, parseInt(edit.price.replace(/\D/g, ''), 10) || 0), description: edit.description, visible: edit.visible }
    const { error } = edit.id ? await supabase.from('products').update(row).eq('id', edit.id) : await supabase.from('products').insert(row)
    if (error) { say(error.message); return }
    setEdit(null); qc.invalidateQueries({ queryKey: ['products'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); say('Product saved')
  }
  async function del(id: string) {
    const { error } = await supabase.from('products').delete().eq('id', id)
    if (error) { say(error.message); return }
    qc.invalidateQueries({ queryKey: ['products'] }); say('Product removed')
  }

  return <AppShell title="Website" intro="Your products and shop page details. Products here are also used when creating orders.">
    {toast && <p role="status" style={{ marginBottom: 18, background: '#0E1B16', color: '#fff', borderRadius: 10, padding: '12px 16px' }}>{toast}</p>}
    <div className="row" style={{ alignItems: 'flex-start', gap: 18 }}>
      <section className="card" style={{ flex: '2 1 420px', overflow: 'hidden' }}>
        <div style={{ padding: '16px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ fontSize: 18 }}>Products ({products.length})</h2>
          <button className="btn btn-primary btn-sm" onClick={() => setEdit({ name: '', price: '', description: '', visible: true })}>Add product</button>
        </div>
        {isLoading ? <Empty>Loading…</Empty> : products.length === 0 ? <Empty>No products yet. Add your first one.</Empty> :
          <table><thead><tr><th>Name</th><th>Price</th><th>On site</th><th></th></tr></thead><tbody>
            {products.map(p => <tr key={p.id}><td><b>{p.name}</b>{p.description && <p className="muted" style={{ fontSize: 13 }}>{p.description}</p>}</td><td>{naira(p.price)}</td><td>{p.visible ? 'Shown' : 'Hidden'}</td>
              <td style={{ whiteSpace: 'nowrap' }}><button className="btn btn-ghost btn-sm" onClick={() => setEdit({ id: p.id, name: p.name, price: String(p.price), description: p.description, visible: p.visible })}>Edit</button> <button className="btn btn-ghost btn-sm" onClick={() => del(p.id)}>Remove</button></td></tr>)}
          </tbody></table>}
      </section>
      <section className="card" style={{ flex: '1 1 300px', padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2 style={{ fontSize: 18 }}>Shop page</h2>
        <p>Status: <span className={profile?.site_published ? 'tag' : 'tag tag-warn'}>{profile?.site_published ? 'Marked live' : 'Not live'}</span></p>
        <label>Headline<input className="field" value={headline} onChange={e => setHeadline(e.target.value)} placeholder={profile?.business_name || ''} /></label>
        <label>About your business<textarea className="field" value={about} onChange={e => setAbout(e.target.value)} /></label>
        <label>Your web address (domain)<input className="field" value={domain} onChange={e => setDomain(e.target.value)} placeholder="myshop.com" /></label>
        <button className="btn btn-primary btn-sm" onClick={() => saveSite({ site_headline: headline, site_about: about, site_domain: domain.trim().toLowerCase() }, 'Shop details saved')}>Save details</button>
        <button className="btn btn-ghost btn-sm" onClick={() => saveSite({ site_published: !profile?.site_published }, profile?.site_published ? 'Marked as not live' : 'Marked as live')}>{profile?.site_published ? 'Unpublish' : 'Publish'}</button>
      </section>
    </div>
    {edit && <div style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(14,27,22,0.45)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '60px 16px' }} onClick={() => setEdit(null)}>
      <div role="dialog" aria-modal="true" onClick={e => e.stopPropagation()} style={{ width: 480, maxWidth: '100%', background: '#fff', borderRadius: 16, padding: 28, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 style={{ fontSize: 22 }}>{edit.id ? 'Edit product' : 'New product'}</h2>
        <label>Name<input className="field" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></label>
        <label>Price (₦)<input className="field" inputMode="numeric" value={edit.price} onChange={e => setEdit({ ...edit, price: e.target.value })} /></label>
        <label>Description<textarea className="field" value={edit.description} onChange={e => setEdit({ ...edit, description: e.target.value })} /></label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={edit.visible} onChange={e => setEdit({ ...edit, visible: e.target.checked })} /> Show on my site</label>
        <button className="btn btn-primary" onClick={saveProduct}>Save product</button>
      </div>
    </div>}
  </AppShell>
}
