import { createFileRoute, Link } from '@tanstack/react-router';
import { supabase } from '@/integrations/supabase/client';
import { useState, type ChangeEvent, type FormEvent } from 'react';

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#fff}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.02em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C;text-decoration:underline}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:52px;padding:0 26px;border-radius:10px;font-family:inherit;font-weight:600;font-size:16px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff;text-decoration:none}\n.field{width:100%;box-sizing:border-box;min-height:48px;border:1.5px solid #7C8F86;border-radius:10px;padding:0 14px;font-family:inherit;font-size:16px;color:#0E1B16;background:#fff}\n.field:focus{border-color:#0B7A5A;outline:3px solid rgba(11,122,90,0.28);outline-offset:0}\n.field-bad{border-color:#B42318}\n.linkbtn{background:transparent;border:0;padding:0 14px;cursor:pointer;font-family:inherit;font-weight:600;font-size:14px;color:#0B6048;min-height:44px}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n";

type PageState = { open?: number; name?: string; biz?: string; type?: string; phone?: string; email?: string; pw?: string; agree?: boolean; tried?: boolean; showPw?: boolean; done?: boolean; forgot?: boolean; remember?: boolean; err?: string; busy?: boolean; confirm?: boolean };
function validate(v: any, agree: boolean) {
    const errs: any = {};
    if (!v.name.trim()) errs.name = 'Enter your full name.';
    if (!v.biz.trim()) errs.biz = 'Enter your business name.';
    if (!v.type) errs.type = 'Choose what you sell.';
    const digits = v.phone.replace(/[\s-]/g, '');
    if (!/^0?[789][01]\d{8}$/.test(digits)) errs.phone = 'Enter a valid Nigerian number, for example 803 000 0000.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) errs.email = 'Enter a valid email address.';
    if (v.pw.length < 8) errs.pw = 'Use at least 8 characters.';
    if (!agree) errs.agree = 'Please accept the terms to continue.';
    return errs;
  }
export const Route = createFileRoute("/signup")({
  head: () => ({ meta: [{ title: "Create your Oja account" }, { name: "description", content: "Create your Oja account and set up your Nigerian small business in minutes." }, { property: "og:title", content: "Create your Oja account" }, { property: "og:description", content: "Create your Oja account and set up your Nigerian small business in minutes." }] }),
  component: Page,
});

function Page() {
  const [state, setState] = useState<PageState>({});
  const updateState = (patch: Partial<PageState>) => setState(previous => ({ ...previous, ...patch }));
  const { agree, agreeErr, done, fBiz, fEmail, fName, fPhone, fPw, fType, firstName, notDone, onAgree, pwLabel, pwType, pwWord, submit, togglePw } = (() => {
    const s = state;
    const v = {
      name: s.name || '',
      biz: s.biz || '',
      type: s.type || '',
      phone: s.phone || '',
      email: s.email || '',
      pw: s.pw || ''
    };
    const agree = !!s.agree;
    const tried = !!s.tried;
    const errs = validate(v, agree);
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
    const first = v.name.trim().split(/\s+/)[0] || 'there';
    return {
      fName: field('name'),
      fBiz: field('biz'),
      fType: field('type'),
      fPhone: field('phone'),
      fEmail: field('email'),
      fPw: field('pw'),
      agree,
      agreeErr: tried && !!errs.agree,
      onAgree: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => updateState({ agree: (e.target as HTMLInputElement).checked }),
      pwType: showPw ? 'text' : 'password',
      pwWord: showPw ? 'Hide' : 'Show',
      pwLabel: showPw ? 'Hide password' : 'Show password',
      togglePw: () => updateState({ showPw: !showPw }),
      done: !!s.done,
      notDone: !s.done,
      firstName: first,
      submit: (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const ok = Object.keys(errs).length === 0;
        updateState({ tried: true, err: '' });
        if (!ok) return;
        updateState({ busy: true });
        supabase.auth.signUp({ email: v.email.trim(), password: v.pw, options: { emailRedirectTo: window.location.origin + '/dashboard', data: { full_name: v.name.trim(), business_name: v.biz.trim(), business_type: v.type, phone: v.phone.trim() } } }).then(({ data, error }) => {
          if (error) { updateState({ busy: false, err: error.message }); return; }
          updateState({ busy: false, done: true, confirm: !data.session });
        });
      }
    };
  
  })();
  return <><style>{css}</style>
<div style={{"display": "flex", "flexWrap": "wrap", "minHeight": "900px", "background": "#fff"}}>

<aside className="dark" style={{"flex": "1 1 420px", "boxSizing": "border-box", "background": "#08392C", "color": "#fff", "padding": "44px 56px", "display": "flex", "flexDirection": "column", "justifyContent": "space-between", "gap": "48px"}}>
<Link to="/" aria-label="Oja home" style={{"display": "flex", "alignItems": "center", "gap": "10px", "color": "#fff"}}>
<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "24px", "letterSpacing": "-0.02em"}}>Oja</span>
</Link>
<div>
<h1 style={{"fontSize": "clamp(34px,3.6vw,48px)", "lineHeight": "1.1", "fontWeight": "700", "color": "#fff", "maxWidth": "440px"}}>Start running your business from one place.</h1>
<p style={{"marginTop": "18px", "fontSize": "18px", "lineHeight": "1.6", "color": "#D3E4DC", "maxWidth": "440px"}}>Join early access and let Oja take care of the routine work.</p>
<div style={{"marginTop": "36px", "display": "flex", "flexDirection": "column", "gap": "18px", "maxWidth": "440px"}}>
<div style={{"display": "flex", "alignItems": "flex-start", "gap": "14px"}}>
<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#F4B63F" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{"flex": "0 0 auto", "marginTop": "1px"}}><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg>
<p style={{"fontSize": "17px", "lineHeight": "1.5", "color": "#fff"}}>A website, built and hosted for you</p>
</div>
<div style={{"display": "flex", "alignItems": "flex-start", "gap": "14px"}}>
<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#F4B63F" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{"flex": "0 0 auto", "marginTop": "1px"}}><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg>
<p style={{"fontSize": "17px", "lineHeight": "1.5", "color": "#fff"}}>Orders, payments and customers in one list</p>
</div>
<div style={{"display": "flex", "alignItems": "flex-start", "gap": "14px"}}>
<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#F4B63F" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{"flex": "0 0 auto", "marginTop": "1px"}}><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg>
<p style={{"fontSize": "17px", "lineHeight": "1.5", "color": "#fff"}}>Follow-ups drafted for you. You approve with a tap.</p>
</div>
</div>
</div>
<p style={{"fontSize": "14px", "color": "#B4C8BF"}}>Early access. Built for Nigerian small businesses.</p>
</aside>

<main style={{"flex": "1 1 520px", "boxSizing": "border-box", "padding": "36px 24px 64px", "display": "flex", "flexDirection": "column", "alignItems": "center"}}>
<div style={{"width": "100%", "maxWidth": "460px"}}>
<p style={{"textAlign": "right", "fontSize": "15px", "color": "#4B5B54"}}>Already have an account? <Link to="/signin" style={{"fontWeight": "600"}}>Sign in</Link></p>

{notDone && <>
<div style={{"marginTop": "36px"}}>
<h2 style={{"fontSize": "34px", "lineHeight": "1.15", "fontWeight": "700"}}>Create your account</h2>
<p style={{"marginTop": "10px", "fontSize": "17px", "lineHeight": "1.5", "color": "#4B5B54"}}>It takes about a minute.</p>

<form onSubmit={submit} style={{"marginTop": "28px", "display": "flex", "flexDirection": "column", "gap": "20px"}}>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-name" style={{"fontWeight": "600", "fontSize": "15px"}}>Full name</label>
<input id="su-name" className={fName.cls} type="text" autoComplete="name" placeholder="e.g. Ngozi Okafor" value={fName.value} onChange={fName.on} aria-invalid={fName.invalid} aria-describedby="su-name-err" />
{fName.hasErr && <><p id="su-name-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fName.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-biz" style={{"fontWeight": "600", "fontSize": "15px"}}>Business name</label>
<input id="su-biz" className={fBiz.cls} type="text" autoComplete="organization" placeholder="e.g. Ngozi Bags" value={fBiz.value} onChange={fBiz.on} aria-invalid={fBiz.invalid} aria-describedby="su-biz-err" />
{fBiz.hasErr && <><p id="su-biz-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fBiz.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-type" style={{"fontWeight": "600", "fontSize": "15px"}}>What do you sell?</label>
<select id="su-type" className={fType.cls} value={fType.value} onChange={fType.on} aria-invalid={fType.invalid} aria-describedby="su-type-err">
<option value="">Choose one</option>
<option value="fashion">Fashion and accessories</option>
<option value="beauty">Beauty and hair</option>
<option value="food">Food and catering</option>
<option value="retail">General retail</option>
<option value="services">Services</option>
<option value="other">Something else</option>
</select>
{fType.hasErr && <><p id="su-type-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fType.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-phone" style={{"fontWeight": "600", "fontSize": "15px"}}>WhatsApp number</label>
<div style={{"display": "flex", "gap": "10px"}}>
<div style={{"flex": "0 0 auto", "boxSizing": "border-box", "minHeight": "48px", "padding": "0 14px", "display": "flex", "alignItems": "center", "border": "1.5px solid #7C8F86", "borderRadius": "10px", "background": "#F1F7F4", "fontWeight": "600", "fontSize": "16px", "color": "#33423B"}}>+234</div>
<input id="su-phone" className={fPhone.cls} type="text" inputMode="tel" autoComplete="tel-national" placeholder="803 000 0000" value={fPhone.value} onChange={fPhone.on} aria-invalid={fPhone.invalid} aria-describedby="su-phone-err" style={{"flex": "1 1 auto", "minWidth": "0"}} />
</div>
{fPhone.hasErr && <><p id="su-phone-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fPhone.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-email" style={{"fontWeight": "600", "fontSize": "15px"}}>Email</label>
<input id="su-email" className={fEmail.cls} type="text" inputMode="email" autoComplete="email" placeholder="you@example.com" value={fEmail.value} onChange={fEmail.on} aria-invalid={fEmail.invalid} aria-describedby="su-email-err" />
{fEmail.hasErr && <><p id="su-email-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fEmail.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-pw" style={{"fontWeight": "600", "fontSize": "15px"}}>Password</label>
<div style={{"display": "flex", "alignItems": "center", "gap": "0", "position": "relative"}}>
<input id="su-pw" className={fPw.cls} type={pwType} autoComplete="new-password" placeholder="At least 8 characters" value={fPw.value} onChange={fPw.on} aria-invalid={fPw.invalid} aria-describedby="su-pw-err" style={{"paddingRight": "84px"}} />
<button type="button" className="linkbtn" onClick={togglePw} aria-label={pwLabel} style={{"position": "absolute", "right": "0", "top": "2px"}}>{pwWord}</button>
</div>
{fPw.hasErr && <><p id="su-pw-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{fPw.err}</p></> }
</div>

<div style={{"display": "flex", "flexDirection": "column", "gap": "8px"}}>
<label htmlFor="su-agree" style={{"display": "flex", "alignItems": "flex-start", "gap": "12px", "fontSize": "15px", "lineHeight": "1.5", "color": "#33423B", "cursor": "pointer"}}>
<input id="su-agree" type="checkbox" checked={agree} onChange={onAgree} aria-describedby="su-agree-err" style={{"flex": "0 0 auto", "width": "22px", "height": "22px", "margin": "0", "accentColor": "#0B7A5A"}} />
<span>I agree to Oja's Terms of Use and Privacy Policy.</span>
</label>
{agreeErr && <><p id="su-agree-err" role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>Please accept the terms to continue.</p></> }
</div>

{state.err && <p role="alert" style={{"fontSize": "14px", "color": "#B42318"}}>{state.err}</p>}
<button type="submit" disabled={!!state.busy} className="btn btn-primary" style={{"width": "100%", "marginTop": "6px"}}>{state.busy ? 'Creating account…' : 'Create account'}</button>
</form>
</div>
</> }

{done && <>
<div style={{"marginTop": "56px", "textAlign": "left"}}>
<div style={{"width": "56px", "height": "56px", "borderRadius": "50%", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>
</div>
<h2 style={{"marginTop": "22px", "fontSize": "34px", "lineHeight": "1.15", "fontWeight": "700"}}>Welcome, {firstName}!</h2>
<p style={{"marginTop": "12px", "fontSize": "17px", "lineHeight": "1.6", "color": "#3A4B43"}}>Your Oja account is ready. Here is what happens next:</p>
<ol style={{"margin": "22px 0 0", "paddingLeft": "22px", "display": "flex", "flexDirection": "column", "gap": "12px", "fontSize": "17px", "lineHeight": "1.5", "color": "#0E1B16"}}>
<li>Tell Oja about your business</li>
<li>Connect WhatsApp and Instagram</li>
<li>Review your website draft and go live</li>
</ol>
<p style={{"marginTop": "26px", "border": "1.5px solid #E2C27A", "background": "#FFF8E6", "borderRadius": "10px", "padding": "12px 14px", "fontSize": "14px", "lineHeight": "1.5", "color": "#5E4710"}}>{state.confirm ? 'We sent a confirmation link to ' + fEmail.value + '. Open it to activate your account, then sign in.' : 'Your account is active.'}</p>
<Link to="/dashboard" className="btn btn-primary" style={{"marginTop": "26px", "width": "100%", "boxSizing": "border-box"}}>Go to dashboard</Link>
<Link to="/" style={{"display": "inline-block", "marginTop": "16px", "fontWeight": "600", "fontSize": "15px"}}>Back to home</Link>
</div>
</> }

</div>
</main>
</div>
</>;
}
