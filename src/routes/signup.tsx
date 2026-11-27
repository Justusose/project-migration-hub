import { createFileRoute, Link } from '@tanstack/react-router'
import { useState, type FormEvent, type InputHTMLAttributes } from 'react'
import { supabase } from '@/integrations/supabase/client'
import { AuthLayout } from '@/components/auth-panel'

const DESC = 'Create your free Oja account and run your WhatsApp and Instagram shop from one place.'
export const Route = createFileRoute('/signup')({
  head: () => ({ meta: [{ title: 'Create your free Oja account' }, { name: 'description', content: DESC }, { property: 'og:title', content: 'Create your free Oja account' }, { property: 'og:description', content: DESC }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }] }),
  component: SignUp,
})

type V = { name: string; biz: string; type: string; phone: string; email: string; pw: string }
function validate(v: V, agree: boolean) {
  const e: Partial<Record<keyof V | 'agree', string>> = {}
  if (!v.name.trim()) e.name = 'Enter your full name.'
  if (!v.biz.trim()) e.biz = 'Enter your business name.'
  if (!v.type) e.type = 'Choose what you sell.'
  if (!/^0?[789][01]\d{8}$/.test(v.phone.replace(/[\s-]/g, ''))) e.phone = 'Enter a valid Nigerian number, for example 803 000 0000.'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) e.email = 'Enter a valid email address.'
  if (v.pw.length < 8) e.pw = 'Use at least 8 characters.'
  if (!agree) e.agree = 'Please accept the terms to continue.'
  return e
}

function SignUp() {
  const [v, setV] = useState<V>({ name: '', biz: '', type: '', phone: '', email: '', pw: '' })
  const [agree, setAgree] = useState(false), [tried, setTried] = useState(false), [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [done, setDone] = useState<null | { confirm: boolean }>(null)
  const errs = validate(v, agree)
  const shown = (k: keyof V | 'agree') => (tried ? errs[k] ?? '' : '')
  const set = (k: keyof V) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value })

  async function submit(e: FormEvent) {
    e.preventDefault(); setTried(true); setErr('')
    if (Object.keys(errs).length) return
    setBusy(true)
    const { data, error } = await supabase.auth.signUp({ email: v.email.trim(), password: v.pw, options: { emailRedirectTo: window.location.origin + '/dashboard', data: { full_name: v.name.trim(), business_name: v.biz.trim(), business_type: v.type, phone: v.phone.trim() } } })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setDone({ confirm: !data.session })
  }

  const field = (k: keyof V, label: string, props: InputHTMLAttributes<HTMLInputElement>) => <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
    <label className="lbl" htmlFor={'su-' + k}>{label}</label>
    <input id={'su-' + k} className={shown(k) ? 'field field-bad' : 'field'} value={v[k]} onChange={set(k)} aria-invalid={!!shown(k)} {...props} />
    {shown(k) && <p className="err" role="alert">{shown(k)}</p>}
  </div>

  const first = v.name.trim().split(/\s+/)[0] || 'there'
  return <AuthLayout title="Sell more. Chase less. Get paid for sure." points={['Free to start, no card needed', 'Orders, payments and customers in one list', 'Follow-ups drafted for you, approved with a tap', 'Paid plans include social media ads run for you']} top={<>Already have an account? <Link to="/signin" search={{}} style={{ fontWeight: 600 }}>Sign in</Link></>}>
    {done ? <div style={{ marginTop: 56 }}>
      <h2 style={{ fontSize: 34, fontWeight: 700 }}>Welcome, {first}!</h2>
      {done.confirm ? <p className="lead" style={{ marginTop: 12 }}>We sent a confirmation link to <b>{v.email.trim()}</b>. Open it to activate your account, then sign in.</p>
        : <p className="lead" style={{ marginTop: 12 }}>Your Oja account is ready.</p>}
      <Link to={done.confirm ? '/signin' : '/dashboard'} search={{}} className="btn btn-primary" style={{ marginTop: 26, width: '100%', boxSizing: 'border-box' }}>{done.confirm ? 'Go to sign in' : 'Go to dashboard'}</Link>
    </div> : <>
      <h2 style={{ marginTop: 36, fontSize: 34, fontWeight: 700 }}>Create your free account</h2>
      <p className="lead" style={{ marginTop: 8, fontSize: 17 }}>It takes about a minute.</p>
      <form onSubmit={submit} noValidate style={{ marginTop: 26, display: 'flex', flexDirection: 'column', gap: 18 }}>
        {field('name', 'Full name', { autoComplete: 'name', placeholder: 'e.g. Ngozi Okafor' })}
        {field('biz', 'Business name', { autoComplete: 'organization', placeholder: 'e.g. Ngozi Bags' })}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="lbl" htmlFor="su-type">What do you sell?</label>
          <select id="su-type" className={shown('type') ? 'field field-bad' : 'field'} value={v.type} onChange={set('type')}>
            <option value="">Choose one</option><option value="fashion">Fashion and accessories</option><option value="beauty">Beauty and hair</option><option value="food">Food and catering</option><option value="retail">General retail</option><option value="services">Services</option><option value="other">Something else</option>
          </select>
          {shown('type') && <p className="err" role="alert">{shown('type')}</p>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="lbl" htmlFor="su-phone">WhatsApp number</label>
          <div style={{ display: 'flex', gap: 10 }}><span className="field" style={{ width: 'auto', display: 'flex', alignItems: 'center', background: '#F1F7F4', fontWeight: 600 }}>+234</span>
            <input id="su-phone" className={shown('phone') ? 'field field-bad' : 'field'} inputMode="tel" autoComplete="tel-national" placeholder="803 000 0000" value={v.phone} onChange={set('phone')} /></div>
          {shown('phone') && <p className="err" role="alert">{shown('phone')}</p>}
        </div>
        {field('email', 'Email', { type: 'email', autoComplete: 'email', placeholder: 'you@example.com' })}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="lbl" htmlFor="su-pw">Password</label>
          <div style={{ position: 'relative' }}>
            <input id="su-pw" className={shown('pw') ? 'field field-bad' : 'field'} type={show ? 'text' : 'password'} autoComplete="new-password" placeholder="At least 8 characters" value={v.pw} onChange={set('pw')} style={{ paddingRight: 72 }} />
            <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} style={{ position: 'absolute', right: 6, top: 4, height: 40, background: 'none', border: 0, color: '#0B6048', fontWeight: 600, cursor: 'pointer' }}>{show ? 'Hide' : 'Show'}</button>
          </div>
          {shown('pw') && <p className="err" role="alert">{shown('pw')}</p>}
        </div>
        <label style={{ display: 'flex', gap: 12, fontSize: 15, lineHeight: 1.5, cursor: 'pointer' }}>
          <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} style={{ width: 22, height: 22, margin: 0, accentColor: '#0B7A5A' }} />
          <span>I agree to Oja's Terms of Use and Privacy Policy.</span>
        </label>
        {shown('agree') && <p className="err" role="alert">{shown('agree')}</p>}
        {err && <p className="err" role="alert" style={{ background: '#FEF3F2', padding: '10px 12px', borderRadius: 10 }}>{err}</p>}
        <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%' }}>{busy ? 'Creating account…' : 'Create free account'}</button>
      </form>
    </>}
  </AuthLayout>
}
