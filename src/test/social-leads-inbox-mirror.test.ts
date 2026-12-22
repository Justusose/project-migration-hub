import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../integrations/supabase/types";
import {
  META_GRAPH_API_VERSION,
  type MetaChannelCapabilitySnapshot,
} from "../lib/meta-permissions";
import {
  handleSocialLeadsRoute,
  mirrorSocialCommentReplyToInbox,
} from "../server/social-leads.server";
import { syncSocialInboxReplies } from "../server/social-inbox-sync.server";
import { StrictMetaWebhookPayloadSchema } from "../lib/webhook-security";
import {
  findConversationIdForCustomerIdentity,
  getTenantInboxWorkspace,
  saveTenantExternalContactIdentity,
  updateTenantSocialLeadsWorkspace,
  upsertTenantChannels,
} from "../server/storefront-store.server";

type ConvoRow = {
  id: string;
  user_id: string;
  customer_name: string;
  channel: string;
  mode: string;
  updated_at: string;
};

type MsgRow = {
  id: string;
  conversation_id: string;
  user_id: string;
  sender: string;
  body: string;
  created_at: string;
};

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

function createFakeInboxDb() {
  const conversations: ConvoRow[] = [];
  const messages: MsgRow[] = [];

  const from = (table: string) => {
    const store = table === "conversations" ? conversations : table === "messages" ? messages : [];

    const makeSelectBuilder = (filters: Array<[string, unknown]>, orderBy?: { col: string; asc: boolean }, max?: number) => {
      const apply = () => {
        let rows = (store as Array<Record<string, unknown>>).filter((r) =>
          filters.every(([k, v]) => r[k] === v),
        );
        if (orderBy) {
          rows = [...rows].sort((a, b) => {
            const av = String(a[orderBy.col] ?? "");
            const bv = String(b[orderBy.col] ?? "");
            return orderBy.asc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (typeof max === "number") rows = rows.slice(0, max);
        return rows;
      };
      const builder = {
        eq: (col: string, val: unknown) => makeSelectBuilder([...filters, [col, val]], orderBy, max),
        order: (col: string, opts?: { ascending?: boolean }) =>
          makeSelectBuilder(filters, { col, asc: opts?.ascending !== false }, max),
        limit: (n: number) => makeSelectBuilder(filters, orderBy, n),
        maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
        single: async () => {
          const first = apply()[0];
          return first ? { data: first, error: null } : { data: null, error: { message: "not_found" } };
        },
        then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
          Promise.resolve({ data: apply(), error: null }).then(resolve),
      };
      return builder;
    };

    return {
      select: (_cols: string) => makeSelectBuilder([]),
      insert: (payload: Record<string, unknown>) => {
        const now = new Date().toISOString();
        const row: Record<string, unknown> = {
          id: `${table === "conversations" ? "convo" : "msg"}_${crypto.randomUUID().slice(0, 8)}`,
          ...(table === "messages" ? { created_at: now } : {}),
          ...payload,
        };
        (store as Array<Record<string, unknown>>).push(row);
        return {
          select: (_cols: string) => ({
            single: async () => ({ data: row, error: null }),
          }),
        };
      },
      update: (patch: Record<string, unknown>) => {
        const filters: Array<[string, unknown]> = [];
        const applyUpdate = () => {
          const matched = (store as Array<Record<string, unknown>>).filter((r) =>
            filters.every(([k, v]) => r[k] === v),
          );
          for (const r of matched) Object.assign(r, patch);
          return { data: matched, error: null };
        };
        const upd = {
          eq: (col: string, val: unknown) => {
            filters.push([col, val]);
            return upd;
          },
          then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
            Promise.resolve(applyUpdate()).then(resolve),
        };
        return upd;
      },
    };
  };

  return {
    conversations,
    messages,
    client: { from } as unknown as SupabaseClient<Database>,
  };
}

function makeDeps(userId: string, db: SupabaseClient<Database>) {
  return {
    verifySupabaseUser: async () => ({ id: userId, email: `${userId}@selliboo.test` }),
    getUserScopedSupabaseClient: () => db,
    jsonResponse: (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "content-type": "application/json" },
      }),
  };
}

function makeGrantedIgSnapshot(): MetaChannelCapabilitySnapshot {
  return {
    registryVersion: "test",
    apiVersion: META_GRAPH_API_VERSION,
    channel: "instagram",
    provider: "meta",
    tokenStatus: "valid",
    optedInCapabilities: ["ig_fb_messaging"],
    grantedScopes: ["instagram_basic", "instagram_manage_messages", "pages_messaging"],
    declinedScopes: [],
    missingScopes: [],
    assetTasks: [],
    missingTasks: [],
    featureEntitlements: {
      pagePublicContentAccessRequired: false,
      pagePublicContentAccessNote: "",
    },
    capabilities: {
      ig_fb_messaging: {
        capability: "ig_fb_messaging",
        label: "Instagram Messaging",
        description: "Send and receive Instagram direct messages.",
        status: "granted",
        requiredPermissions: ["instagram_basic", "instagram_manage_messages", "pages_messaging"],
        grantedPermissions: ["instagram_basic", "instagram_manage_messages", "pages_messaging"],
        missingPermissions: [],
        declinedPermissions: [],
        missingTasks: [],
      },
    },
    lastCheckedAt: new Date().toISOString(),
  };
}

describe("Social Lead DM replies mirror into Inbox", () => {
  it("creates an Inbox conversation, mirrors live DM with delivery & whisper note, and reuses the thread on follow-up", async () => {
    const userId = uid("m_sl_inbox");
    const db = createFakeInboxDb();
    const assetId = "178414005551";

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        authProvider: "meta",
        handle: "@testshop",
        accountId: assetId,
        linkedPageId: "1122334455",
        accessToken: "EAAtesttoken1234567890",
        grantedScopes: ["instagram_basic", "instagram_manage_messages", "pages_messaging"],
        updatedAt: new Date().toISOString(),
        capabilitiesSnapshot: makeGrantedIgSnapshot(),
      },
    }));

    const leadId = "sl_ig_1";
    const now = new Date().toISOString();
    await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
      ...cur,
      leads: [
        ...cur.leads,
        {
          id: leadId,
          platform: "instagram",
          assetId,
          postId: "179001",
          commentId: "1801234567890",
          commenterId: "igsid_buyer_1",
          commenterName: "Ada Buyer",
          commenterHandle: "@ada_buyer",
          commentText: "How much for size M?",
          intentCategory: "price",
          confidence: "high",
          secondaryCategories: [],
          postCaption: "",
          userId,
          matchedKeywords: ["how much"],
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));

    let callCount = 0;
    globalThis.fetch = vi.fn(async () => {
      callCount += 1;
      return new Response(
        JSON.stringify({
          recipient_id: "igsid_buyer_1",
          message_id: `mid_ig_${callCount}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const deps = makeDeps(userId, db.client);
    const res1 = await handleSocialLeadsRoute(
      new Request("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId, message: "Hi Ada! It is ₦25,000 in size M." }),
      }),
      deps,
    );
    expect(res1?.status).toBe(200);
    const body1 = (await res1!.json()) as {
      delivered: boolean;
      conversationId?: string;
      lead: { customerIdentityId?: string };
    };
    expect(body1.delivered).toBe(true);
    expect(body1.conversationId).toBeTruthy();

    expect(db.conversations).toHaveLength(1);
    expect(db.conversations[0]).toMatchObject({
      id: body1.conversationId,
      user_id: userId,
      channel: "Instagram",
      customer_name: "Ada Buyer",
      mode: "oja",
    });
    expect(db.messages).toHaveLength(1);
    expect(db.messages[0]).toMatchObject({
      conversation_id: body1.conversationId,
      user_id: userId,
      sender: "you",
      body: "Hi Ada! It is ₦25,000 in size M.",
    });

    const ws1 = await getTenantInboxWorkspace(userId);
    const meta1 = ws1.threadMeta[body1.conversationId!]!;
    expect(meta1.provider).toBe("instagram");
    expect(meta1.externalCustomerId).toBe("igsid_buyer_1");
    expect(meta1.statusLabel).toBe("waiting_customer");
    expect(meta1.messageDeliveries?.[db.messages[0]!.id]).toMatchObject({
      status: "sent",
      provider: "instagram",
      providerMessageId: "mid_ig_1",
    });
    expect(meta1.whisperNotes).toHaveLength(1);
    expect(meta1.whisperNotes?.[0]?.body).toContain("How much for size M?");

    // Identity lookup resolves straight back to this Inbox conversation.
    if (body1.lead.customerIdentityId) {
      const boundConvoId = await findConversationIdForCustomerIdentity(
        userId,
        body1.lead.customerIdentityId,
      );
      expect(boundConvoId).toBe(body1.conversationId);
    }

    // Second DM to the same lead appends to the same thread without duplicating whisper note.
    const res2 = await handleSocialLeadsRoute(
      new Request("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId, message: "Delivery in Lagos is 24 hours." }),
      }),
      deps,
    );
    expect(res2?.status).toBe(200);
    const body2 = (await res2!.json()) as { conversationId?: string };
    expect(body2.conversationId).toBe(body1.conversationId);
    expect(db.conversations).toHaveLength(1);
    expect(db.messages).toHaveLength(2);
    expect(db.messages[1]?.body).toBe("Delivery in Lagos is 24 hours.");

    const ws2 = await getTenantInboxWorkspace(userId);
    expect(ws2.threadMeta[body1.conversationId!]?.whisperNotes).toHaveLength(1);
    expect(ws2.threadMeta[body1.conversationId!]?.messageDeliveries?.[db.messages[1]!.id]).toMatchObject({
      status: "sent",
      provider: "instagram",
      providerMessageId: "mid_ig_2",
    });
  });

  it("keeps distinct external identity buyers with the same display name in separate Inbox conversations", async () => {
    const userId = uid("m_sl_distinct");
    const db = createFakeInboxDb();
    const assetId = "178414005552";

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        authProvider: "meta",
        handle: "@testshop",
        accountId: assetId,
        pageId: "1122334456",
        linkedPageId: "1122334456",
        accessToken: "EAAtesttoken1234567890",
        grantedScopes: ["instagram_basic", "instagram_manage_messages", "pages_messaging"],
        updatedAt: new Date().toISOString(),
        capabilitiesSnapshot: makeGrantedIgSnapshot(),
      },
    }));

    const idA = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: "instagram",
      assetId,
      providerScopedId: "igsid_same_a",
      displayName: "Grace O.",
      handle: "@grace_a",
    });
    const idB = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: "instagram",
      assetId,
      providerScopedId: "igsid_same_b",
      displayName: "Grace O.",
      handle: "@grace_b",
    });

    const now = new Date().toISOString();
    await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
      ...cur,
      leads: [
        {
          id: "sl_grace_a",
          platform: "instagram",
          assetId,
          postId: "p1",
          commentId: "1800001",
          commenterId: "igsid_same_a",
          customerIdentityId: idA!.id,
          commenterName: "Grace O.",
          commenterHandle: "@grace_a",
          commentText: "Price?",
          intentCategory: "price",
          confidence: "high",
          secondaryCategories: [],
          postCaption: "",
          userId,
          matchedKeywords: ["price"],
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "sl_grace_b",
          platform: "instagram",
          assetId,
          postId: "p1",
          commentId: "1800002",
          commenterId: "igsid_same_b",
          customerIdentityId: idB!.id,
          commenterName: "Grace O.",
          commenterHandle: "@grace_b",
          commentText: "Available?",
          intentCategory: "stock_size",
          confidence: "high",
          secondaryCategories: [],
          postCaption: "",
          userId,
          matchedKeywords: ["available"],
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));

    globalThis.fetch = vi.fn(async (_url, init) => {
      const parsed =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as { recipient?: { id?: string; comment_id?: string } })
          : {};
      const byComment: Record<string, string> = {
        "1800001": "igsid_same_a",
        "1800002": "igsid_same_b",
      };
      const resolvedId =
        parsed.recipient?.id ??
        (parsed.recipient?.comment_id ? byComment[parsed.recipient.comment_id] : undefined);
      return new Response(
        JSON.stringify({
          ...(resolvedId ? { recipient_id: resolvedId } : {}),
          message_id: `mid_${crypto.randomUUID().slice(0, 6)}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const deps = makeDeps(userId, db.client);
    const resA = await handleSocialLeadsRoute(
      new Request("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId: "sl_grace_a", message: "Reply for Grace A" }),
      }),
      deps,
    );
    const resB = await handleSocialLeadsRoute(
      new Request("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ leadId: "sl_grace_b", message: "Reply for Grace B" }),
      }),
      deps,
    );
    const bodyA = (await resA!.json()) as { conversationId?: string };
    const bodyB = (await resB!.json()) as { conversationId?: string };

    expect(bodyA.conversationId).toBeTruthy();
    expect(bodyB.conversationId).toBeTruthy();
    expect(bodyA.conversationId).not.toBe(bodyB.conversationId);
    expect(db.conversations).toHaveLength(2);
  });

  it("mirrors manualConfirm DM replies to Inbox with provider manual and skips identity-bound threads when unbound", async () => {
    const userId = uid("m_sl_manual");
    const db = createFakeInboxDb();
    const now = new Date().toISOString();

    await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
      ...cur,
      leads: [
        {
          id: "sl_manual_1",
          platform: "facebook",
          postId: "fb_p1",
          commentId: "manual_fb_1",
          commenterName: "Tunde Lagos",
          commenterHandle: "@tunde_lagos",
          commentText: "Please send account details",
          intentCategory: "purchase",
          confidence: "high",
          secondaryCategories: [],
          postCaption: "",
          userId,
          matchedKeywords: ["send account"],
          status: "pending",
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));

    const boundOther = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: "facebook",
      assetId: "fb_page_1",
      providerScopedId: "psid_other_tunde",
      displayName: "Tunde Lagos",
      handle: "@tunde_other",
    });
    const { data: existingConvo } = await db.client
      .from("conversations")
      .insert({
        user_id: userId,
        customer_name: "Tunde Lagos",
        channel: "Facebook",
        mode: "you",
        updated_at: now,
      })
      .select("id")
      .single();
    const { bindConversationCustomerIdentity } = await import("../server/storefront-store.server");
    await bindConversationCustomerIdentity({
      userId,
      conversationId: existingConvo!.id,
      identity: boundOther!,
    });

    const deps = makeDeps(userId, db.client);
    const res = await handleSocialLeadsRoute(
      new Request("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          leadId: "sl_manual_1",
          message: "Sent our Paystack link!",
          manualConfirm: true,
        }),
      }),
      deps,
    );
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as { delivered: boolean; conversationId?: string };
    expect(body.delivered).toBe(false);
    expect(body.conversationId).toBeTruthy();
    expect(body.conversationId).not.toBe(existingConvo!.id);
    const createdConvo = db.conversations.find((c) => c.id === body.conversationId);
    expect(createdConvo).toMatchObject({
      channel: "Facebook",
      customer_name: "Tunde Lagos",
      mode: "oja",
    });

    const ws = await getTenantInboxWorkspace(userId);
    expect(ws.threadMeta[body.conversationId!]?.messageDeliveries?.[db.messages[0]!.id]).toMatchObject({
      status: "sent",
      provider: "manual",
    });
  });

  it("mirrors non-buying lead comment replies into the bound Inbox thread without opening the 24h DM window and deduplicates", async () => {
    const userId = uid("m_sl_comment_reply");
    const db = createFakeInboxDb();
    const assetId = "178414009991";
    const now = new Date().toISOString();

    const identity = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: "instagram",
      assetId,
      providerScopedId: "igsid_commenter_9",
      displayName: "Chidi Buyer",
      handle: "@chidi_b",
    });
    const { data: convo } = await db.client
      .from("conversations")
      .insert({
        user_id: userId,
        customer_name: "Chidi Buyer",
        channel: "Instagram",
        mode: "oja",
        updated_at: now,
      })
      .select("id")
      .single();
    const { bindConversationCustomerIdentity } = await import("../server/storefront-store.server");
    await bindConversationCustomerIdentity({
      userId,
      conversationId: convo!.id,
      identity: identity!,
    });
    await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
      ...cur,
      leads: [
        {
          id: "sl_chidi_1",
          platform: "instagram",
          assetId,
          postId: "post_chidi",
          commentId: "1809990001",
          commenterId: "igsid_commenter_9",
          customerIdentityId: identity!.id,
          commenterName: "Chidi Buyer",
          commenterHandle: "@chidi_b",
          commentText: "How much?",
          intentCategory: "price",
          confidence: "high",
          secondaryCategories: [],
          postCaption: "",
          userId,
          matchedKeywords: ["how much"],
          status: "replied_dm",
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));

    const first = await mirrorSocialCommentReplyToInbox({
      userId,
      platform: "instagram",
      commentId: "1809990002",
      parentId: "1809990001",
      postId: "post_chidi",
      commentText: "Thanks, I will pay tomorrow!",
      db: db.client,
    });
    expect(first).toEqual({ mirrored: true, conversationId: convo!.id });
    expect(db.messages).toHaveLength(1);
    expect(db.messages[0]).toMatchObject({
      conversation_id: convo!.id,
      sender: "customer",
      body: 'Comment reply: "Thanks, I will pay tomorrow!"',
    });
    expect(db.conversations[0]?.mode).toBe("you");

    const ws = await getTenantInboxWorkspace(userId);
    expect(ws.threadMeta[convo!.id]?.statusLabel).toBe("needs_action");
    expect(ws.threadMeta[convo!.id]?.lastCustomerMessageAt).toBeUndefined();

    // Repeat with same commentId must be ignored
    const duplicate = await mirrorSocialCommentReplyToInbox({
      userId,
      platform: "instagram",
      commentId: "1809990002",
      parentId: "1809990001",
      postId: "post_chidi",
      commentText: "Thanks, I will pay tomorrow!",
      db: db.client,
    });
    expect(duplicate.mirrored).toBe(false);
    expect(db.messages).toHaveLength(1);
  });

  it("syncs live Instagram DM replies into the existing lead Inbox thread, preserves real names, and deduplicates", async () => {
    const userId = uid("m_sl_live_sync");
    const db = createFakeInboxDb();
    const assetId = "178414008881";
    const linkedPageId = "1029384756";
    const now = new Date().toISOString();

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        authProvider: "meta",
        handle: "@testshop",
        accountId: assetId,
        pageId: linkedPageId,
        linkedPageId,
        accessToken: "EAAtesttoken1234567890",
        updatedAt: now,
      },
    }));

    const identity = await saveTenantExternalContactIdentity({
      userId,
      channelOrProvider: "instagram",
      assetId,
      providerScopedId: "igsid_reply_7",
      displayName: "Ada Buyer",
      handle: "@ada_b",
    });
    const { data: convo } = await db.client
      .from("conversations")
      .insert({
        user_id: userId,
        customer_name: "Ada Buyer",
        channel: "Instagram",
        mode: "oja",
        updated_at: now,
      })
      .select("id")
      .single();
    const { bindConversationCustomerIdentity } = await import("../server/storefront-store.server");
    await bindConversationCustomerIdentity({
      userId,
      conversationId: convo!.id,
      identity: identity!,
    });

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain(`/${linkedPageId}/conversations?platform=instagram`);
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "ig_convo_1",
              participants: {
                data: [{ id: assetId }, { id: "igsid_reply_7" }],
              },
              messages: {
                data: [
                  {
                    id: "mid_inbound_1",
                    message: "Yes please, reserve size M for me!",
                    created_time: now,
                    from: { id: "igsid_reply_7" },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const first = await syncSocialInboxReplies(userId, db.client);
    expect(first.importedCount).toBe(1);
    expect(db.conversations).toHaveLength(1);
    expect(db.conversations[0]?.customer_name).toBe("Ada Buyer");
    expect(db.conversations[0]?.mode).toBe("you");
    expect(db.messages).toHaveLength(1);
    expect(db.messages[0]).toMatchObject({
      conversation_id: convo!.id,
      sender: "customer",
      body: "Yes please, reserve size M for me!",
    });

    const ws = await getTenantInboxWorkspace(userId);
    expect(ws.threadMeta[convo!.id]?.statusLabel).toBe("needs_action");
    expect(ws.threadMeta[convo!.id]?.lastCustomerMessageAt).toBe(now);

    // Repeating sync must not duplicate
    const second = await syncSocialInboxReplies(userId, db.client);
    expect(second.importedCount).toBe(0);
    expect(db.messages).toHaveLength(1);
  });

  it("retains reaction payloads when validating Meta webhook events", () => {
    const parsed = StrictMetaWebhookPayloadSchema.safeParse({
      object: "instagram",
      entry: [
        {
          id: "178414008881",
          messaging: [
            {
              sender: { id: "igsid_1" },
              recipient: { id: "178414008881" },
              reaction: {
                mid: "mid_target_1",
                action: "react",
                reaction: "love",
                emoji: "❤️",
              },
            },
          ],
        },
      ],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entry[0]?.messaging?.[0]?.reaction).toEqual({
        mid: "mid_target_1",
        action: "react",
        reaction: "love",
        emoji: "❤️",
      });
    }
  });
});
