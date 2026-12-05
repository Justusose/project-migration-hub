import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, CheckCircle2, Mail, Search, ShieldCheck, Trash2 } from "lucide-react";
import {
  LegalDocumentLayout,
  LegalSection,
  LegalSubSection,
  type LegalTocItem,
} from "@/components/legal-document-layout";
import { lookupMetaDeletionStatusPublic } from "@/lib/meta-sync";
import type { MetaDeletionRequestRecord } from "@/lib/meta-capabilities";

const TITLE = "Data Deletion Instructions · selliboo";
const DESC =
  "Step-by-step instructions for permanently deleting your Selliboo account, business records, and connected Facebook, Instagram, WhatsApp, and TikTok data.";

export const Route = createFileRoute("/data-deletion")({
  validateSearch: (search: Record<string, unknown>): { code?: string | undefined } => ({
    code: typeof search["code"] === "string" ? search["code"] : undefined,
  }),
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESC },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESC },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: DataDeletionInstructionsPage,
});

const DATA_DELETION_TOC: LegalTocItem[] = [
  { id: "self-service-deletion", label: "1. Delete Your Account & Data Online" },
  { id: "disconnect-channels", label: "2. Disconnect Social Channels in Selliboo" },
  { id: "revoke-platform-access", label: "3. Revoke Access via Meta or TikTok" },
  { id: "email-deletion-request", label: "4. Request Deletion via Email" },
  { id: "what-is-deleted", label: "5. What Data Is Deleted & Timelines" },
  { id: "contact-privacy", label: "6. Privacy & Support Contact" },
];

function DataDeletionInstructionsPage() {
  const search = Route.useSearch();
  const [codeInput, setCodeInput] = useState(search.code ?? "");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupRecord, setLookupRecord] = useState<MetaDeletionRequestRecord | null>(null);

  async function runStatusLookup(code: string) {
    const trimmed = code.trim();
    if (!trimmed) return;
    setLookupBusy(true);
    setLookupError(null);
    setLookupRecord(null);
    try {
      const res = await lookupMetaDeletionStatusPublic(trimmed);
      if (res.ok && res.found && res.record) {
        setLookupRecord(res.record);
      } else {
        setLookupError(res.error || "No Meta deletion request found for that confirmation code.");
      }
    } catch {
      setLookupError("Could not reach the deletion confirmation status service.");
    } finally {
      setLookupBusy(false);
    }
  }

  useEffect(() => {
    if (search.code) {
      setCodeInput(search.code);
      void runStatusLookup(search.code);
    }
  }, [search.code]);

  return (
    <LegalDocumentLayout
      title="Data Deletion Instructions"
      effectiveDate="March 2026"
      lastUpdated="December 2026"
      legalEntity="Impulse Studio Limited"
      website="https://selliboo.com.ng"
      toc={DATA_DELETION_TOC}
      otherDoc={{
        to: "/privacy",
        label: "Privacy Policy",
        description:
          "Read full details on how Selliboo collects, protects, retains, and deletes personal and business information under NDPA 2023.",
      }}
    >
      {/* Quick Action Callout */}
      <div className="rounded-2xl border border-[#DFD8FC] bg-[#F7F6FC] p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#6039F5] text-white">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="flex-1">
            <h2 className="text-lg font-bold text-[#16132B]">
              Need to delete your Selliboo account or social data right now?
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-[#524E6E]">
              You can permanently erase your Selliboo account and connected social platform tokens
              immediately using our self-service deletion tool, or follow the step-by-step
              instructions below for Facebook, Instagram, WhatsApp, and TikTok.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Link
                to="/delete-account"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#B42318] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#912018]"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Open Delete Account Tool</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <a
                href="mailto:info@selliboo.com.ng?subject=Selliboo%20Data%20Deletion%20Request"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#C6C0DE] bg-white px-5 text-sm font-semibold text-[#16132B] transition-colors hover:bg-[#ECE8FA]"
              >
                <Mail className="h-4 w-4 text-[#6039F5]" aria-hidden="true" />
                <span>Email Privacy Team</span>
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Meta App Data Deletion Confirmation Lookup */}
      <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6">
        <h2 className="text-base font-bold text-[#16132B]">
          Check Meta Data Deletion Confirmation Status
        </h2>
        <p className="mt-1 text-xs text-[#524E6E]">
          Enter your Meta callback or self-serve confirmation code to verify purged Meta tokens,
          assets, and identity links.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runStatusLookup(codeInput);
          }}
          className="mt-3 flex flex-wrap gap-2"
        >
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            placeholder="e.g. sb_del_94c2f1a8b0"
            className="min-h-[42px] flex-1 rounded-xl border border-[#C6C0DE] px-3 font-mono text-sm text-[#16132B]"
          />
          <button
            type="submit"
            disabled={lookupBusy || !codeInput.trim()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#16132B] px-4 text-xs font-semibold text-white hover:bg-[#6039F5] disabled:opacity-60"
          >
            <Search className="h-3.5 w-3.5" />
            <span>{lookupBusy ? "Checking…" : "Check Status"}</span>
          </button>
        </form>

        {lookupError && <p className="mt-3 text-xs font-medium text-[#B42318]">{lookupError}</p>}

        {lookupRecord && (
          <div className="mt-4 rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] p-4 text-xs text-[#166534] space-y-1.5">
            <div className="flex items-center gap-2 font-bold">
              <CheckCircle2 className="h-4 w-4" />
              <span>
                Confirmation {lookupRecord.confirmationCode} — Status:{" "}
                <span className="uppercase">{lookupRecord.status}</span>
              </span>
            </div>
            <div>
              Source: <span className="font-mono">{lookupRecord.source}</span> · Created:{" "}
              {new Date(lookupRecord.createdAt).toLocaleString()}
              {lookupRecord.completedAt
                ? ` · Completed: ${new Date(lookupRecord.completedAt).toLocaleString()}`
                : ""}
            </div>
            <div>
              Purged Domains:{" "}
              <span className="font-mono">{lookupRecord.purgedDomains.join(", ")}</span>
            </div>
          </div>
        )}
      </div>

      <LegalSection
        id="self-service-deletion"
        heading="1. Delete Your Account & Data Online (Recommended)"
      >
        <p>
          Selliboo provides an automated self-service deletion portal so you can permanently remove
          your account and all stored business records without waiting for manual support:
        </p>
        <ol className="list-decimal space-y-2 pl-5 tabular-nums">
          <li>
            Visit the{" "}
            <Link to="/delete-account" className="font-semibold text-[#6039F5] hover:underline">
              Selliboo Delete Account page
            </Link>{" "}
            (or open <strong>Settings → Privacy &amp; Compliance</strong> inside your workspace).
          </li>
          <li>
            Sign in with the Selliboo account email and password you want to delete (if you are not
            already signed in).
          </li>
          <li>
            <em>Optional:</em> Click <strong>Download JSON export</strong> to save a personal backup
            of your products, orders, customer directory, and conversations before erasing them.
          </li>
          <li>
            Review the data erasure summary, check the permanence confirmation box, and type{" "}
            <code className="rounded bg-[#F2EEFE] px-1.5 py-0.5 font-mono text-xs font-bold text-[#16132B]">
              DELETE MY ACCOUNT
            </code>
            .
          </li>
          <li>
            Click <strong>Delete my account permanently</strong>. Selliboo immediately purges your
            account, signs out your session, and provides a deletion confirmation reference.
          </li>
        </ol>
      </LegalSection>

      <LegalSection
        id="disconnect-channels"
        heading="2. Disconnect Social Channels Without Deleting Your Account"
      >
        <p>
          If you want to keep your Selliboo storefront and order history but remove a connected
          Facebook Page, Instagram account, WhatsApp Business number, or TikTok Business account:
        </p>
        <ol className="list-decimal space-y-2 pl-5 tabular-nums">
          <li>Sign in to your Selliboo seller workspace.</li>
          <li>
            Open <strong>Settings → Channels</strong> (or <strong>Manage Accounts</strong> in the
            sidebar).
          </li>
          <li>
            Click <strong>Disconnect</strong> next to the social media channel you want to remove.
          </li>
          <li>
            Selliboo immediately clears the stored access tokens, refresh tokens, and connection
            identifiers for that platform and stops synchronizing new messages, comments, or posts.
          </li>
        </ol>
      </LegalSection>

      <LegalSection
        id="revoke-platform-access"
        heading="3. Revoke Access Directly via Meta (Facebook & Instagram) or TikTok"
      >
        <p>
          In addition to disconnecting or deleting your account inside Selliboo, you may revoke
          Selliboo’s app permissions directly from your social platform settings at any time:
        </p>

        <LegalSubSection heading="3.1 Facebook">
          <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
            <li>Log in to your Facebook account and open your profile menu in the top right.</li>
            <li>
              Go to <strong>Settings &amp; privacy → Settings</strong>.
            </li>
            <li>
              Open <strong>Security and login → Apps and websites</strong> (or{" "}
              <strong>Business integrations</strong> for Page/Business tools).
            </li>
            <li>
              Find <strong>Selliboo</strong> in the active list and click <strong>Remove</strong>.
            </li>
            <li>
              Confirm removal. You can then follow Section 1 or Section 4 above if you also want all
              previously synced records removed from Selliboo.
            </li>
          </ol>
        </LegalSubSection>

        <LegalSubSection heading="3.2 Instagram">
          <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
            <li>Open the Instagram app or web settings and go to your profile.</li>
            <li>
              Navigate to{" "}
              <strong>Settings and privacy → Website permissions → Apps and websites</strong>.
            </li>
            <li>
              Under <strong>Active</strong>, select <strong>Selliboo</strong> and tap{" "}
              <strong>Remove</strong>.
            </li>
          </ol>
        </LegalSubSection>

        <LegalSubSection heading="3.3 WhatsApp Business">
          <p>
            To revoke WhatsApp Cloud API access, remove the phone number or system user permissions
            for Selliboo inside your{" "}
            <strong>Meta Business Suite → Business Settings → Accounts</strong> and disconnect
            WhatsApp inside <strong>Selliboo Settings → Channels</strong>.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="3.4 TikTok Business">
          <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
            <li>
              Open the TikTok app and go to your <strong>Profile</strong>.
            </li>
            <li>
              Tap the menu icon (☰) →{" "}
              <strong>Settings and privacy → Security and permissions</strong>.
            </li>
            <li>
              Tap <strong>Manage app permissions</strong>, choose <strong>Selliboo</strong>, and tap{" "}
              <strong>Remove access</strong>.
            </li>
          </ol>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="email-deletion-request" heading="4. Request Data Deletion via Email">
        <p>
          If you can no longer sign in to your Selliboo account, or if you want a specific subset of
          imported social data removed, send a written deletion request to our privacy team:
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Email:</strong>{" "}
            <a
              href="mailto:info@selliboo.com.ng?subject=Selliboo%20Data%20Deletion%20Request"
              className="font-semibold text-[#6039F5] hover:underline"
            >
              info@selliboo.com.ng
            </a>{" "}
            or{" "}
            <a
              href="mailto:privacy@selliboo.com.ng?subject=Selliboo%20Data%20Deletion%20Request"
              className="font-semibold text-[#6039F5] hover:underline"
            >
              privacy@selliboo.com.ng
            </a>
          </li>
          <li>
            <strong>Subject Line:</strong> &ldquo;Selliboo Data Deletion Request&rdquo;
          </li>
          <li>
            <strong>Include:</strong> The email address registered to your Selliboo account, your
            storefront name/URL (if any), and the connected social handle or data you want deleted.
          </li>
        </ul>
        <p>
          We will verify your identity to protect your account against unauthorized deletion and
          process confirmed email requests promptly, within applicable legal and platform deadlines
          (and no later than 30 days). You will receive written confirmation once completed.
        </p>
      </LegalSection>

      <LegalSection id="what-is-deleted" heading="5. What Data Is Deleted & Timelines">
        <LegalSubSection heading="5.1 Data Removed from Selliboo">
          <p>When you confirm account deletion, Selliboo permanently removes:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Your Selliboo login credentials and seller profile information.</li>
            <li>
              Your published storefront page (<code>*.selliboo.com.ng</code>), catalog listings, and
              uploaded image/video media files.
            </li>
            <li>
              Customer directory profiles, orders, payment ledger records, inbox conversations,
              social comment leads, and scheduled follow-ups.
            </li>
            <li>
              Connected Meta (Facebook, Instagram, WhatsApp) and TikTok Business account IDs, page
              names, and stored OAuth access/refresh tokens.
            </li>
          </ul>
        </LegalSubSection>

        <LegalSubSection heading="5.2 Deletion Timeline & Third-Party Independence">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              <strong>Active systems:</strong> Self-service deletions take effect immediately.
              Email-verified requests are purged from active systems promptly upon verification
              (within 30 days maximum).
            </li>
            <li>
              <strong>Encrypted backups:</strong> Routine infrastructure backups roll off within 90
              days and remain isolated from active use.
            </li>
            <li>
              <strong>Third-party platforms:</strong> Deleting data from Selliboo stops future syncs
              and clears Selliboo’s copies, but does not automatically delete original posts,
              comments, or messages hosted independently by Facebook, Instagram, WhatsApp, or
              TikTok.
            </li>
          </ul>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="contact-privacy" heading="6. Privacy & Support Contact">
        <p>
          Selliboo is operated by <strong>Impulse Studio Limited</strong>. If you have questions
          about data deletion, third-party disconnection, or your rights under the Nigeria Data
          Protection Act 2023, contact:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Privacy Officer:</strong>{" "}
            <a href="mailto:privacy@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              privacy@selliboo.com.ng
            </a>
          </li>
          <li>
            <strong>General Support:</strong>{" "}
            <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              info@selliboo.com.ng
            </a>
          </li>
          <li>
            <strong>Self-Service Deletion Portal:</strong>{" "}
            <Link to="/delete-account" className="font-semibold text-[#6039F5] hover:underline">
              /delete-account
            </Link>
          </li>
        </ul>
      </LegalSection>
    </LegalDocumentLayout>
  );
}
