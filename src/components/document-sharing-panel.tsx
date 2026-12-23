import { useState } from "react";
import { Ban, Copy, Link2, RefreshCw } from "lucide-react";
import { manageDocumentLinks } from "@/lib/storefront-sync";

/** Merchant controls for the customer-facing invoice/receipt links of one order. */
export function DocumentSharingPanel({
  documentKey,
  orderNumber,
}: {
  documentKey: string;
  orderNumber?: number | undefined;
}) {
  const [busy, setBusy] = useState<"revoke" | "regenerate" | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);
  const [links, setLinks] = useState<{ invoiceUrl?: string; receiptUrl?: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function run(action: "revoke" | "regenerate") {
    setConfirmingRevoke(false);
    setBusy(action);
    setNote(null);
    const res = await manageDocumentLinks({
      action,
      key: documentKey,
      ...(orderNumber !== undefined ? { orderNumber } : {}),
    });
    setBusy(null);
    if (res.error) {
      setNote(res.error);
      return;
    }
    if (action === "revoke") {
      setLinks(null);
      setNote("All shared links for this order are now cancelled.");
    } else {
      setLinks({ ...(res.invoiceUrl ? { invoiceUrl: res.invoiceUrl } : {}), receiptUrl: res.receiptUrl ?? null });
      setNote("Old links cancelled. Send the new link below to your customer.");
    }
  }

  function copy(url: string) {
    void navigator.clipboard?.writeText(url).then(
      () => setNote("Link copied."),
      () => setNote(url),
    );
  }

  return (
    <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs space-y-2">
      <div className="flex items-center gap-1.5 font-semibold text-[#16132B]">
        <Link2 className="h-3.5 w-3.5" aria-hidden="true" /> Customer document links
      </div>
      <p className="text-[#524E6E]">
        Shared invoice links expire after 30 days, receipts after 180 days. Cancel them any time.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void run("regenerate")}
          className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3 font-semibold text-[#6039F5] hover:bg-[#F2EEFE] disabled:opacity-60"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {busy === "regenerate" ? "Creating…" : "Create new link"}
        </button>
        {confirmingRevoke ? (
          <>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run("revoke")}
              className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg bg-[#B42318] px-3 font-semibold text-white hover:bg-[#912018] disabled:opacity-60"
            >
              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
              {busy === "revoke" ? "Cancelling…" : "Confirm cancel"}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setConfirmingRevoke(false)}
              className="min-h-[36px] inline-flex items-center rounded-lg border border-[#C6C0DE] bg-white px-3 font-semibold text-[#524E6E] hover:bg-[#F1EFF9]"
            >
              Keep links
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => setConfirmingRevoke(true)}
            className="min-h-[36px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
          >
            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
            {busy === "revoke" ? "Cancelling…" : "Cancel shared links"}
          </button>
        )}
      </div>
      {links?.invoiceUrl && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => copy(links.invoiceUrl!)} className="min-h-[32px] inline-flex items-center gap-1 rounded-md bg-white px-2.5 font-semibold text-[#16132B] border border-[#E5E2F5]">
            <Copy className="h-3 w-3" aria-hidden="true" /> Copy invoice link
          </button>
          {links.receiptUrl && (
            <button type="button" onClick={() => copy(links.receiptUrl!)} className="min-h-[32px] inline-flex items-center gap-1 rounded-md bg-white px-2.5 font-semibold text-[#16132B] border border-[#E5E2F5]">
              <Copy className="h-3 w-3" aria-hidden="true" /> Copy receipt link
            </button>
          )}
          <a
            href={`https://wa.me/?text=${encodeURIComponent(links.receiptUrl || links.invoiceUrl)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[32px] inline-flex items-center rounded-md bg-[#25D366] px-2.5 font-semibold text-white"
          >
            Send on WhatsApp
          </a>
        </div>
      )}
      {note && <p role="status" className="text-[#524E6E] break-all">{note}</p>}
    </div>
  );
}
