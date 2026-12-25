import { useMemo, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink, MessageSquarePlus, Phone, Send, UserCheck } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { fetchAllRowsPaged, getChannelAccent } from "@/lib/inbox-helpers";
import { createNewInboxChat, fetchInboxWorkspaceStrict } from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/inbox_/new")({
  head: () => ({
    meta: [
      { title: "New Chat · Inbox · selliboo" },
      {
        name: "description",
        content: "Start a new WhatsApp, Instagram, Facebook, TikTok, or Website customer chat in Inbox.",
      },
    ],
  }),
  component: NewInboxChatPage,
});

type NewChatChannel = "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | "Website";

function buildChannelOptions(tiktokDmEnabled: boolean): ReadonlyArray<{
  id: NewChatChannel;
  label: string;
  note: string;
  disabled: boolean;
}> {
  return [
    { id: "WhatsApp", label: "WhatsApp", note: "Send or open directly in WhatsApp", disabled: false },
    { id: "Instagram", label: "Instagram", note: "Reply to IG DM conversations", disabled: false },
    { id: "Facebook", label: "Facebook", note: "Messenger customer conversations", disabled: false },
    {
      id: "TikTok",
      label: tiktokDmEnabled ? "TikTok" : "TikTok (DMs inactive)",
      note: tiktokDmEnabled
        ? "Reply to TikTok Business DM conversations"
        : "Requires TikTok Messaging API approval · Posting & comments active",
      disabled: !tiktokDmEnabled,
    },
    { id: "Website", label: "Website", note: "Storefront inquiries & walk-ins", disabled: false },
  ];
}

function NewInboxChatPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [existingCustomerId, setExistingCustomerId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [channel, setChannel] = useState<NewChatChannel>("WhatsApp");
  const [firstMsg, setFirstMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [handoffState, setHandoffState] = useState<{
    conversationId: string;
    customerName: string;
    channel: string;
    replyError?: string | undefined;
    whatsappUrl?: string | null | undefined;
  } | null>(null);

  const { data: workspaceData } = useQuery({
    queryKey: ["inboxWorkspace"],
    queryFn: fetchInboxWorkspaceStrict,
    staleTime: 60_000,
  });

  const tiktokSlot = workspaceData?.channels?.tiktokBusiness ?? workspaceData?.channels?.tiktok;
  const CHANNEL_OPTIONS = useMemo(
    () => buildChannelOptions(Boolean(tiktokSlot?.messagingEnabled)),
    [tiktokSlot?.messagingEnabled],
  );

  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () =>
      fetchAllRowsPaged(() =>
        supabase.from("customers").select("id,name,phone,notes").order("name", { ascending: true }),
      ),
  });

  const sortedCustomers = useMemo(
    () => [...customers].sort((a, b) => a.name.localeCompare(b.name)),
    [customers],
  );

  function handleSelectExistingCustomer(customerId: string) {
    setExistingCustomerId(customerId);
    if (!customerId) return;
    const found = sortedCustomers.find((c) => c.id === customerId);
    if (found) {
      setName(found.name);
      if (found.phone) setPhone(found.phone);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMsg("Enter the customer's name to start a conversation.");
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await createNewInboxChat({
        customerName: cleanName,
        phone: phone.trim() || undefined,
        channel,
        firstMessage: firstMsg.trim() || undefined,
        existingCustomerId: existingCustomerId || undefined,
      });

      if (!res.ok || !res.conversation) {
        setErrorMsg(res.error || "Could not create conversation.");
        return;
      }

      await qc.invalidateQueries({ queryKey: ["conversations"] });
      await qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
      await qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      await qc.invalidateQueries({ queryKey: ["customerPhones"] });
      await qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });

      const needsHandoff =
        Boolean(res.replyError) ||
        (Boolean(res.whatsappUrl) && res.delivery?.status !== "sent");

      if (needsHandoff) {
        setHandoffState({
          conversationId: res.conversation.id,
          customerName: res.conversation.customer_name,
          channel: res.conversation.channel,
          replyError: res.replyError,
          whatsappUrl: res.whatsappUrl,
        });
        return;
      }

      void navigate({ to: "/inbox", search: { chat: res.conversation.id } });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not create conversation.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell
      title="New chat"
      intro="Start a new customer conversation or send the first outbound reply from your Inbox."
      compactHeader
      inlineHeaderAction
      headerAction={
        <Link
          to="/inbox"
          aria-label="Back to Inbox"
          title="Back to Inbox"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </Link>
      }
    >
      <div className="mx-auto max-w-xl">
        {handoffState ? (
          <div className="space-y-4 rounded-2xl border border-[#FDE68A] bg-white p-5 sm:p-6">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-[#16132B]">
                Chat started with {handoffState.customerName}
              </h2>
              <p className="text-xs text-[#524E6E]">
                The conversation was created on {handoffState.channel}, but your first message needs
                attention before leaving this page.
              </p>
            </div>

            {handoffState.replyError && (
              <div
                role="alert"
                className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
              >
                {handoffState.replyError}
              </div>
            )}

            {handoffState.whatsappUrl && (
              <div className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-3 text-xs text-[#065F46]">
                <p className="font-semibold">Ready to send via WhatsApp app</p>
                <a
                  href={handoffState.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 font-bold text-[#047857] hover:underline"
                >
                  <span>Open WhatsApp</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setHandoffState(null);
                  setName("");
                  setPhone("");
                  setFirstMsg("");
                  setExistingCustomerId("");
                }}
                className="btn btn-ghost"
              >
                Start another
              </button>
              <Link
                to="/inbox"
                search={{ chat: handoffState.conversationId }}
                className="btn btn-primary"
              >
                Open conversation
              </Link>
            </div>
          </div>
        ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-5 rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6"
        >
          <div className="flex items-center gap-3 border-b border-[#F1EFF9] pb-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#F2EEFE] text-[#6039F5]">
              <MessageSquarePlus size={20} aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#16132B]">Customer conversation</h2>
              <p className="text-xs text-[#524E6E]">
                Link an existing CRM profile or add a new customer and jump straight into chat.
              </p>
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-medium text-[#991B1B]"
            >
              {errorMsg}
            </div>
          )}

          {sortedCustomers.length > 0 && (
            <label className="block space-y-1.5">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#16132B]">
                <UserCheck size={13} className="text-[#6039F5]" aria-hidden="true" />
                <span>Existing customer (optional)</span>
              </span>
              <select
                aria-label="Pick existing CRM customer"
                value={existingCustomerId}
                onChange={(e) => handleSelectExistingCustomer(e.target.value)}
                className="field"
              >
                <option value="">Create new customer profile</option>
                {sortedCustomers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.phone ? ` · ${c.phone}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-[#16132B]">Customer name</span>
            <input
              type="text"
              required
              autoFocus
              placeholder="e.g. Chidi Okonkwo"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (existingCustomerId) {
                  const chosen = sortedCustomers.find((c) => c.id === existingCustomerId);
                  if (chosen && chosen.name !== e.target.value) {
                    setExistingCustomerId("");
                  }
                }
              }}
              className="field"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[#16132B]">
              <Phone size={13} className="text-[#524E6E]" aria-hidden="true" />
              <span>WhatsApp / phone (optional)</span>
            </span>
            <input
              type="tel"
              placeholder="0803 123 4567"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="field font-mono"
            />
          </label>

          <div className="space-y-2">
            <span className="block text-xs font-semibold text-[#16132B]">Channel</span>
            <div className="grid grid-cols-2 gap-2.5" role="group" aria-label="Select channel">
              {CHANNEL_OPTIONS.map((opt) => {
                const active = channel === opt.id;
                const accent = getChannelAccent(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={opt.disabled}
                    aria-pressed={active}
                    onClick={() => {
                      if (!opt.disabled) setChannel(opt.id);
                    }}
                    className={`flex min-h-[58px] items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                      opt.disabled
                        ? "cursor-not-allowed border-[#E5E2F5] bg-[#FAF9FE] opacity-65"
                        : active
                          ? "border-[#6039F5] bg-[#F7F6FC]"
                          : "border-[#E5E2F5] bg-white hover:border-[#C6C0DE]"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white ${accent.badgeBg}`}
                    >
                      {accent.shortLabel}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[#16132B]">
                        {opt.label}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-[#524E6E]">
                        {opt.note}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-[#16132B]">
              First outbound message (optional)
            </span>
            <textarea
              rows={3}
              placeholder="Write a welcome or follow-up message to send immediately on this channel…"
              value={firstMsg}
              onChange={(e) => setFirstMsg(e.target.value)}
              className="field"
            />
          </label>

          <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
            <Link to="/inbox" className="btn btn-ghost">
              Cancel
            </Link>
            <button type="submit" disabled={saving} className="btn btn-primary gap-2">
              <Send size={15} aria-hidden="true" />
              <span>{saving ? "Starting chat…" : "Start chat"}</span>
            </button>
          </div>
        </form>
        )}
      </div>
    </AppShell>
  );
}
