import { createFileRoute, Link } from '@tanstack/react-router';
import { Fragment, useState } from 'react';

const css = "\nbody{margin:0;font-family:'Inter',system-ui,sans-serif;color:#0E1B16;background:#fff}\nh1,h2,h3{font-family:'Space Grotesk','Inter',system-ui,sans-serif;margin:0;letter-spacing:-0.02em}\np{margin:0}\na{color:#0B7A5A;text-decoration:none}\na:hover{color:#08392C}\n.btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-height:52px;padding:0 26px;border-radius:10px;font-family:inherit;font-weight:600;font-size:16px;cursor:pointer;border:0;text-decoration:none}\n.btn-primary{background:#0B7A5A;color:#fff}\n.btn-primary:hover{background:#08614A;color:#fff}\n.btn-ghost{background:#fff;color:#0E1B16;border:1.5px solid #B7C6BE}\n.btn-ghost:hover{background:#EEF5F1;color:#0E1B16}\n.btn-light{background:#fff;color:#08392C}\n.btn-light:hover{background:#E8F4EF;color:#08392C}\n.navlinks a{color:#33423B;font-weight:500}\n.navlinks a:hover{color:#0B7A5A}\n.footlink{color:#C4D2CB}\n.footlink:hover{color:#fff}\n.faqbtn{width:100%;display:flex;align-items:center;justify-content:space-between;gap:16px;text-align:left;background:transparent;border:0;padding:22px 0;cursor:pointer;font-family:'Space Grotesk','Inter',system-ui,sans-serif;font-weight:500;font-size:19px;color:#0E1B16}\n:focus-visible{outline:3px solid #0B7A5A;outline-offset:3px}\n.dark :focus-visible{outline-color:#F4B63F}\n@media (max-width:820px){.navlinks{display:none}}\n";

type PageState = { open?: number; name?: string; biz?: string; type?: string; phone?: string; email?: string; pw?: string; agree?: boolean; tried?: boolean; showPw?: boolean; done?: boolean; forgot?: boolean; remember?: boolean };

export const Route = createFileRoute("/")({
  head: () => ({ meta: [{ title: "Oja: run your business from one chat" }, { name: "description", content: "Run your whole business from one chat. Oja builds your website, answers customers, and tracks every order." }, { property: "og:title", content: "Oja: run your business from one chat" }, { property: "og:description", content: "Run your whole business from one chat. Oja builds your website, answers customers, and tracks every order." }] }),
  component: Page,
});

function Page() {
  const [state, setState] = useState<PageState>({});
  const updateState = (patch: Partial<PageState>) => setState(previous => ({ ...previous, ...patch }));
  const { faqs } = (() => {
    const open = state.open ?? 0;
    const items = [
      { q: 'Do I need to know how to code or design?', a: 'No. You describe your business in plain language and Oja builds your website and sets up your shop. When you want a change, you just ask for it.' },
      { q: 'Will it work with my WhatsApp and Instagram?', a: 'Yes. Oja connects to business accounts through the official tools those apps provide. If you use a personal account today, we will help you switch to a business one.' },
      { q: 'Can Oja message my customers without asking me?', a: 'Not unless you allow it. Anything involving money or customer messages waits for your approval at first, and you decide how much to hand over as you build trust.' },
      { q: 'How much does it cost?', a: 'We are finalising pricing for small businesses. Create an account to be the first to hear when it is announced.' },
      { q: 'Is my customers’ information safe?', a: 'You choose which channels to connect and can disconnect any of them at any time. Oja asks only for the permissions it needs to do the job.' }
    ];
    const faqs = items.map((it, i) => ({
      q: it.q,
      a: it.a,
      open: open === i,
      closed: open !== i,
      expanded: open === i ? 'true' as const : 'false' as const,
      toggle: () => updateState({ open: open === i ? -1 : i })
    }));
    return { faqs };
  
  })();
  return <><style>{css}</style>
<div style={{"width": "100%", "background": "#fff", "color": "#0E1B16"}}>

<div style={{"background": "#08392C", "color": "#fff", "fontSize": "14px", "lineHeight": "1.5", "padding": "10px 24px", "textAlign": "center"}}>Early access for Nigerian sellers is open. <Link to="/signup" style={{"color": "#F4B63F", "fontWeight": "600", "textDecoration": "underline"}}>Create your account</Link></div>

<header style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "18px 24px", "display": "flex", "alignItems": "center", "justifyContent": "space-between", "gap": "16px", "flexWrap": "wrap"}}>
<Link to="/" aria-label="Oja home" style={{"display": "flex", "alignItems": "center", "gap": "10px", "color": "#0E1B16"}}>
<svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "24px", "letterSpacing": "-0.02em"}}>Oja</span>
</Link>
<nav className="navlinks" aria-label="Main" style={{"display": "flex", "gap": "32px", "fontSize": "15px"}}>
<a href="#how">How it works</a>
<a href="#features">Features</a>
<a href="#day">A day with Oja</a>
<a href="#faq">FAQ</a>
</nav>
<div style={{"display": "flex", "alignItems": "center", "gap": "12px"}}>
<Link to="/signin" className="btn btn-ghost" style={{"minHeight": "44px", "padding": "0 18px", "fontSize": "15px"}}>Sign in</Link>
<Link to="/signup" className="btn btn-primary" style={{"minHeight": "44px", "padding": "0 18px", "fontSize": "15px"}}>Create account</Link>
</div>
</header>

<section style={{"background": "#F1F7F4"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "72px 24px 80px", "display": "flex", "flexWrap": "wrap", "alignItems": "center", "gap": "56px"}}>
<div style={{"flex": "1 1 480px", "minWidth": "0"}}>
<p style={{"display": "inline-block", "background": "#fff", "border": "1px solid #CFE0D8", "borderRadius": "999px", "padding": "6px 14px", "fontSize": "14px", "fontWeight": "600", "color": "#0B6048", "marginBottom": "24px"}}>Built for Nigerian small businesses</p>
<h1 style={{"fontSize": "clamp(40px,5.4vw,66px)", "lineHeight": "1.04", "fontWeight": "700", "color": "#0E1B16"}}>Run your whole business from one chat.</h1>
<p style={{"marginTop": "24px", "fontSize": "19px", "lineHeight": "1.6", "color": "#3A4B43", "maxWidth": "560px"}}>Oja builds your website, answers your customers, tracks every order and tells you what to do next. No more jumping between WhatsApp, Instagram, bank alerts and a notebook.</p>
<div style={{"marginTop": "36px", "display": "flex", "flexWrap": "wrap", "gap": "14px"}}>
<Link to="/signup" className="btn btn-primary">Create your account</Link>
<a href="#how" className="btn btn-ghost">See how it works</a>
</div>
<p style={{"marginTop": "22px", "fontSize": "15px", "lineHeight": "1.5", "color": "#4B5B54"}}>No coding. No design skills. Works with the WhatsApp and Instagram you already use.</p>
</div>

<div style={{"flex": "0 1 380px", "display": "flex", "flexDirection": "column", "alignItems": "center", "gap": "14px", "margin": "0 auto"}}>
<div style={{"width": "320px", "maxWidth": "100%", "boxSizing": "border-box", "background": "#0E1B16", "borderRadius": "40px", "padding": "12px"}}>
<div style={{"background": "#fff", "borderRadius": "30px", "overflow": "hidden"}}>
<div style={{"background": "#0B7A5A", "color": "#fff", "padding": "18px 18px 16px", "display": "flex", "alignItems": "center", "gap": "12px"}}>
<div style={{"width": "38px", "height": "38px", "borderRadius": "50%", "background": "#fff", "color": "#0B7A5A", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "18px"}}>O</div>
<div>
<p style={{"fontWeight": "600", "fontSize": "16px", "lineHeight": "1.2"}}>Oja assistant</p>
<p style={{"fontSize": "13px", "lineHeight": "1.3", "color": "#D5EBE2"}}>Handling your orders</p>
</div>
</div>
<div style={{"padding": "18px 14px 20px", "display": "flex", "flexDirection": "column", "gap": "12px", "background": "#fff"}}>
<p style={{"fontSize": "12px", "color": "#5A6A63", "textAlign": "center"}}>Tolu · from your Instagram</p>
<div style={{"alignSelf": "flex-start", "maxWidth": "82%", "background": "#EEF2F0", "color": "#0E1B16", "borderRadius": "16px 16px 16px 4px", "padding": "10px 14px", "fontSize": "15px", "lineHeight": "1.45"}}>Hi! Is the green tote still available?</div>
<div style={{"alignSelf": "flex-end", "maxWidth": "84%", "background": "#0B7A5A", "color": "#fff", "borderRadius": "16px 16px 4px 16px", "padding": "10px 14px", "fontSize": "15px", "lineHeight": "1.45"}}>Yes, it's ₦18,500. Should I send you a payment link?</div>
<div style={{"alignSelf": "flex-start", "maxWidth": "60%", "background": "#EEF2F0", "color": "#0E1B16", "borderRadius": "16px 16px 16px 4px", "padding": "10px 14px", "fontSize": "15px", "lineHeight": "1.45"}}>Yes please!</div>
<div style={{"marginTop": "6px", "border": "1.5px solid #CFE0D8", "borderRadius": "14px", "padding": "14px", "background": "#F6FBF8"}}>
<div style={{"display": "flex", "alignItems": "center", "gap": "8px", "color": "#0B6048", "fontWeight": "600", "fontSize": "14px"}}>
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0B6048" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg>
Payment received
</div>
<p style={{"marginTop": "6px", "fontSize": "15px", "lineHeight": "1.45", "color": "#0E1B16"}}>₦18,500 matched to order #1042. Receipt sent to Tolu.</p>
</div>
</div>
</div>
</div>
<p style={{"fontSize": "13px", "color": "#4B5B54"}}>A sample conversation, shown for illustration</p>
</div>
</div>
</section>

<section style={{"background": "#fff"}}>
<div style={{"maxWidth": "1000px", "margin": "0 auto", "padding": "88px 24px 72px", "textAlign": "center"}}>
<h2 style={{"fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700"}}>Your business shouldn't live in six places.</h2>
<p style={{"margin": "18px auto 0", "fontSize": "18px", "lineHeight": "1.6", "color": "#3A4B43", "maxWidth": "640px"}}>Orders in one app, payments in another, customers in a notebook. Every switch costs you time, and something always gets lost.</p>
<div style={{"marginTop": "40px", "display": "flex", "flexWrap": "wrap", "justifyContent": "center", "gap": "12px"}}>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>WhatsApp orders</span>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>Instagram messages</span>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>Bank transfer alerts</span>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>A paper notebook</span>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>An outdated website</span>
<span style={{"border": "1.5px solid #B7C6BE", "borderRadius": "999px", "padding": "10px 18px", "fontSize": "15px", "color": "#33423B"}}>Customers in your head</span>
</div>
<div style={{"margin": "28px auto 0", "display": "flex", "justifyContent": "center"}} aria-hidden="true">
<svg width="28" height="40" viewBox="0 0 28 40" fill="none" stroke="#0B7A5A" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4v30M6 26l8 8 8-8"></path></svg>
</div>
<div style={{"margin": "12px auto 0", "maxWidth": "560px", "background": "#0B7A5A", "color": "#fff", "borderRadius": "16px", "padding": "22px 26px"}}>
<p style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "26px", "letterSpacing": "-0.02em"}}>One place that runs it all.</p>
<p style={{"marginTop": "6px", "fontSize": "16px", "lineHeight": "1.5", "color": "#DDF0E8"}}>Chat with Oja the way you chat with a friend. It does the rest.</p>
</div>
</div>
</section>

<section id="how" style={{"background": "#F1F7F4"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "88px 24px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048", "letterSpacing": "0.06em", "textTransform": "uppercase"}}>How it works</p>
<h2 style={{"marginTop": "12px", "fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700", "maxWidth": "640px"}}>Set up in minutes. Then let it run.</h2>
<div style={{"marginTop": "48px", "display": "flex", "flexWrap": "wrap", "gap": "24px"}}>
<div style={{"flex": "1 1 320px", "background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "32px"}}>
<div style={{"width": "44px", "height": "44px", "borderRadius": "50%", "background": "#0B7A5A", "color": "#fff", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "20px"}}>1</div>
<h3 style={{"marginTop": "22px", "fontSize": "23px", "fontWeight": "700"}}>Describe your business</h3>
<p style={{"marginTop": "10px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Tell Oja what you sell in your own words. It builds your website, adds your products and prices in naira, and goes live on your own domain.</p>
</div>
<div style={{"flex": "1 1 320px", "background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "32px"}}>
<div style={{"width": "44px", "height": "44px", "borderRadius": "50%", "background": "#0B7A5A", "color": "#fff", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "20px"}}>2</div>
<h3 style={{"marginTop": "22px", "fontSize": "23px", "fontWeight": "700"}}>Connect your channels</h3>
<p style={{"marginTop": "10px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Link your WhatsApp Business and Instagram so customer messages, orders and payments all land in one place.</p>
</div>
<div style={{"flex": "1 1 320px", "background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "32px"}}>
<div style={{"width": "44px", "height": "44px", "borderRadius": "50%", "background": "#0B7A5A", "color": "#fff", "display": "flex", "alignItems": "center", "justifyContent": "center", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "20px"}}>3</div>
<h3 style={{"marginTop": "22px", "fontSize": "23px", "fontWeight": "700"}}>Approve and grow</h3>
<p style={{"marginTop": "10px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Oja handles the routine work and asks you to approve what matters. You spend minutes a day, not hours.</p>
</div>
</div>
</div>
</section>

<section id="features" style={{"background": "#fff"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "88px 24px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048", "letterSpacing": "0.06em", "textTransform": "uppercase"}}>What you get</p>
<h2 style={{"marginTop": "12px", "fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700", "maxWidth": "700px"}}>Everything your business needs, without the juggling.</h2>
<div style={{"marginTop": "48px", "display": "flex", "flexWrap": "wrap", "gap": "24px"}}>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>A website that builds itself</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Built from one conversation, hosted for you, and updated by chat. Change a price or add a sale page in minutes.</p>
</div>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 13l2.2-7h11.6L20 13v6H4z"></path><path d="M4 13h4.5l1 2h5l1-2H20"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>Every order in one list</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Orders from your site, WhatsApp and Instagram arrive together, with details confirmed and delivery sorted.</p>
</div>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M8 12.5l2.7 2.7L16 9.5"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>Payments matched for you</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>See who has paid and who hasn't. Receipts go out automatically, and unpaid orders get a polite nudge.</p>
</div>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.2"></circle><path d="M3.5 19c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5"></path><circle cx="17" cy="9.5" r="2.5"></circle><path d="M16.5 14.2c2.4.1 3.8 1.6 4.3 4.3"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>Customer records that write themselves</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Every order and conversation adds to a customer profile. You never type anyone in twice.</p>
</div>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"></path><path d="M8 9.5h8M8 12.5h5"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>Follow-ups that bring people back</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>Oja drafts the message for a customer who is due a reorder. You approve it with one tap.</p>
</div>

<div style={{"flex": "1 1 340px", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "30px"}}>
<div style={{"width": "48px", "height": "48px", "borderRadius": "12px", "background": "#E5F2EC", "display": "flex", "alignItems": "center", "justifyContent": "center"}}>
<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 20V11M12 20V5M19 20v-7"></path></svg>
</div>
<h3 style={{"marginTop": "20px", "fontSize": "21px", "fontWeight": "700"}}>A weekly brief in plain words</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#3A4B43"}}>What sold, who hasn't paid, who to contact next. Advice based on your own business, not generic tips.</p>
</div>

<div style={{"flex": "1 1 100%", "background": "#0B7A5A", "color": "#fff", "borderRadius": "16px", "padding": "34px 34px", "display": "flex", "flexWrap": "wrap", "alignItems": "center", "justifyContent": "space-between", "gap": "24px"}}>
<div style={{"flex": "1 1 420px", "minWidth": "0"}}>
<h3 style={{"fontSize": "26px", "fontWeight": "700", "color": "#fff"}}>Need something custom? Just describe it.</h3>
<p style={{"marginTop": "8px", "fontSize": "17px", "lineHeight": "1.6", "color": "#DDF0E8"}}>A size guide, a booking form, a December sale page. Tell Oja what you want and it builds it into your site.</p>
</div>
<Link to="/signup" className="btn btn-light" style={{"flex": "0 0 auto"}}>Try it now</Link>
</div>

</div>
</div>
</section>

<section id="day" style={{"background": "#F1F7F4"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "88px 24px", "display": "flex", "flexWrap": "wrap", "gap": "56px"}}>
<div style={{"flex": "1 1 340px", "minWidth": "0"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#0B6048", "letterSpacing": "0.06em", "textTransform": "uppercase"}}>A day with Oja</p>
<h2 style={{"marginTop": "12px", "fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700"}}>You run the business. Oja runs the routine.</h2>
<p style={{"marginTop": "18px", "fontSize": "17px", "lineHeight": "1.6", "color": "#3A4B43"}}>A few minutes in the morning and a few in the evening is all it takes. Oja works the rest of the day, even while you sleep.</p>
</div>
<div style={{"flex": "1.4 1 480px", "minWidth": "0", "display": "flex", "flexDirection": "column", "gap": "16px"}}>
<div style={{"background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "22px 24px", "display": "flex", "flexWrap": "wrap", "gap": "12px 22px", "alignItems": "baseline"}}>
<p style={{"flex": "0 0 130px", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "18px", "color": "#0B6048"}}>Overnight</p>
<p style={{"flex": "1 1 280px", "fontSize": "16px", "lineHeight": "1.6", "color": "#33423B"}}>A customer orders from your site at 11 p.m. Oja confirms the details and sends a payment link.</p>
</div>
<div style={{"background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "22px 24px", "display": "flex", "flexWrap": "wrap", "gap": "12px 22px", "alignItems": "baseline"}}>
<p style={{"flex": "0 0 130px", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "18px", "color": "#0B6048"}}>Morning</p>
<p style={{"flex": "1 1 280px", "fontSize": "16px", "lineHeight": "1.6", "color": "#33423B"}}>You open one list: payments matched, deliveries to book, follow-ups drafted. Approve each with a tap.</p>
</div>
<div style={{"background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "22px 24px", "display": "flex", "flexWrap": "wrap", "gap": "12px 22px", "alignItems": "baseline"}}>
<p style={{"flex": "0 0 130px", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "18px", "color": "#0B6048"}}>Through the day</p>
<p style={{"flex": "1 1 280px", "fontSize": "16px", "lineHeight": "1.6", "color": "#33423B"}}>Oja answers common questions, updates order status and adds every customer to your records.</p>
</div>
<div style={{"background": "#fff", "border": "1px solid #D5E3DC", "borderRadius": "16px", "padding": "22px 24px", "display": "flex", "flexWrap": "wrap", "gap": "12px 22px", "alignItems": "baseline"}}>
<p style={{"flex": "0 0 130px", "fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "18px", "color": "#0B6048"}}>Every week</p>
<p style={{"flex": "1 1 280px", "fontSize": "16px", "lineHeight": "1.6", "color": "#33423B"}}>A short brief shows what sold, who hasn't paid and who to follow up with next.</p>
</div>
</div>
</div>
</section>

<section className="dark" style={{"background": "#08392C", "color": "#fff"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "88px 24px"}}>
<p style={{"fontSize": "14px", "fontWeight": "600", "color": "#F4B63F", "letterSpacing": "0.06em", "textTransform": "uppercase"}}>Made for Nigeria</p>
<h2 style={{"marginTop": "12px", "fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700", "maxWidth": "720px", "color": "#fff"}}>Designed around how Nigerian businesses actually work.</h2>
<div style={{"marginTop": "48px", "display": "flex", "flexWrap": "wrap", "gap": "20px"}}>
<div style={{"flex": "1 1 250px", "border": "1px solid rgba(255,255,255,0.28)", "borderRadius": "16px", "padding": "26px"}}>
<h3 style={{"fontSize": "20px", "fontWeight": "700", "color": "#fff"}}>Prices in naira</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#D3E4DC"}}>Quote, invoice and track everything in ₦.</p>
</div>
<div style={{"flex": "1 1 250px", "border": "1px solid rgba(255,255,255,0.28)", "borderRadius": "16px", "padding": "26px"}}>
<h3 style={{"fontSize": "20px", "fontWeight": "700", "color": "#fff"}}>Phone first</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#D3E4DC"}}>Run it all from your phone. No laptop or office needed.</p>
</div>
<div style={{"flex": "1 1 250px", "border": "1px solid rgba(255,255,255,0.28)", "borderRadius": "16px", "padding": "26px"}}>
<h3 style={{"fontSize": "20px", "fontWeight": "700", "color": "#fff"}}>WhatsApp native</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#D3E4DC"}}>Meet customers where they already talk to you.</p>
</div>
<div style={{"flex": "1 1 250px", "border": "1px solid rgba(255,255,255,0.28)", "borderRadius": "16px", "padding": "26px"}}>
<h3 style={{"fontSize": "20px", "fontWeight": "700", "color": "#fff"}}>You stay in control</h3>
<p style={{"marginTop": "8px", "fontSize": "16px", "lineHeight": "1.6", "color": "#D3E4DC"}}>Anything involving money or customer messages waits for your approval.</p>
</div>
</div>
</div>
</section>

<section id="faq" style={{"background": "#fff"}}>
<div style={{"maxWidth": "820px", "margin": "0 auto", "padding": "88px 24px"}}>
<h2 style={{"fontSize": "clamp(30px,3.6vw,44px)", "lineHeight": "1.15", "fontWeight": "700", "textAlign": "center"}}>Questions, answered</h2>
<div style={{"marginTop": "40px", "borderTop": "1px solid #D5E3DC"}}>
{faqs.map((f, index) => <Fragment key={index}>
<div style={{"borderBottom": "1px solid #D5E3DC"}}>
<button className="faqbtn" type="button" aria-expanded={f.expanded} onClick={f.toggle}>
<span>{f.q}</span>
<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0B7A5A" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14"></path>{f.closed && <><path d="M12 5v14"></path></> }</svg>
</button>
{f.open && <>
<p style={{"padding": "0 0 24px", "fontSize": "17px", "lineHeight": "1.65", "color": "#3A4B43", "maxWidth": "700px"}}>{f.a}</p>
</> }
</div>
</Fragment>)}
</div>
</div>
</section>

<section className="dark" style={{"background": "#0B7A5A", "color": "#fff"}}>
<div style={{"maxWidth": "900px", "margin": "0 auto", "padding": "84px 24px", "textAlign": "center"}}>
<h2 style={{"fontSize": "clamp(32px,4vw,50px)", "lineHeight": "1.12", "fontWeight": "700", "color": "#fff"}}>Ready to stop juggling apps?</h2>
<p style={{"margin": "18px auto 0", "fontSize": "19px", "lineHeight": "1.6", "color": "#E3F3EC", "maxWidth": "560px"}}>Create your account and let Oja take the busywork off your plate.</p>
<div style={{"marginTop": "34px", "display": "flex", "flexWrap": "wrap", "justifyContent": "center", "alignItems": "center", "gap": "14px 28px"}}>
<Link to="/signup" className="btn btn-light">Create your account</Link>
<Link to="/signin" style={{"color": "#fff", "fontWeight": "600", "fontSize": "16px", "textDecoration": "underline"}}>I already have an account</Link>
</div>
</div>
</section>

<footer className="dark" style={{"background": "#0E1B16", "color": "#C4D2CB"}}>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "56px 24px 40px", "display": "flex", "flexWrap": "wrap", "gap": "40px", "justifyContent": "space-between"}}>
<div style={{"flex": "1 1 280px", "minWidth": "0"}}>
<div style={{"display": "flex", "alignItems": "center", "gap": "10px"}}>
<svg width="30" height="30" viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="9" fill="#0B7A5A"></rect><circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3"></circle><circle cx="25" cy="9" r="3" fill="#F4B63F"></circle></svg>
<span style={{"fontFamily": "'Space Grotesk',system-ui,sans-serif", "fontWeight": "700", "fontSize": "22px", "color": "#fff"}}>Oja</span>
</div>
<p style={{"marginTop": "14px", "fontSize": "15px", "lineHeight": "1.6", "maxWidth": "320px"}}>Run your whole business from one chat. Built for Nigerian small businesses.</p>
</div>
<div style={{"display": "flex", "flexWrap": "wrap", "gap": "48px"}}>
<div style={{"display": "flex", "flexDirection": "column", "gap": "12px", "fontSize": "15px"}}>
<p style={{"fontWeight": "600", "color": "#fff"}}>Product</p>
<a className="footlink" href="#how">How it works</a>
<a className="footlink" href="#features">Features</a>
<a className="footlink" href="#faq">FAQ</a>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "12px", "fontSize": "15px"}}>
<p style={{"fontWeight": "600", "color": "#fff"}}>Account</p>
<Link className="footlink" to="/signup">Create account</Link>
<Link className="footlink" to="/signin">Sign in</Link>
</div>
<div style={{"display": "flex", "flexDirection": "column", "gap": "12px", "fontSize": "15px"}}>
<p style={{"fontWeight": "600", "color": "#fff"}}>Company</p>
<span>[YOUR CONTACT EMAIL]</span>
<span>[PRIVACY POLICY LINK]</span>
<span>[TERMS LINK]</span>
</div>
</div>
</div>
<div style={{"maxWidth": "1200px", "margin": "0 auto", "padding": "0 24px 40px"}}>
<p style={{"borderTop": "1px solid rgba(255,255,255,0.16)", "paddingTop": "22px", "fontSize": "14px", "color": "#A9BBB2"}}>© 2026 Oja. All rights reserved.</p>
</div>
</footer>

</div>
</>;
}
