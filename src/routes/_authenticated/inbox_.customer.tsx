import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  CreditCard,
  ExternalLink,
  Lock,
  MessageCircle,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  UserCheck,
  Users,
} from "lucide-react";
import { AppShell, naira } from "@/components/app-shell";
import { CustomerAvatar, OptionMenu } from "@/components/inbox-ui";
import { supabase } from "@/integrations/supabase/client";
import {
  computeResponseStats,
  createOrderWithRetry,
  fetchAllRowsPaged,
  fetchNextOrderNumberAtomic,
  formatDurationMinutes,
  matchOrdersForThread,
  ORDER_STATUS_LABEL,
  resolveThreadCustomerClient,
  THREAD_STATUS_LABEL,
} from "@/lib/inbox-helpers";
import { fetchConversationPolicy, fetchScopedContactProfile } from "@/lib/meta-sync";
import {
  fetchInboxWorkspace,
  linkInboxCustomer,
  saveThreadMeta,
  sendInboxMessage,
} from "@/lib/storefront-sync";
import {
  isPaidRevenueStatus,
  normalizeNigerianWhatsApp,
  type ThreadStatusLabel,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/inbox_/customer")({
  validateSearch: (search: Record<string, unknown>): { chat?: string } => {
    const raw = search["chat"];
    return typeof raw === "string" && raw.trim() ? { chat: raw.trim() } : {};
  },
  head: () => ({
    meta: [
      { title: "Customer Info · Inbox · selliboo" },
      {
        name: "description",
        content:
          "Customer contact info, orders, Paystack payment links, internal notes, and Meta messaging status.",
      },
    ],
  }),
  component: InboxCustomerPage,
});

function InboxCustomerPage() {
  const { chat: chatId } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [phoneInput, setPhoneInput] = useState("");
  const [editingPhone, setEditingPhone] = useState(false);
  const [noteBuffer, setNoteBuffer] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [orderProdId, setOrderProdId] = useState("");
  const [orderQty, setOrderQty] = useState("1");
  const [sendingPayLinkOrderId, setSendingPayLinkOrderId] = useState<string | null>(null);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const say = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? "" : cur)), 3200);
  };

  const { data: convo, isLoading: convoLoading } = useQuery({
    queryKey: ["inboxCustomerConvo", chatId],
    enabled: Boolean(chatId),
    queryFn: async () => {
      if (!chatId) return null;
      const { data, error } = await supabase
        .from("conversations")
        .select("*")
        .eq("id", chatId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const { data: threadMsgs = [] } = useQuery({
    queryKey: ["inboxCustomerMsgs", chatId],
    enabled: Boolean(chatId),
    queryFn: async () => {
      if (!chatId) return [];
      const { data, error } = await supabase
        .from("messages")
        .select("id,conversation_id,sender,body,created_at")
        .eq("conversation_id", chatId)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });

  const { data: allOrders = [] } = useQuery({
    queryKey: ["orders"],
    queryFn: async () =>
      fetchAllRowsPaged(
        () => supabase.from("orders").select("*").order("created_at", { ascending: false }),
        { pageSize: 1000, maxRows: 5000 },
      ),
  });

  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () =>
      fetchAllRowsPaged(() => supabase.from("products").select("*").order("created_at")),
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["customerPhones"],
    queryFn: async () =>
      fetchAllRowsPaged(() =>
        supabase.from("customers").select("id,name,phone,notes").order("name", { ascending: true }),
      ),
  });

  const { data: workspaceData } = useQuery({
    queryKey: ["inboxWorkspace"],
    queryFn: fetchInboxWorkspace,
  });

  const workspace = workspaceData?.workspace;
  const staffList = workspace?.staff ?? [];
  const meta = convo ? workspace?.threadMeta[convo.id] : undefined;
  const threadStatus: ThreadStatusLabel =
    meta?.statusLabel ?? (convo?.mode === "you" ? "needs_action" : "handled");

  const customerResolution = useMemo(() => {
    if (!convo) {
      return {
        customer: null,
        ambiguousMatches: [] as (typeof customers)[number][],
        matchedBy: "none" as const,
      };
    }
    return resolveThreadCustomerClient({
      customerName: convo.customer_name,
      boundCustomerId: meta?.customerId,
      customers,
    });
  }, [convo, meta?.customerId, customers]);

  const customerRecord = customerResolution.customer;

  const customerOrders = useMemo(() => {
    if (!convo) return [];
    return matchOrdersForThread({
      customerId: customerRecord?.id ?? null,
      customerName: convo.customer_name,
      isAmbiguousName: customerResolution.matchedBy === "ambiguous",
      orders: allOrders as Array<
        (typeof allOrders)[number] & { customer_id?: string | null | undefined }
      >,
    });
  }, [convo, customerRecord?.id, customerResolution.matchedBy, allOrders]);

  const phone = customerRecord?.phone || "";
  const waDigits = normalizeNigerianWhatsApp(phone);
  const directWaUrl = waDigits ? `https://wa.me/${waDigits}` : null;
  const stats = useMemo(() => computeResponseStats(threadMsgs), [threadMsgs]);

  const lastCustomerMsgAt = useMemo(() => {
    const custMsgs = threadMsgs.filter((m) => m.sender === "customer");
    return custMsgs.length > 0 ? custMsgs[custMsgs.length - 1]?.created_at : undefined;
  }, [threadMsgs]);

  const isMetaChannel =
    convo?.channel === "Facebook" ||
    convo?.channel === "Instagram" ||
    convo?.channel === "WhatsApp";

  const { data: metaPolicyData } = useQuery({
    queryKey: [
      "metaInboxPolicy",
      convo?.id,
      convo?.channel,
      convo?.customer_name,
      lastCustomerMsgAt,
    ],
    enabled: Boolean(convo && isMetaChannel),
    queryFn: async () => {
      if (!convo || !isMetaChannel) return null;
      const res = await fetchConversationPolicy({
        channel: convo.channel as "Facebook" | "Instagram" | "WhatsApp",
        customerName: convo.customer_name,
        ...(lastCustomerMsgAt ? { lastCustomerMessageAt: lastCustomerMsgAt } : {}),
      });
      return res.ok ? (res.data ?? null) : null;
    },
  });

  const {
    data: scopedProfileData,
    isFetching: refreshingScopedProfile,
    refetch: refetchScopedProfile,
  } = useQuery({
    queryKey: ["metaScopedProfile", convo?.id, convo?.channel, convo?.customer_name],
    enabled: Boolean(convo && isMetaChannel),
    queryFn: async () => {
      if (!convo || !isMetaChannel) return null;
      const provider = convo.channel.toLowerCase() as "facebook" | "instagram" | "whatsapp";
      const res = await fetchScopedContactProfile({
        provider,
        customerName: convo.customer_name,
      });
      return res.ok ? (res.data?.profile ?? null) : null;
    },
  });

  useEffect(() => {
    if (!convo) return;
    setNoteBuffer(meta?.internalNote ?? "");
    setPhoneInput(phone);
    setEditingPhone(false);
  }, [convo, meta?.internalNote, phone]);

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ["inboxCustomerConvo", chatId] });
    void qc.invalidateQueries({ queryKey: ["inboxCustomerMsgs", chatId] });
    void qc.invalidateQueries({ queryKey: ["conversations"] });
    void qc.invalidateQueries({ queryKey: ["allInboxMessages"] });
    void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void qc.invalidateQueries({ queryKey: ["customerPhones"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
    void qc.invalidateQueries({ queryKey: ["inboxNeedsCount"] });
  };

  async function handleSavePhone() {
    if (!convo || !phoneInput.trim()) {
      say("Enter a WhatsApp number");
      return;
    }
    const nextPhone = phoneInput.trim();
    if (customerRecord) {
      const { error } = await supabase
        .from("customers")
        .update({ phone: nextPhone })
        .eq("id", customerRecord.id);
      if (error) {
        say(error.message || "Could not save WhatsApp number");
        return;
      }
    } else {
      const { data: created, error: insertErr } = await supabase
        .from("customers")
        .insert({ name: convo.customer_name, phone: nextPhone, channel: convo.channel })
        .select("id")
        .single();
      if (insertErr || !created?.id) {
        say(insertErr?.message || "Could not save WhatsApp number");
        return;
      }
      const linkRes = await linkInboxCustomer({
        conversationId: convo.id,
        customerId: created.id,
      });
      if (!linkRes.ok) {
        say(linkRes.error || "Number saved, but could not link customer profile");
        setEditingPhone(false);
        refreshAll();
        return;
      }
    }
    setEditingPhone(false);
    refreshAll();
    say("WhatsApp number saved");
  }

  async function handleSaveNote() {
    if (!convo) return;
    setSavingNote(true);
    const res = await saveThreadMeta({
      conversationId: convo.id,
      internalNote: noteBuffer,
    });
    setSavingNote(false);
    if (res.error) {
      say(res.error);
      return;
    }
    refreshAll();
    say("Internal note saved");
  }

  async function handleStatusChange(nextStatus: ThreadStatusLabel) {
    if (!convo) return;
    const dbMode = nextStatus === "needs_action" ? "you" : "oja";
    const { error: modeErr } = await supabase
      .from("conversations")
      .update({ mode: dbMode })
      .eq("id", convo.id);
    if (modeErr) {
      say(modeErr.message || "Could not update conversation status");
      return;
    }
    const metaRes = await saveThreadMeta({ conversationId: convo.id, statusLabel: nextStatus });
    if (metaRes.error) {
      say(metaRes.error);
      refreshAll();
      return;
    }
    refreshAll();
    say(`Marked as ${THREAD_STATUS_LABEL[nextStatus]}`);
  }

  async function handleAssignStaff(assignedToId: string) {
    if (!convo) return;
    const res = await saveThreadMeta({ conversationId: convo.id, assignedToId });
    if (res.error) {
      say(res.error);
      return;
    }
    refreshAll();
    const staffNameFound = staffList.find((s) => s.id === assignedToId)?.name;
    say(staffNameFound ? `Assigned to ${staffNameFound}` : "Conversation unassigned");
  }

  async function handleOrderStatusChange(orderId: string, status: string) {
    const { error } = await supabase.from("orders").update({ status }).eq("id", orderId);
    if (error) {
      say(error.message);
      return;
    }
    refreshAll();
    say(`Order marked ${ORDER_STATUS_LABEL[status] || status}`);
  }

  async function handleSendPaystackLink(ord: (typeof allOrders)[number]) {
    if (!convo) return;
    setSendingPayLinkOrderId(ord.id);
    try {
      const baseMsg = `Hello ${convo.customer_name}, here is your payment link for Order #${ord.order_number} (${ord.items}, ${naira(ord.total)}).`;
      const res = await sendInboxMessage({
        conversationId: convo.id,
        body: baseMsg,
        attachPaystackLink: true,
        orderNumber: ord.order_number,
        itemsSummary: ord.items,
        amount: ord.total,
      });
      if (!res.ok) {
        say(res.error || "Could not prepare payment link");
        return;
      }

      if (res.whatsappUrl && !res.sentExternally) {
        setLastWaUrl(res.whatsappUrl);
      }
      refreshAll();
      say(
        res.sentExternally
          ? `Paystack link sent via ${convo.channel} & logged`
          : "Paystack link added to chat — tap Open WhatsApp if needed",
      );
    } finally {
      setSendingPayLinkOrderId(null);
    }
  }

  async function handleCreateOrder() {
    if (!convo) return;
    const prod = products.find((p) => p.id === orderProdId) ?? products[0];
    if (!prod) {
      say("Add products on the Catalog page first");
      return;
    }
    const qty = Math.max(1, parseInt(orderQty, 10) || 1);
    const total = prod.price * qty;
    const customerId = customerRecord?.id ?? null;

    const outcome = await createOrderWithRetry({
      allocateOrderNumber: () =>
        fetchNextOrderNumberAtomic(
          supabase as unknown as {
            rpc?: (
              fn: string,
              args?: Record<string, unknown>,
            ) => PromiseLike<{
              data: unknown;
              error: { code?: string; message: string } | null;
            }>;
          },
        ),
      getLatestOrderNumber: async () => {
        const { data: latest, error } = await supabase
          .from("orders")
          .select("order_number")
          .order("order_number", { ascending: false })
          .limit(1);
        if (error) throw error;
        return latest?.[0]?.order_number ?? 1000;
      },
      insertOrder: async (orderNumber) => {
        const insertPayload = {
          order_number: orderNumber,
          customer_name: convo.customer_name,
          ...(customerId ? { customer_id: customerId } : {}),
          items: `${qty} × ${prod.name}`,
          total,
          status: "awaiting",
          channel: convo.channel,
        };
        const { error } = await supabase
          .from("orders")
          .insert(insertPayload as never);
        return { error };
      },
    });
    if (!outcome.ok) {
      say(outcome.error);
      return;
    }
    setNewOrderOpen(false);
    setOrderQty("1");
    refreshAll();
    say(`Order #${outcome.orderNumber} created`);
  }

  const totalSpent = customerOrders
    .filter((o) => isPaidRevenueStatus(o.status))
    .reduce((s, o) => s + o.total, 0);

  return (
    <AppShell
      title={convo ? convo.customer_name : "Customer info"}
      intro="Contact profile, orders, payment links, and team notes."
      compactHeader
      inlineHeaderAction
      headerAction={
        <div className="flex items-center gap-2">
          <Link
            to="/inbox"
            search={chatId ? { chat: chatId } : {}}
            aria-label="Back to chat"
            title="Back to chat"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </Link>
          <OptionMenu
            label="Customer page options"
            buttonClassName="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#FAF9FE]"
            items={[
              {
                id: "customers",
                label: "All customers",
                icon: <UserCheck size={15} />,
                onSelect: () => {
                  void navigate({ to: "/customers" });
                },
              },
              {
                id: "orders",
                label: "All orders",
                icon: <ShoppingBag size={15} />,
                onSelect: () => {
                  void navigate({ to: "/orders" });
                },
              },
              {
                id: "team",
                label: "Manage team",
                icon: <Users size={15} />,
                onSelect: () => {
                  void navigate({ to: "/inbox/team" });
                },
              },
            ]}
          />
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-4 rounded-xl bg-[#16132B] px-4 py-2.5 text-xs font-medium text-white"
        >
          {toast}
        </div>
      )}

      {convoLoading ? (
        <div className="mx-auto max-w-2xl space-y-3">
          <div className="h-36 animate-pulse rounded-2xl bg-white border border-[#E5E2F5]" />
          <div className="h-44 animate-pulse rounded-2xl bg-white border border-[#E5E2F5]" />
        </div>
      ) : !convo ? (
        <div className="mx-auto max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-8 text-center">
          <p className="text-sm font-bold text-[#16132B]">No customer selected</p>
          <p className="mt-1 text-xs text-[#524E6E]">
            Open any chat in Inbox and tap the customer&apos;s name to view their profile and
            orders.
          </p>
          <Link to="/inbox" className="btn btn-primary btn-sm mt-4">
            Go to Inbox
          </Link>
        </div>
      ) : (
        <div className="mx-auto max-w-2xl space-y-4">
          {/* Contact Identity Hero Card (WhatsApp Contact Info feel) */}
          <section className="rounded-2xl border border-[#E5E2F5] bg-white p-5 text-center">
            <div className="flex justify-center">
              <CustomerAvatar name={convo.customer_name} channel={convo.channel} size="lg" />
            </div>
            <h2 className="mt-3 text-lg font-bold text-[#16132B]">{convo.customer_name}</h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              <span>{convo.channel}</span>
              {phone && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-[#9B95B8]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-[#16132B]">{phone}</span>
                </>
              )}
            </p>

            {/* Primary 1-tap actions */}
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <Link
                to="/inbox"
                search={{ chat: convo.id }}
                className="btn btn-primary btn-sm gap-1.5"
              >
                <MessageCircle size={14} aria-hidden="true" />
                <span>Back to chat</span>
              </Link>
              {(lastWaUrl || directWaUrl) && (
                <a
                  href={lastWaUrl || directWaUrl || "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-ghost btn-sm gap-1.5"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  <span>Open WhatsApp</span>
                </a>
              )}
            </div>

            {/* Quick Stats */}
            <div className="mt-5 grid grid-cols-3 divide-x divide-[#F1EFF9] border-t border-[#F1EFF9] pt-4 text-center">
              <div>
                <p className="text-[11px] font-medium text-[#524E6E]">Total spent</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[#16132B] tabular-nums">
                  {naira(totalSpent)}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium text-[#524E6E]">Orders</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[#16132B] tabular-nums">
                  {customerOrders.length}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium text-[#524E6E]">First reply</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-[#16132B] tabular-nums">
                  {formatDurationMinutes(stats.firstReplyMin)}
                </p>
              </div>
            </div>
          </section>

          {/* Status, Assignee & Phone Controls */}
          <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#524E6E]">Conversation status</span>
                <select
                  aria-label="Conversation status"
                  value={threadStatus}
                  onChange={(e) => void handleStatusChange(e.target.value as ThreadStatusLabel)}
                  className="field !min-h-[42px] !text-sm"
                >
                  <option value="needs_action">Needs action</option>
                  <option value="waiting_customer">Waiting customer</option>
                  <option value="handled">Handled</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#524E6E]">Assigned staff</span>
                <select
                  aria-label="Assigned staff"
                  value={meta?.assignedToId ?? ""}
                  onChange={(e) => void handleAssignStaff(e.target.value)}
                  className="field !min-h-[42px] !text-sm"
                >
                  <option value="">Unassigned</option>
                  {staffList.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {customerResolution.matchedBy === "ambiguous" && (
              <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 space-y-2">
                <p className="text-xs font-semibold text-[#92400E]">
                  Multiple CRM customers match &ldquo;{convo.customer_name}&rdquo;. Select the exact profile:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {customerResolution.ambiguousMatches.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={async () => {
                        const res = await linkInboxCustomer({
                          conversationId: convo.id,
                          customerId: m.id,
                        });
                        if (res.ok) {
                          refreshAll();
                          say("Linked customer profile");
                        } else {
                          say(res.error || "Could not link customer");
                        }
                      }}
                      className="rounded-lg border border-[#F59E0B]/40 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#16132B] hover:bg-[#FEF3C7]"
                    >
                      {m.name} {m.phone ? `(${m.phone})` : "(no phone)"}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-[#F1EFF9] pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-[#16132B]">
                  <Phone size={13} className="text-[#6039F5]" aria-hidden="true" />
                  <span>WhatsApp number</span>
                </span>
                <button
                  type="button"
                  onClick={() => setEditingPhone((v) => !v)}
                  className="text-xs font-semibold text-[#6039F5] hover:underline"
                >
                  {phone ? (editingPhone ? "Cancel" : "Edit") : "Add number"}
                </button>
              </div>
              {!editingPhone && phone && (
                <p className="mt-1 font-mono text-sm text-[#16132B] tabular-nums">{phone}</p>
              )}
              {(editingPhone || !phone) && (
                <div className="mt-2 flex gap-2">
                  <input
                    type="tel"
                    placeholder="0803 000 0000"
                    aria-label="Customer WhatsApp number"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    className="field !min-h-[40px] flex-1 font-mono !text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSavePhone()}
                    className="btn btn-primary btn-sm shrink-0"
                  >
                    Save
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Orders Card */}
          <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#16132B]">
                <ShoppingBag size={16} className="text-[#6039F5]" aria-hidden="true" />
                <span>Orders ({customerOrders.length})</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setOrderProdId(products[0]?.id ?? "");
                  setNewOrderOpen((v) => !v);
                }}
                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
              >
                <Plus size={13} aria-hidden="true" />
                <span>{newOrderOpen ? "Close" : "New order"}</span>
              </button>
            </div>

            {newOrderOpen && (
              <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
                {products.length === 0 ? (
                  <p className="text-xs text-[#524E6E]">
                    Add products on the{" "}
                    <Link to="/catalog" className="font-semibold text-[#6039F5] underline">
                      Catalog page
                    </Link>{" "}
                    first.
                  </p>
                ) : (
                  <>
                    <select
                      aria-label="Select product"
                      value={orderProdId}
                      onChange={(e) => setOrderProdId(e.target.value)}
                      className="field !min-h-[40px] !text-xs"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({naira(p.price)})
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-3">
                      <input
                        type="number"
                        min={1}
                        aria-label="Order quantity"
                        value={orderQty}
                        onChange={(e) => setOrderQty(e.target.value)}
                        className="field !min-h-[40px] !w-24 font-mono !text-xs tabular-nums"
                      />
                      <span className="flex-1 text-right font-mono text-sm font-bold text-[#16132B] tabular-nums">
                        {naira(
                          (products.find((p) => p.id === orderProdId)?.price ?? 0) *
                            Math.max(1, parseInt(orderQty, 10) || 1),
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCreateOrder()}
                      className="btn btn-primary btn-sm w-full"
                    >
                      Create order
                    </button>
                  </>
                )}
              </div>
            )}

            {customerOrders.length === 0 ? (
              <p className="py-2 text-xs text-[#524E6E]">
                No orders yet for {convo.customer_name}. Tap &ldquo;New order&rdquo; above when they
                are ready to pay.
              </p>
            ) : (
              <div className="space-y-2.5">
                {customerOrders.map((ord) => (
                  <div
                    key={ord.id}
                    className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5 space-y-2.5"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-[#16132B] tabular-nums">
                        #{ord.order_number}
                      </span>
                      <span className="font-mono text-sm font-bold text-[#16132B] tabular-nums">
                        {naira(ord.total)}
                      </span>
                    </div>
                    <p className="text-xs text-[#28234A]">{ord.items}</p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <select
                        aria-label={`Status for order #${ord.order_number}`}
                        value={ord.status}
                        onChange={(e) => void handleOrderStatusChange(ord.id, e.target.value)}
                        className="min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                      >
                        <option value="awaiting">Awaiting payment</option>
                        <option value="paid">Paid</option>
                        <option value="delivery">In delivery</option>
                        <option value="delivered">Delivered</option>
                      </select>

                      {ord.status === "awaiting" && (
                        <button
                          type="button"
                          disabled={sendingPayLinkOrderId === ord.id}
                          onClick={() => void handleSendPaystackLink(ord)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                        >
                          <CreditCard size={13} aria-hidden="true" />
                          <span>
                            {sendingPayLinkOrderId === ord.id ? "Sending…" : "Send Paystack link"}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Internal Notes */}
          <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                <Lock size={14} className="text-[#524E6E]" aria-hidden="true" />
                <span>Internal notes</span>
              </h3>
              <span className="text-[11px] text-[#524E6E]">Private to your team</span>
            </div>
            <textarea
              rows={4}
              aria-label="Internal team note"
              placeholder="Delivery preferences, sizing, or follow-up reminders… Never sent to the customer."
              value={noteBuffer}
              onChange={(e) => setNoteBuffer(e.target.value)}
              className="field !bg-[#FFFDF7] !text-sm"
            />
            <button
              type="button"
              disabled={savingNote}
              onClick={() => void handleSaveNote()}
              className="btn btn-ghost btn-sm"
            >
              {savingNote ? "Saving note…" : "Save note"}
            </button>
          </section>

          {/* Meta Messaging Window & Scoped Profile */}
          {isMetaChannel && (metaPolicyData?.policy || scopedProfileData) && (
            <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                  <ShieldCheck size={15} className="text-[#6039F5]" aria-hidden="true" />
                  <span>Meta {convo.channel} status</span>
                </h3>
                {scopedProfileData && (
                  <button
                    type="button"
                    disabled={refreshingScopedProfile}
                    onClick={async () => {
                      const provider = convo.channel.toLowerCase() as
                        "facebook" | "instagram" | "whatsapp";
                      await fetchScopedContactProfile({
                        provider,
                        customerName: convo.customer_name,
                        refresh: true,
                      });
                      void refetchScopedProfile();
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    <RefreshCw
                      size={12}
                      className={refreshingScopedProfile ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                    <span>Refresh</span>
                  </button>
                )}
              </div>

              {metaPolicyData?.policy && (
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs">
                  <p className="font-bold text-[#16132B]">
                    {metaPolicyData.policy.recommendedMode === "standard_reply"
                      ? "24-hour standard reply window active"
                      : metaPolicyData.policy.recommendedMode === "human_agent"
                        ? "7-day Human Agent window"
                        : metaPolicyData.policy.optedOut
                          ? "Customer opted out"
                          : metaPolicyData.policy.recommendedMode === "utility_template"
                            ? "Utility template required"
                            : "Outside messaging window"}
                  </p>
                  <p className="mt-0.5 text-[#524E6E]">
                    {metaPolicyData.policy.blockedReason?.message ||
                      "Direct replies are permitted for this customer."}
                  </p>
                </div>
              )}

              {scopedProfileData && (
                <div className="text-xs text-[#524E6E] space-y-1">
                  <p className="text-[#16132B]">
                    <strong>{scopedProfileData.displayName}</strong>{" "}
                    <span className="font-mono text-[11px] text-[#524E6E]">
                      ({scopedProfileData.scopedUserId})
                    </span>
                  </p>
                  <p>
                    Profile access:{" "}
                    <span className="font-medium text-[#16132B]">
                      {scopedProfileData.profileAccessAvailable
                        ? "Live Business Asset User Profile"
                        : "Standard Scoped Fallback"}
                    </span>
                  </p>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </AppShell>
  );
}
