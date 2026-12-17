import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent, type InputHTMLAttributes } from "react";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  Lock,
  Mail,
  MailCheck,
  Store,
  User,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatSignInError, rememberAuthenticatedSession } from "@/lib/auth-session";
import { AuthLayout } from "@/components/auth-panel";
import chatToOrderImg from "@/assets/images/05_Chat_to_Order.webp";

const DESC =
  "Create your free selliboo account and run your WhatsApp and Instagram shop from one place.";

export const Route = createFileRoute("/signup")({
  head: () => ({
    meta: [
      { title: "Create free account · selliboo" },
      { name: "description", content: DESC },
      { property: "og:title", content: "Create free account · selliboo" },
      { property: "og:description", content: DESC },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: SignUp,
});

type V = {
  name: string;
  biz: string;
  type: string;
  phone: string;
  email: string;
  pw: string;
};

function validate(v: V, agree: boolean) {
  const e: Partial<Record<keyof V | "agree", string>> = {};
  if (!v.name.trim()) e.name = "Enter your full name.";
  if (!v.biz.trim()) e.biz = "Enter your business name.";
  if (!v.type) e.type = "Choose what you sell.";
  if (!/^0?[789][01]\d{8}$/.test(v.phone.replace(/[\s-]/g, ""))) {
    e.phone = "Enter a valid Nigerian number, e.g. 803 000 0000.";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) {
    e.email = "Enter a valid email address.";
  }
  if (v.pw.length < 8) e.pw = "Use at least 8 characters.";
  if (!agree) e.agree = "Please accept the terms to continue.";
  return e;
}

function SignUp() {
  const [v, setV] = useState<V>({
    name: "",
    biz: "",
    type: "",
    phone: "",
    email: "",
    pw: "",
  });
  const [agree, setAgree] = useState(false);
  const [tried, setTried] = useState(false);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [resendNotice, setResendNotice] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState<null | { confirm: boolean }>(null);

  const errs = validate(v, agree);
  const shown = (k: keyof V | "agree") => (tried ? (errs[k] ?? "") : "");
  const set = (k: keyof V) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    setErr("");
    setResendNotice("");
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: v.email.trim(),
        password: v.pw,
        options: {
          emailRedirectTo: window.location.origin + "/dashboard",
          data: {
            full_name: v.name.trim(),
            business_name: v.biz.trim(),
            business_type: v.type,
            phone: v.phone.trim(),
          },
        },
      });
      if (error) {
        setErr(formatSignInError(error).message);
        return;
      }
      if (
        !data.session &&
        data.user &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        setErr(
          "An account with this email already exists. Sign in or reset your password instead.",
        );
        return;
      }
      if (data.session) rememberAuthenticatedSession(data.session);
      setDone({ confirm: !data.session });
    } catch {
      setErr("Unable to create your account right now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function resendConfirmation() {
    setResendNotice("");
    setResendBusy(true);
    try {
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: v.email.trim(),
        options: { emailRedirectTo: window.location.origin + "/dashboard" },
      });
      setResendNotice(
        error
          ? formatSignInError(error).message
          : `Sent a fresh confirmation link to ${v.email.trim()}.`,
      );
    } catch {
      setResendNotice("Could not resend the confirmation email right now.");
    } finally {
      setResendBusy(false);
    }
  }

  const inputClass = (bad: boolean, withIcon = true) =>
    `min-h-[48px] w-full rounded-xl border bg-white ${
      withIcon ? "pl-10" : "pl-3.5"
    } pr-3.5 text-base text-[#16132B] placeholder:text-[#8E89A8] transition-colors focus:outline-none focus:ring-3 ${
      bad
        ? "border-[#B42318] focus:border-[#B42318] focus:ring-[#B42318]/15"
        : "border-[#C6C0DE] hover:border-[#9E95C7] focus:border-[#6039F5] focus:ring-[#6039F5]/15"
    }`;

  const renderField = (
    k: keyof V,
    label: string,
    icon: typeof User,
    props: InputHTMLAttributes<HTMLInputElement>,
  ) => {
    const Icon = icon;
    return (
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-semibold text-[#16132B]" htmlFor={"su-" + k}>
          {label}
        </label>
        <div className="relative">
          <Icon
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
            aria-hidden="true"
          />
          <input
            id={"su-" + k}
            className={inputClass(!!shown(k), true)}
            value={v[k]}
            onChange={set(k)}
            aria-invalid={!!shown(k)}
            {...props}
          />
        </div>
        {shown(k) && (
          <p className="text-xs font-medium text-[#B42318]" role="alert">
            {shown(k)}
          </p>
        )}
      </div>
    );
  };

  const first = v.name.trim().split(/\s+/)[0] || "there";
  const pwMet = v.pw.length >= 8;

  return (
    <AuthLayout
      eyebrow="Start Free"
      title="Sell more. Chase less. Get paid for sure."
      subtitle="Set up your storefront link, order tracker, and calm DM inbox in under a minute."
      points={[
        "Free to start — no card required",
        "Orders, payments and customers in one list",
        "Follow-ups drafted for you, approved with a tap",
        "Keep the WhatsApp number your buyers already know",
      ]}
      showcaseImage={chatToOrderImg}
      showcaseAlt="selliboo turning a buyer DM into a structured order with a payment link"
      activeTab="signup"
      top={
        <span>
          Already have an account?{" "}
          <Link to="/signin" search={{}} className="font-semibold text-[#6039F5] hover:underline">
            Sign in
          </Link>
        </span>
      }
      mobileSwitch={
        <Link
          to="/signin"
          search={{}}
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#EFEBFB] whitespace-nowrap"
        >
          Sign in
        </Link>
      }
    >
      {done ? (
        <div className="py-4">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2EEFE] text-[#6039F5]">
            <MailCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-5 text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">
            Welcome, {first}!
          </h2>
          {done.confirm ? (
            <>
              <p className="mt-2.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
                We sent a confirmation link to{" "}
                <strong className="font-semibold text-[#16132B]">{v.email.trim()}</strong>. Open it
                to activate your workspace, then sign in.
              </p>
              <button
                type="button"
                disabled={resendBusy}
                onClick={() => void resendConfirmation()}
                className="mt-4 inline-flex min-h-[40px] items-center rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
              >
                {resendBusy ? "Sending confirmation link…" : "Resend confirmation email"}
              </button>
              {resendNotice && (
                <p className="mt-2 text-xs font-medium text-[#524E6E]" role="status">
                  {resendNotice}
                </p>
              )}
            </>
          ) : (
            <p className="mt-2.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
              Your selliboo workspace is ready. Jump straight into your dashboard to add products
              and publish your shop link.
            </p>
          )}
          <Link
            to={done.confirm ? "/signin" : "/dashboard"}
            search={{}}
            className="mt-6 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC]"
          >
            <span>{done.confirm ? "Go to sign in" : "Go to dashboard"}</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#16132B] sm:text-3xl">
            Create your free account
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E] sm:text-base">
            Set up your shop in about a minute.
          </p>

          <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {renderField("name", "Full name", User, {
                autoComplete: "name",
                placeholder: "e.g. Ngozi Okafor",
              })}
              {renderField("biz", "Business name", Store, {
                autoComplete: "organization",
                placeholder: "e.g. Ngozi Bags",
              })}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-semibold text-[#16132B]" htmlFor="su-type">
                What do you sell?
              </label>
              <div className="relative">
                <select
                  id="su-type"
                  className={`${inputClass(!!shown("type"), false)} appearance-none pr-10 ${
                    !v.type ? "text-[#8E89A8]" : "text-[#16132B]"
                  }`}
                  value={v.type}
                  onChange={set("type")}
                  aria-invalid={!!shown("type")}
                >
                  <option value="">Choose your category</option>
                  <option value="fashion">Fashion and accessories</option>
                  <option value="beauty">Beauty, skincare and hair</option>
                  <option value="food">Food, snacks and catering</option>
                  <option value="retail">Electronics and general retail</option>
                  <option value="services">Services and bookings</option>
                  <option value="other">Something else</option>
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#524E6E]"
                  aria-hidden="true"
                />
              </div>
              {shown("type") && (
                <p className="text-xs font-medium text-[#B42318]" role="alert">
                  {shown("type")}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-semibold text-[#16132B]" htmlFor="su-phone">
                WhatsApp number
              </label>
              <div className="flex items-stretch gap-2">
                <span className="inline-flex min-h-[48px] shrink-0 items-center rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] px-3.5 text-sm font-semibold text-[#16132B] tabular-nums">
                  +234
                </span>
                <input
                  id="su-phone"
                  className={inputClass(!!shown("phone"), false)}
                  inputMode="tel"
                  autoComplete="tel-national"
                  placeholder="803 000 0000"
                  value={v.phone}
                  onChange={set("phone")}
                  aria-invalid={!!shown("phone")}
                />
              </div>
              {shown("phone") && (
                <p className="text-xs font-medium text-[#B42318]" role="alert">
                  {shown("phone")}
                </p>
              )}
            </div>

            {renderField("email", "Email address", Mail, {
              type: "email",
              inputMode: "email",
              autoComplete: "email",
              placeholder: "you@yourshop.com",
            })}

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-sm font-semibold text-[#16132B]" htmlFor="su-pw">
                  Password
                </label>
                <span
                  className={`inline-flex items-center gap-1 text-xs font-medium ${
                    pwMet ? "text-[#15803D]" : "text-[#524E6E]"
                  }`}
                >
                  {pwMet && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>8+ characters</span>
                </span>
              </div>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                  aria-hidden="true"
                />
                <input
                  id="su-pw"
                  className={`${inputClass(!!shown("pw"), true)} pr-12`}
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Create a strong password"
                  value={v.pw}
                  onChange={set("pw")}
                  aria-invalid={!!shown("pw")}
                />
                <button
                  type="button"
                  onClick={() => setShow(!show)}
                  aria-label={show ? "Hide password" : "Show password"}
                  className="absolute right-1 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#6039F5]"
                >
                  {show ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
              {shown("pw") && (
                <p className="text-xs font-medium text-[#B42318]" role="alert">
                  {shown("pw")}
                </p>
              )}
            </div>

            <div className="pt-1">
              <div className="flex min-h-[44px] items-start gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]/70 p-3 text-xs leading-relaxed text-[#524E6E] transition-colors hover:border-[#C6C0DE] sm:text-sm">
                <input
                  id="su-agree"
                  type="checkbox"
                  checked={agree}
                  onChange={(e) => setAgree(e.target.checked)}
                  aria-label="I agree to selliboo's Terms of Use and Privacy Policy"
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-[#6039F5]"
                />
                <span>
                  <label htmlFor="su-agree" className="cursor-pointer">
                    I agree to{" "}
                    <strong className="font-semibold text-[#16132B]">selliboo&apos;s</strong>{" "}
                  </label>
                  <Link
                    to="/terms"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[#6039F5] underline decoration-[#6039F5]/40 underline-offset-2 hover:text-[#4C26DC] hover:decoration-[#4C26DC]"
                  >
                    Terms of Use
                  </Link>{" "}
                  <span onClick={() => setAgree((prev) => !prev)} className="cursor-pointer">
                    and
                  </span>{" "}
                  <Link
                    to="/privacy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-[#6039F5] underline decoration-[#6039F5]/40 underline-offset-2 hover:text-[#4C26DC] hover:decoration-[#4C26DC]"
                  >
                    Privacy Policy
                  </Link>
                  .
                </span>
              </div>
              {shown("agree") && (
                <p className="mt-1.5 text-xs font-medium text-[#B42318]" role="alert">
                  {shown("agree")}
                </p>
              )}
            </div>

            {err && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-3 text-sm text-[#B42318]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{err}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-1 inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-base font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span>{busy ? "Creating account…" : "Create free account"}</span>
              {!busy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-[#524E6E] lg:hidden">
            Already have an account?{" "}
            <Link to="/signin" search={{}} className="font-semibold text-[#6039F5] hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      )}
    </AuthLayout>
  );
}
