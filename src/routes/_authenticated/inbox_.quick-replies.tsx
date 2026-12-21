import { useMemo, useState, type FormEvent } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, Search, Settings, Trash2, Zap } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { OptionMenu } from "@/components/inbox-ui";
import { fetchInboxWorkspace, saveQuickReplies } from "@/lib/storefront-sync";
import type { InboxQuickReply } from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/inbox_/quick-replies")({
  head: () => ({
    meta: [
      { title: "Quick Replies · Inbox · selliboo" },
      {
        name: "description",
        content: "Create and manage fast saved replies for common customer questions.",
      },
    ],
  }),
  component: InboxQuickRepliesPage,
});

function InboxQuickRepliesPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const { data: workspaceData, isLoading } = useQuery({
    queryKey: ["inboxWorkspace"],
    queryFn: fetchInboxWorkspace,
  });

  const quickReplies: InboxQuickReply[] = useMemo(
    () => workspaceData?.workspace?.quickReplies ?? [],
    [workspaceData?.workspace?.quickReplies],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return quickReplies;
    return quickReplies.filter(
      (item) => item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q),
    );
  }, [quickReplies, search]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? "" : cur)), 3000);
  };

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    setSaving(true);
    try {
      const next: InboxQuickReply[] = [
        ...quickReplies,
        {
          id: `qr_${Date.now().toString(36)}`,
          title: title.trim(),
          body: body.trim(),
          channel: "all",
        },
      ];
      const res = await saveQuickReplies(next);
      if (res.error) {
        showNotice(res.error);
        return;
      }
      setTitle("");
      setBody("");
      await qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      showNotice("Quick reply saved");
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not save quick reply");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(item: InboxQuickReply) {
    try {
      const next = quickReplies.filter((q) => q.id !== item.id);
      const res = await saveQuickReplies(next);
      if (res.error) {
        showNotice(res.error);
        return;
      }
      await qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
      showNotice(`Deleted "${item.title}"`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Could not delete quick reply");
    }
  }

  async function handleCopy(item: InboxQuickReply) {
    try {
      await navigator.clipboard.writeText(item.body);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 2000);
    } catch {
      showNotice("Could not copy automatically");
    }
  }

  return (
    <AppShell
      title="Quick replies"
      intro="Save answers for delivery fees, bank details, and pickup hours so your team can reply in one tap."
      compactHeader
      inlineHeaderAction
      headerAction={
        <div className="flex items-center gap-2">
          <Link
            to="/inbox"
            aria-label="Back to Inbox"
            title="Back to Inbox"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </Link>
          <OptionMenu
            label="Quick replies options"
            buttonClassName="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
            items={[
              {
                id: "templates",
                label: "Messenger utility templates",
                icon: <Settings size={15} />,
                onSelect: () => {
                  void navigate({ to: "/settings", search: { tab: "templates" } });
                },
              },
            ]}
          />
        </div>
      }
    >
      <div className="mx-auto max-w-2xl space-y-5">
        {notice && (
          <div
            role="status"
            className="rounded-xl bg-[#16132B] px-4 py-2.5 text-xs font-medium text-white"
          >
            {notice}
          </div>
        )}

        {/* Create Quick Reply Form */}
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3"
        >
          <h2 className="text-sm font-bold text-[#16132B]">New quick reply</h2>
          <input
            type="text"
            required
            placeholder="Title (e.g. Pickup address & hours)"
            aria-label="Quick reply title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="field"
          />
          <textarea
            rows={3}
            required
            placeholder="Write the exact message you want to insert with one tap…"
            aria-label="Quick reply message"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="field"
          />
          <button
            type="submit"
            disabled={saving || !title.trim() || !body.trim()}
            className="btn btn-primary w-full gap-2 sm:w-auto"
          >
            <Zap size={15} aria-hidden="true" />
            <span>{saving ? "Saving…" : "Save quick reply"}</span>
          </button>
        </form>

        {/* Search & Saved List */}
        <section
          aria-label="Saved quick replies"
          className="overflow-hidden rounded-2xl border border-[#E5E2F5] bg-white"
        >
          <div className="flex flex-col gap-3 border-b border-[#F1EFF9] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <h2 className="text-sm font-bold text-[#16132B]">
              Saved replies ({quickReplies.length})
            </h2>
            <div className="relative sm:w-64">
              <Search
                size={14}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
              />
              <input
                type="search"
                aria-label="Search quick replies"
                placeholder="Search saved replies…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] pl-8 pr-3 text-xs text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {isLoading ? (
            <div className="p-4 space-y-2.5">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-xl bg-[#F7F6FC]" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center">
              <Zap size={24} className="mx-auto text-[#6039F5]" aria-hidden="true" />
              <p className="mt-2.5 text-sm font-semibold text-[#16132B]">
                {search ? "No quick replies match your search" : "No quick replies yet"}
              </p>
              <p className="mt-1 text-xs text-[#524E6E]">
                Add one above and insert it into any chat from the + menu.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#F1EFF9]">
              {filtered.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-3 px-4 py-3.5 sm:px-5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#16132B]">{item.title}</p>
                    <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-[#524E6E]">
                      {item.body}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`Copy ${item.title}`}
                      title="Copy text"
                      onClick={() => void handleCopy(item)}
                      className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                    >
                      {copiedId === item.id ? (
                        <Check size={16} className="text-[#16A34A]" aria-hidden="true" />
                      ) : (
                        <Copy size={16} aria-hidden="true" />
                      )}
                    </button>
                    <OptionMenu
                      label={`Options for ${item.title}`}
                      items={[
                        {
                          id: "delete",
                          label: "Delete quick reply",
                          icon: <Trash2 size={15} />,
                          tone: "danger",
                          onSelect: () => {
                            void handleDelete(item);
                          },
                        },
                      ]}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
