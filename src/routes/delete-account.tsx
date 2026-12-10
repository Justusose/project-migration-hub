import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Mail,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { PublicLayout } from "@/components/public-site";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { supabase } from "@/integrations/supabase/client";
import {
  clearRememberedAuthSession,
  formatSignInError,
  rememberAuthenticatedSession,
  resolveAuthenticatedSession,
} from "@/lib/auth-session";
import type { MfaChallengeDetail } from "@/lib/mfa-security";
import { deleteMyAccount, downloadBusinessExport } from "@/lib/storefront-sync";

const PAGE_TITLE = "Delete Account · selliboo";
const PAGE_DESC =
  "Permanently delete your Selliboo account, storefront, catalog media, customer records, and connected social integrations.";

export const Route = createFileRoute("/delete-account")({
  head: () => ({
    meta: [
      { title: PAGE_TITLE },
      { name: "description", content: PAGE_DESC },
      { property: "og:title", content: PAGE_TITLE },
      { property: "og:description", content: PAGE_DESC },
      { property: "og:type", content: "website" },
    ],
  }),
  component: DeleteAccountPage,
});

interface DeletedReceipt {
  deletedAt: string;
  deletionRef: string;
  email: string;
}

function DeleteAccountPage() {
  const qc = useQueryClient();

  const [checkingSession, setCheckingSession] = useState(true);
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);

  // Inline sign-in state when signed out
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [signInBusy, setSignInBusy] = useState(false);
  const [signInError, setSignInError] = useState("");

  // Export & deletion state when signed in
  const [exportBusy, setExportBusy] = useState(false);
  const [exportMessage, setExportMessage] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deletedReceipt, setDeletedReceipt] = useState<DeletedReceipt | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);

  useEffect(() => {
    let active = true;

    resolveAuthenticatedSession()
      .then((auth) => {
        if (!active) return;
        setSignedInEmail(auth.user?.email ?? null);
        setCheckingSession(false);
      })
      .catch(() => {
        if (!active) return;
        setSignedInEmail(null);
        setCheckingSession(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      setSignedInEmail(session?.user?.email ?? null);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  async function handleInlineSignIn(e: FormEvent) {
    e.preventDefault();
    setSignInError("");
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !password) {
      setSignInError("Enter the email address and password for the account you want to delete.");
      return;
    }

    setSignInBusy(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error || !data.session?.user) {
        setSignInError(formatSignInError(error).message);
        return;
      }
      rememberAuthenticatedSession(data.session);
      setSignedInEmail(data.session.user.email ?? cleanEmail);
      setPassword("");
    } catch {
      setSignInError("Could not sign in right now. Please try again.");
    } finally {
      setSignInBusy(false);
    }
  }

  async function handleExportBackup() {
    setExportMessage("");
    setDeleteError("");
    setExportBusy(true);
    try {
      const res = await downloadBusinessExport();
      if (!res.ok) {
        setExportMessage(res.error || "Could not prepare export right now.");
        return;
      }
      setExportMessage("Your JSON business backup has been downloaded.");
    } finally {
      setExportBusy(false);
    }
  }

  async function handleSwitchAccount() {
    setDeleteError("");
    setExportMessage("");
    setConfirmText("");
    setAcknowledged(false);
    clearRememberedAuthSession();
    await supabase.auth.signOut();
    setSignedInEmail(null);
  }

  async function executePermanentDelete() {
    setDeleteError("");
    if (!acknowledged) {
      setDeleteError("Please confirm that you understand this deletion is permanent.");
      return;
    }
    if (confirmText.trim() !== "DELETE MY ACCOUNT") {
      setDeleteError('Type "DELETE MY ACCOUNT" exactly to confirm permanent deletion.');
      return;
    }

    setDeleteBusy(true);
    try {
      const emailSnapshot = signedInEmail || "your Selliboo account";
      const res = await deleteMyAccount(confirmText.trim());
      if (res.mfaDetail) {
        setMfaChallenge(res.mfaDetail);
        return;
      }
      if (res.error || !res.deleted) {
        setDeleteError(res.error || "Could not complete account deletion. Please try again.");
        return;
      }

      await qc.cancelQueries();
      qc.clear();
      clearRememberedAuthSession();
      await supabase.auth.signOut().catch(() => undefined);
      setSignedInEmail(null);
      setDeletedReceipt({
        deletedAt: res.deletedAt || new Date().toISOString(),
        deletionRef: res.deletionRef || "DELETED",
        email: emailSnapshot,
      });
    } catch {
      setDeleteError("Could not complete account deletion right now. Please try again.");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handlePermanentDelete(e: FormEvent) {
    e.preventDefault();
    await executePermanentDelete();
  }

  const readyToDelete = acknowledged && confirmText.trim() === "DELETE MY ACCOUNT" && !deleteBusy;

  return (
    <PublicLayout>
      <section className="border-b border-[#E5E2F5] bg-[#F7F6FC] py-12 sm:py-16">
        <div className="mx-auto max-w-[1040px] px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#B42318]">
              Account & Data Deletion
            </p>
            <h1 className="mt-3 text-3xl font-bold tracking-tight text-[#16132B] sm:text-4xl">
              Delete your Selliboo account
            </h1>
            <p className="mt-3 text-base leading-relaxed text-[#524E6E]">
              You can permanently erase your Selliboo account and associated business records at any
              time. Once confirmed, deletion takes effect immediately and cannot be reversed.
            </p>
          </div>
        </div>
      </section>

      <section className="py-12 sm:py-16">
        <div className="mx-auto grid max-w-[1040px] gap-8 px-6 lg:grid-cols-12">
          {/* Left column: scope & third-party policy */}
          <div className="space-y-6 lg:col-span-5">
            <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6">
              <h2 className="text-base font-bold text-[#16132B]">What gets permanently deleted</h2>
              <ul className="mt-4 space-y-3 text-sm leading-relaxed text-[#524E6E]">
                <li className="flex items-start gap-2.5">
                  <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" aria-hidden="true" />
                  <span>
                    Your Selliboo login profile, business settings, and billing preferences
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" aria-hidden="true" />
                  <span>
                    Your storefront page (
                    <span className="font-mono text-xs">*.selliboo.com.ng</span>
                    ), product catalog, and uploaded images/media
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" aria-hidden="true" />
                  <span>
                    Customers, orders, payment ledger entries, inbox threads, social leads, and
                    scheduled follow-ups
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" aria-hidden="true" />
                  <span>
                    Connected WhatsApp, Instagram, Facebook, and TikTok Business tokens stored in
                    Selliboo
                  </span>
                </li>
              </ul>
            </div>

            <div className="rounded-2xl border border-[#E5E2F5] bg-[#F7F6FC] p-6 space-y-3">
              <h2 className="text-sm font-bold text-[#16132B]">
                Third-party platforms (Meta & TikTok)
              </h2>
              <p className="text-sm leading-relaxed text-[#524E6E]">
                Deleting your Selliboo account clears stored authorization tokens on Selliboo and
                stops future syncs. Original posts, DMs, or accounts hosted directly on WhatsApp,
                Instagram, Facebook, or TikTok remain on those platforms unless deleted there.
              </p>
              <div className="border-t border-[#E5E2F5] pt-3 text-sm text-[#524E6E]">
                <p className="font-semibold text-[#16132B]">Lost access to your login?</p>
                <p className="mt-1">
                  Send a deletion request from your registered email to{" "}
                  <a
                    href="mailto:info@selliboo.com.ng?subject=Selliboo%20Account%20Deletion%20Request"
                    className="font-semibold text-[#6039F5] hover:underline"
                  >
                    info@selliboo.com.ng
                  </a>{" "}
                  with the subject line &ldquo;Selliboo Data Deletion Request&rdquo;.
                </p>
              </div>
              <p className="text-xs text-[#524E6E]">
                Read our{" "}
                <Link to="/data-deletion" className="font-semibold text-[#6039F5] hover:underline">
                  Data Deletion Instructions
                </Link>{" "}
                or{" "}
                <Link
                  to="/privacy"
                  hash="data-deletion-disconnection"
                  className="font-semibold text-[#6039F5] hover:underline"
                >
                  Privacy Policy (Section 15)
                </Link>
                .
              </p>
            </div>
          </div>

          {/* Right column: interactive self-service workflow */}
          <div className="lg:col-span-7">
            {deletedReceipt ? (
              <div className="rounded-2xl border border-[#CBE8D3] bg-white p-6 sm:p-8 shadow-sm space-y-5">
                <div className="flex items-start gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#ECFDF3] text-[#15803D]">
                    <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-xl font-bold text-[#16132B]">
                      Your Selliboo account has been deleted
                    </h2>
                    <p className="mt-1 text-sm text-[#524E6E]">
                      All business data, storefront content, media uploads, and connected channel
                      credentials for{" "}
                      <span className="font-semibold text-[#16132B]">{deletedReceipt.email}</span>{" "}
                      have been permanently removed.
                    </p>
                  </div>
                </div>

                <dl className="grid grid-cols-1 gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-[#524E6E]">
                      Confirmation reference
                    </dt>
                    <dd className="mt-1 font-mono font-bold text-[#16132B]">
                      {deletedReceipt.deletionRef}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium uppercase tracking-wide text-[#524E6E]">
                      Completed at
                    </dt>
                    <dd className="mt-1 font-mono text-xs text-[#16132B]">
                      {new Date(deletedReceipt.deletedAt).toLocaleString()}
                    </dd>
                  </div>
                </dl>

                <div className="flex flex-wrap gap-3 pt-1">
                  <Link
                    to="/"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#6039F5] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC]"
                  >
                    Return to home
                  </Link>
                  <Link
                    to="/privacy"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#C6C0DE] bg-white px-5 text-sm font-semibold text-[#16132B] transition-colors hover:bg-[#F7F6FC]"
                  >
                    Privacy Policy
                  </Link>
                </div>
              </div>
            ) : checkingSession ? (
              <div className="rounded-2xl border border-[#E5E2F5] bg-white p-8">
                <p className="text-sm font-medium text-[#524E6E]">Checking your active session…</p>
              </div>
            ) : signedInEmail ? (
              <div className="rounded-2xl border border-[#F3C6C2] bg-white p-6 sm:p-8 shadow-sm space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F2EEFE] pb-4">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#524E6E]">
                      Signed in as
                    </p>
                    <p className="mt-0.5 text-base font-bold text-[#16132B]">{signedInEmail}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSwitchAccount()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Switch account</span>
                  </button>
                </div>

                {/* Step 1: Optional export */}
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="text-sm font-bold text-[#16132B]">
                        1. Download a backup first (optional)
                      </h2>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#524E6E]">
                        Save a JSON copy of your products, orders, customers, and conversations
                        before deleting.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={exportBusy}
                      onClick={() => void handleExportBackup()}
                      className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#ECE8FA] disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{exportBusy ? "Preparing…" : "Download JSON export"}</span>
                    </button>
                  </div>
                  {exportMessage && (
                    <p className="text-xs font-medium text-[#6039F5]" role="status">
                      {exportMessage}
                    </p>
                  )}
                </div>

                {/* Step 2: Confirm permanent deletion */}
                <form onSubmit={handlePermanentDelete} className="space-y-4">
                  <div className="flex items-start gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-4 text-sm text-[#B42318]">
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-bold">2. Confirm permanent deletion</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-[#7A271A]">
                        This immediately deletes your Selliboo storefront, connected social channel
                        credentials, orders, and account access. You cannot undo this action.
                      </p>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-start gap-2.5 text-sm text-[#16132B]">
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(e) => setAcknowledged(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#B42318]"
                    />
                    <span>
                      I understand that all business data on Selliboo for{" "}
                      <span className="font-semibold">{signedInEmail}</span> will be permanently
                      erased and cannot be recovered.
                    </span>
                  </label>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="delete-confirm-input"
                      className="block text-sm font-semibold text-[#16132B]"
                    >
                      Type{" "}
                      <code className="font-mono font-bold text-[#B42318]">DELETE MY ACCOUNT</code>{" "}
                      to confirm
                    </label>
                    <input
                      id="delete-confirm-input"
                      type="text"
                      autoComplete="off"
                      placeholder="DELETE MY ACCOUNT"
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      className="min-h-[46px] w-full rounded-xl border border-[#E5B8B2] bg-white px-3.5 font-mono text-sm text-[#16132B] placeholder:text-[#8E89A8] focus:border-[#B42318] focus:outline-none focus:ring-3 focus:ring-[#B42318]/15"
                    />
                  </div>

                  {deleteError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{deleteError}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <Link
                      to="/settings"
                      search={{ tab: "privacy" }}
                      className="text-sm font-semibold text-[#524E6E] hover:text-[#16132B] hover:underline"
                    >
                      Back to Privacy settings
                    </Link>
                    <button
                      type="submit"
                      disabled={!readyToDelete}
                      className="inline-flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#B42318] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#912018] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {deleteBusy ? "Deleting account…" : "Delete my account permanently"}
                      </span>
                    </button>
                  </div>
                </form>
              </div>
            ) : (
              <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6 sm:p-8 shadow-sm space-y-6">
                <div>
                  <h2 className="text-xl font-bold text-[#16132B]">
                    Verify your account to delete it
                  </h2>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E]">
                    Sign in with your Selliboo email and password to verify ownership and delete
                    your account immediately.
                  </p>
                </div>

                <form onSubmit={handleInlineSignIn} noValidate className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="del-email"
                      className="block text-sm font-semibold text-[#16132B]"
                    >
                      Account email
                    </label>
                    <div className="relative">
                      <Mail
                        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                        aria-hidden="true"
                      />
                      <input
                        id="del-email"
                        type="email"
                        autoComplete="email"
                        placeholder="you@yourshop.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="min-h-[46px] w-full rounded-xl border border-[#C6C0DE] bg-white pl-10 pr-3.5 text-sm text-[#16132B] placeholder:text-[#8E89A8] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="del-pw" className="block text-sm font-semibold text-[#16132B]">
                      Password
                    </label>
                    <div className="relative">
                      <Lock
                        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#7A7499]"
                        aria-hidden="true"
                      />
                      <input
                        id="del-pw"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        placeholder="Enter your password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="min-h-[46px] w-full rounded-xl border border-[#C6C0DE] bg-white pl-10 pr-12 text-sm text-[#16132B] placeholder:text-[#8E89A8] focus:border-[#6039F5] focus:outline-none focus:ring-3 focus:ring-[#6039F5]/15"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  {signInError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{signInError}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={signInBusy}
                    className="inline-flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    <span>{signInBusy ? "Verifying…" : "Continue to delete account"}</span>
                    {!signInBusy && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  </button>
                </form>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EEFE] pt-4 text-xs text-[#524E6E]">
                  <span>Prefer the regular sign-in screen?</span>
                  <Link
                    to="/signin"
                    search={{ redirect: "/delete-account" }}
                    className="font-semibold text-[#6039F5] hover:underline"
                  >
                    Sign in & return here →
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => setMfaChallenge(null)}
        onVerified={() => {
          setMfaChallenge(null);
          void executePermanentDelete();
        }}
      />
    </PublicLayout>
  );
}
