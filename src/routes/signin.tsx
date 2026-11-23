import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { supabase } from '@/integrations/supabase/client';
import { useState, type ChangeEvent, type FormEvent } from 'react';

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#fff}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.02em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C;text-decoration:underline}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:52px;padding:0 26px;border-radius:10px;font-family:inherit;font-weight:600;font-size:16px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff;text-decoration:none}\n.field{width:100%;box-sizing:border-box;min-height:48px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-family:inherit;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.linkbtn{background:transparent;border:0;padding:0 14px;cursor:pointer;font-family:inherit;font-weight:600;font-size:14px;color:#0B6048;min-height:44px}\n.textbtn{background:transparent;border:0;padding:0;cursor:pointer;font-family:inherit;font-weight:600;font-size:15px;color:#0B7A5A;min-height:44px;text-decoration:underline}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

type PageState = { open?: number; name?: string; biz?: string; type?: string; phone?: string; email?: string; pw?: string; agree?: boolean; tried?: boolean; showPw?: boolean; done?: boolean; forgot?: boolean; remember?: boolean; err?: string; busy?: boolean; resetMsg?: string };

export const Route = createFileRoute("/signin")({
  head: () => ({ meta: [{ title: "Sign in to Oja" }, { name: "description", content: "Sign in to Oja to manage your business, customers, and orders from one place." }, { property: "og:title", content: "Sign in to Oja" }, { property: "og:description", content: "Sign in to Oja to manage your business, customers, and orders from one place." }] }),
  component: Page,
});

function Page() {
  const [state, setState] = useState<PageState>({});
  const navigate = useNavigate();
  const updateState = (patch: Partial<PageState>) => setState(previous => ({ ...previous, ...patch }));
  const { done, fEmail, fPw, forgot, notDone, onRemember, pwLabel, pwType, pwWord, remember, submit, toggleForgot, togglePw } = (() => {
    const s = state;
    const v = { email: s.email || '', pw: s.pw || '' };
    const tried = !!s.tried;
    const errs: any = {};
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) errs.email = 'Enter a valid email address.';
    if (!v.pw) errs.pw = 'Enter your password.';
    const field = (key: keyof typeof v) => {
      const err = tried ? (errs[key] || '') : '';
      return {
        value: v[key],
        err,
        hasErr: err !== '',
        cls: err !== '' ? 'field field-bad' : 'field',
        invalid: err !== '' ? 'true' as const : 'false' as const,
        on: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => updateState({ [key]: e.target.value })
      };
    };
    const showPw = !!s.showPw;
    const remember = s.remember === undefined ? true : !!s.remember;
    return {
      fEmail: field('email'),
      fPw: field('pw'),
      pwType: showPw ? 'text' : 'password',
      pwWord: showPw ? 'Hide' : 'Show',
      pwLabel: showPw ? 'Hide password' : 'Show password',
      togglePw: () => updateState({ showPw: !showPw }),
      forgot: !!s.forgot,
      toggleForgot: async () => {
        if (errs.email) { updateState({ forgot: true, resetMsg: 'Enter your email above first, then tap "Forgot password?" again.' }); return; }
        const { error } = await supabase.auth.resetPasswordForEmail(v.email.trim(), { redirectTo: window.location.origin + '/reset-password' });
        updateState({ forgot: true, resetMsg: error ? error.message : 'If an account exists for ' + v.email.trim() + ', we sent a link to reset your password.' });
      },
      remember,
      onRemember: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => updateState({ remember: (e.target as HTMLInputElement).checked }),
      done: !!s.done,
      notDone: !s.done,
      submit: (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        updateState({ tried: true, err: '' });
        if (Object.keys(errs).length > 0) return;
        updateState({ busy: true });
        supabase.auth.signInWithPassword({ email: v.email.trim(), password: v.pw }).then(({ error }) => {
          if (error) { updateState({ busy: false, err: error.message === 'Invalid login credentials' ? 'That email and password do not match. Try again.' : error.message }); return; }
          navigate({ to: '/dashboard' });
        });
      }
    };
  
  })();
  return <><style>{css}</style>
<div style={{"display": "flex", "flexWrap": "wrap", "minHeight": "820px", "background": "#fff"}}>

<aside className="dark" style={{"flex": "1 1 420px", "boxSizing": "border-box", "background": "#08392C", "color": "#fff", "padding": "44px 56px", "display": "flex", "flexDirection": "column", "justifyContent": "space-between", "gap": "48px"}}>
<Link to="/" aria-label="Oja home" style={{"display": "flex", "alignItems": "center", "gap": "10px", "color": "#fff"}}>
<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "24px", "letterSpacing": "-0.02em"}}>Oja</span>
</Link>
<div>
<h1 style={{"fontSize": "clamp(34px,3.6vw,48px)", "lineHeight": "1.1", "fontWeight": "700", "color": "#fff", "maxWidth": "440px"}}>Welcome back.</h1>
<p style={{"marginTop": "18px", "fontSize": "18px", "lineHeight": "1.6", "color": "#D3E4DC", "maxWidth": "440px"}}>Pick up where your business left off. Orders, customers and follow-ups are all in one place.</p>
</div>
<p style={{"fontSize": "14px", "color": "#B4C8BF"}}>Early access. Built for Nigerian small businesses.</p>
</aside>

<main style={{"flex": "1 1 520px", "boxSizing": "border-box", "padding": "36px 24px 64px", "display": "flex", "flexDirection": "column", "alignItems": "center"}}>
<div style={{"width": "100%", "maxWidth": "460px"}}>
<p style={{"textAlign": "right", "fontSize": "15px", "color": "#4B5B54"}}>New to Oja? <Link to="/signup" style={{"fontWeight": "600"}}>Create an account</Link></p>

{notDone && <>
<div style={{"marginTop": "56px"}}>
<h2 style={{"fontSize": "34px", "lineHeight": "1.15", "fontWeight": "700"}}>Sign in to your account</h2>
<p style={{"marginTop": "10px", "fontSize": "17px", "lineHeight": "1.5", "color": "#4B5B54"}}>Enter your details to continue.</p>

<form onSubmit={submit} style={{"marginTop": "28px", "display": "flex", "flexDirection": "column", "gap": "20px"}}>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="si-email" style={{"fontWeight": "600", "fontSize": "15px"}}>Email</label>
<input id="si-email" className={fEmail.cls} type="text" inputMode="email" autoComplete="email" placeholder="you@example.com" value={fEmail.value} onChange={fEmail.on} aria-invalid={fEmail.invalid} aria-describedby="si-email-err" />
{fEmail.hasErr && <><p id="si-email-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fEmail.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<div style={{"display": "flex", "alignItems": "baseline", "justifyContent": "space-between", "gap": "12px"}}>
<label htmlFor="si-pw" style={{"fontWeight": "600", "fontSize": "15px"}}>Password</label>
<button type="button" className="textbtn" onClick={toggleForgot} style={{"fontSize": "14px"}}>Forgot password?</button>
</div>
<div style={{"display": "flex", "alignItems": "center", "position": "relative"}}>
<input id="si-pw" className={fPw.cls} type={pwType} autoComplete="current-password" placeholder="Your password" value={fPw.value} onChange={fPw.on} aria-invalid={fPw.invalid} aria-describedby="si-pw-err" style={{"paddingRight": "84px"}} />
<button type="button" className="linkbtn" onClick={togglePw} aria-label={pwLabel} style={{"position": "absolute", "right": "0", "top": "2px"}}>{pwWord}</button>
</div>
{fPw.hasErr && <><p id="si-pw-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fPw.err}</p></> }
{forgot && <><p style={{"border": "1.5px solid #CFE0D8", "background": "#F1F7F4", "borderRadius": "10px", "padding": "12px 14px", "fontSize": "14px", "lineHeight": "1.5", "color": "#33423B"}}>{state.resetMsg}</p></> }
</div>

<label htmlFor="si-remember" style={{"display": "flex", "alignItems": "center", "gap": "12px", "fontSize": "15px", "color": "#33423B", "cursor": "pointer"}}>
<input id="si-remember" type="checkbox" checked={remember} onChange={onRemember} style={{"flex": "0 0 auto", "width": "22px", "height": "22px", "margin": "0", "accentColor": "#0B7A5A"}} />
<span>Keep me signed in on this device</span>
</label>

{state.err && <p role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{state.err}</p>}
<button type="submit" disabled={!!state.busy} className="btn btn-primary" style={{"width": "100%", "marginTop": "6px"}}>{state.busy ? 'Signing in…' : 'Sign in'}</button>
</form>
</div>
</> }

{done && <>
<div style={{"marginTop": "56px"}}>
<div style={{"width": "56px", "height": "56px", "borderRadius": "50%", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>
</div>
<h2 style={{"marginTop": "22px", "fontSize": "34px", "lineHeight": "1.15", "fontWeight": "700"}}>You're signed in</h2>
<p style={{"marginTop": "12px", "fontSize": "17px", "lineHeight": "1.6", "color": "#3A4B43"}}>Your business dashboard is ready.</p>
<p style={{"marginTop": "26px", "border": "1.5px solid #E2C27A", "background": "#FFF8E6", "borderRadius": "10px", "padding": "12px 14px", "fontSize": "14px", "lineHeight": "1.5", "color": "#5E4710"}}>Preview only. No account system is connected, and nothing you entered was saved or sent.</p>
<Link to="/dashboard" className="btn btn-primary" style={{"marginTop": "26px", "width": "100%", "boxSizing": "border-box"}}>Go to dashboard</Link>
<Link to="/" style={{"display": "inline-block", "marginTop": "16px", "fontWeight": "600", "fontSize": "15px"}}>Back to home</Link>
</div>
</> }

</div>
</main>
</div>
</>;
}
