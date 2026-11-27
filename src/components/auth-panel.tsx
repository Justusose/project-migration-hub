import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Logo, siteCss, Check } from '@/components/public-site'

export function AuthLayout({ title, points, children, top }: { title: string; points: string[]; children: ReactNode; top: ReactNode }) {
  return <div className="oja" style={{ display: 'flex', flexWrap: 'wrap', minHeight: '100vh' }}>
    <style>{siteCss}</style>
    <aside className="dark" style={{ flex: '1 1 400px', padding: '40px 48px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 40 }}>
      <Logo light />
      <div>
        <h1 style={{ fontSize: 'clamp(32px,3.4vw,46px)', lineHeight: 1.1, fontWeight: 700, maxWidth: 440 }}>{title}</h1>
        <ul style={{ listStyle: 'none', padding: 0, margin: '30px 0 0', display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 440 }}>
          {points.map(p => <li key={p} style={{ display: 'flex', gap: 12, fontSize: 17, lineHeight: 1.5 }}><Check color="#F4B63F" />{p}</li>)}
        </ul>
      </div>
      <p style={{ fontSize: 14, color: '#B4C8BF' }}>Built for Nigerian business owners and social sellers. <Link to="/pricing" style={{ color: '#F4B63F' }}>See plans</Link></p>
    </aside>
    <main style={{ flex: '1 1 480px', padding: '32px 24px 64px', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 440 }}><p style={{ textAlign: 'right', fontSize: 15, color: '#4B5B54' }}>{top}</p>{children}</div>
    </main>
  </div>
}
