import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from '@/integrations/supabase/client'
import { AuthLayout } from '@/components/auth-panel'

function safe(raw?: unknown): string {
  if (typeof raw !== 'string') return '/dashboard'
  const t = raw.trim()
  return !t.startsWith('/') || t.startsWith('//') || t.includes('\\') ? '/dashboard' : t
}
const DESC = 'Sign in to Oja to manage your chats, orders, payments and customers from one place.'

export const Route = createFileRoute('/signin')({
  validateSearch: (s: Record<string, unknown>): { redirect?: string } => typeof s['redirect'] === 'string' && s['redirect'].trim() ? { redirect: s['redirect'] } : {},
  head: () => ({ meta: [{ title: 'Sign in to Oja' }, { name: 'description', content: DESC }, { property: 'og:title', content: 'Sign in to Oja' }, { property: 'og:description', content: DESC }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }] }),
  component: SignIn,
})

function SignIn() {
  const navigate = useNavigate()
  const target = safe(Route.useSearch().redirect)
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [show, setShow] = useState(false)
  const [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [info, setInfo] = useState('')
  useEffect(() => { let a = true; supabase.auth.getUser().then(({ data }) => { if (a && data.user) void navigate({ to: target, replace: true }) }); return () => { a = false } }, [navigate, target])
  const e = email.trim(), okE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
  const eErr = tried && !okE ? 'Enter a valid email address.' : '', pErr = tried && !pw ? 'Enter your password.' : ''

  async function submit(ev: FormEvent) {
    ev.preventDefault(); setTried(true); setErr(''); setInfo('')
    if (!okE || !pw) return
    setBusy(true)
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: e, password: pw })
      if (error || !data.session) {
        const m = error?.message?.toLowerCase() ?? ''
        setErr(m.includes('not confirmed') ? 'Check your inbox and confirm your email address before signing in.' : m.includes('rate') ? 'Too many attempts. Please wait a minute and try again.' : 'That email and password do not match. Check your details and try again.')
        return
      }
      void navigate({ to: target, replace: true })
    } catch { setErr('Unable to sign in right now. Check your connection and try again.') } finally { setBusy(false) }
  }
  async function forgot() {
    setErr('')
    if (!okE) { setTried(true); setInfo('Enter your account email above first, then tap Forgot password again.'); return }
    const { error } = await supabase.auth.resetPasswordForEmail(e, { redirectTo: `${window.location.origin}/reset-password` })
    setInfo(error ? error.message : `If an Oja account exists for ${e}, a reset link is on its way.`)
  }

  return <AuthLayout title="Welcome back. Your orders are waiting." points={['See who has paid, without opening your bank app', 'Approve replies and follow-ups in one tap', 'Every WhatsApp and Instagram chat in one inbox']} top={<>New to Oja? <Link to="/signup" style={{ fontWeight: 600 }}>Create a free account</Link></>}>
    <h2 style={{ marginTop: 40, fontSize: 34, fontWeight: 700 }}>Sign in</h2>
    <p className="lead" style={{ marginTop: 8, fontSize: 17 }}>Pick up where you left off.</p>
    <form onSubmit={submit} noValidate style={{ marginTop: 28, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label className="lbl" htmlFor="si-email">Email</label>
        <input id="si-email" className={eErr ? 'field field-bad' : 'field'} type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={x => setEmail(x.target.value)} aria-invalid={!!eErr} />
        {eErr && <p className="err" role="alert">{eErr}</p>}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between' }}><label className="lbl" htmlFor="si-pw">Password</label><button type="button" onClick={forgot} style={{ background: 'none', border: 0, color: '#0B6048', fontWeight: 600, cursor: 'pointer', fontSize: 14 }}>Forgot password?</button></div>
        <div style={{ position: 'relative' }}>
          <input id="si-pw" className={pErr ? 'field field-bad' : 'field'} type={show ? 'text' : 'password'} autoComplete="current-password" value={pw} onChange={x => setPw(x.target.value)} aria-invalid={!!pErr} style={{ paddingRight: 72 }} />
          <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} style={{ position: 'absolute', right: 6, top: 4, height: 40, background: 'none', border: 0, color: '#0B6048', fontWeight: 600, cursor: 'pointer' }}>{show ? 'Hide' : 'Show'}</button>
        </div>
        {pErr && <p className="err" role="alert">{pErr}</p>}
      </div>
      {err && <p className="err" role="alert" style={{ background: '#FEF3F2', padding: '10px 12px', borderRadius: 10 }}>{err}</p>}
      {info && <p role="status" style={{ background: '#E5F2EC', padding: '10px 12px', borderRadius: 10, fontSize: 14 }}>{info}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy} style={{ width: '100%' }}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </AuthLayout>
}
