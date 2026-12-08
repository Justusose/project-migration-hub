import { useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MessageSquarePlus, Phone, Send } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { getChannelAccent } from "@/lib/inbox-helpers";

export const Route = createFileRoute("/_authenticated/inbox_/new")({
  head: () => ({
    meta: [
      { title: "New Chat · Inbox · selliboo" },
      {
        name: "description",
        content: "Start a new WhatsApp, Instagram, Facebook, or Website customer chat in Inbox.",
      },
    ],
  }),
  component: NewInboxChatPage,
});

const CHANNEL_OPTIONS = [
  { id: "WhatsApp", label: "WhatsApp", note: "Send or open directly in WhatsApp" },
  { id: "Instagram", label: "Instagram", note: "Log & reply to IG DM conversations" },
  { id: "Facebook", label: "Facebook", note: "Messenger customer conversations" },
  { id: "Website", label: "Website", note: "Storefront inquiries & walk-ins" },
] as const;

function NewInboxChatPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [channel, setChannel] = useState<string>("WhatsApp");
  const [firstMsg, setFirstMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () => {
      const { data, error } = await supabase.from("customers").select("id,name,phone,notes");
      if (error) throw error;
      return data;
    },
  });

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
      const { data, error } = await supabase
        .from("conversations")
        .insert({ customer_name: cleanName, channel, mode: "you" })
        .select()
        .single();

      if (error || !data) {
        setErrorMsg(error?.message || "Could not create conversation.");
        return;
      }

      if (firstMsg.trim()) {
        await supabase.from("messages").insert({
          conversation_id: data.id,
          sender: "customer",
          body: firstMsg.trim(),
        });
      }

      if (phone.trim()) {
        const existing = customers.find(
          (c) => c.name.trim().toLowerCase() === cleanName.toLowerCase(),
        );
        if (existing) {
          await supabase.from("customers").update({ phone: phone.trim() }).eq("id", existing.id);
        } else {
          await supabase
            .from("customers")
            .insert({ name: cleanName, phone: phone.trim(), channel });
        }
      }

      await qc.invalidateQueries({ queryKey: ["conversations"] });
      await qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
      await qc.invalidateQueries({ queryKey: ["customerPhones"] });
      await qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });

      void navigate({ to: "/inbox", search: { chat: data.id } });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not create conversation.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppShell
      title="New chat"
      intro="Start a new customer conversation or log an incoming inquiry into your Inbox."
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
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="rounded-2xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center gap-3 border-b border-[#F1EFF9] pb-4">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#F2EEFE] text-[#6039F5]">
              <MessageSquarePlus size={20} aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#16132B]">Customer conversation</h2>
              <p className="text-xs text-[#524E6E]">
                Choose a channel and jump straight into the chat screen.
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

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-[#16132B]">Customer name</span>
            <input
              type="text"
              required
              autoFocus
              placeholder="e.g. Chidi Okonkwo"
              value={name}
              onChange={(e) => setName(e.target.value)}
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
                    aria-pressed={active}
                    onClick={() => setChannel(opt.id)}
                    className={`flex min-h-[58px] items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                      active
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
              Customer&apos;s first message (optional)
            </span>
            <textarea
              rows={3}
              placeholder="Paste or type what they asked so it appears in the thread…"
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
      </div>
    </AppShell>
  );
}
