import { afterEach, describe, expect, it } from "vitest";
import {
  bumpConversationUpdatedAt,
  createLiveBannerItem,
  createMessagePreview,
  detectNewInboundMessages,
  formatUnreadDocumentTitle,
  getVisiblePollInterval,
  isNearScrollBottom,
  patchInboxThreadMeta,
  patchSocialLeadInWorkspace,
  removeMessageById,
  resolveNotificationPrefs,
  shouldTriggerBrowserNotification,
  upsertConversationRow,
  upsertMessageRow,
  type LiveConversationRow,
  type LiveMessageRow,
} from "@/lib/live-sync";
import type { SocialLeadsWorkspaceResponse } from "@/lib/social-leads";
import type { TenantInboxWorkspacePublic } from "@/lib/storefront-types";

const baseMessage = (overrides: Partial<LiveMessageRow> = {}): LiveMessageRow => ({
  id: "msg-1",
  conversation_id: "convo-1",
  sender: "customer",
  body: "Hello",
  created_at: "2026-12-21T10:00:00.000Z",
  ...overrides,
});

const baseConvo = (overrides: Partial<LiveConversationRow> = {}): LiveConversationRow => ({
  id: "convo-1",
  channel: "WhatsApp",
  created_at: "2026-12-21T09:00:00.000Z",
  customer_name: "Ada",
  mode: "you",
  updated_at: "2026-12-21T10:00:00.000Z",
  user_id: "user-1",
  ...overrides,
});

const baseSocialWorkspace = (): SocialLeadsWorkspaceResponse => ({
  leads: [
    {
      id: "lead-1",
      userId: "user-1",
      platform: "instagram",
      postId: "post-1",
      postCaption: "Linen dress",
      commentId: "c-1",
      commenterHandle: "@chika",
      commenterName: "Chika",
      commentText: "How much is this?",
      intentCategory: "price",
      secondaryCategories: [],
      matchedKeywords: ["how much"],
      confidence: "high",
      status: "pending",
      productId: "prod-1",
      productName: "Linen Dress",
      productPrice: 25000,
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    },
    {
      id: "lead-2",
      userId: "user-1",
      platform: "instagram",
      postId: "post-1",
      postCaption: "Linen dress",
      commentId: "c-2",
      commenterHandle: "@tola",
      commenterName: "Tola",
      commentText: "Available in M?",
      intentCategory: "stock_size",
      secondaryCategories: [],
      matchedKeywords: ["available"],
      confidence: "high",
      status: "pending",
      createdAt: "2026-12-21T10:02:00.000Z",
      updatedAt: "2026-12-21T10:02:00.000Z",
    },
  ],
  posts: [
    {
      postId: "post-1",
      platform: "instagram",
      caption: "Linen dress",
      leadCount: 2,
      pendingCount: 2,
    },
  ],
  metrics: {
    activeLeadsCount: 2,
    totalLeadsCount: 2,
    handledCount: 0,
    suppressedNoiseCount: 1,
    categoryBreakdown: {
      price: 1,
      purchase: 0,
      stock_size: 1,
      delivery: 0,
      contact_dm: 0,
      wholesale: 0,
    },
    potentialPipelineValue: 25000,
    pricedLeadCount: 1,
    avgResponseMinutes: null,
  },
  catalogProducts: [
    { id: "prod-1", name: "Linen Dress", price: 25000, visible: true },
    { id: "prod-2", name: "Silk Set", price: 40000, visible: true },
  ],
  storefrontSlug: "ada-style",
  businessName: "Ada Style",
  connectedChannels: { instagram: true, tiktok: false, facebook: false },
  suppressedNoiseCount: 1,
});

describe("live-sync helpers", () => {
  const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");

  afterEach(() => {
    if (originalVisibility) {
      Object.defineProperty(document, "visibilityState", originalVisibility);
    }
  });

  it("pauses polling when tab is hidden and adapts interval by realtime health", () => {
    const healthyPoll = getVisiblePollInterval(true, 30000, 6000);
    const degradedPoll = getVisiblePollInterval(false, 30000, 6000);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    expect(healthyPoll()).toBe(30000);
    expect(degradedPoll()).toBe(6000);

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    expect(healthyPoll()).toBe(false);
    expect(degradedPoll()).toBe(false);
  });

  it("detects whether user is near the bottom of the timeline", () => {
    expect(isNearScrollBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(true);
    expect(isNearScrollBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false);
    expect(
      isNearScrollBottom({ scrollHeight: 1000, scrollTop: 520, clientHeight: 400 }, 80),
    ).toBe(true);
  });

  it("replaces optimistic temp messages idempotently even if Realtime arrives first", () => {
    const initial = [
      baseMessage({ id: "msg-1", created_at: "2026-12-21T10:00:00.000Z" }),
      baseMessage({ id: "temp_msg_1", sender: "you", body: "On the way!", created_at: "2026-12-21T10:01:00.000Z" }),
    ];

    // Simulate Realtime INSERT arriving before HTTP response
    const afterRealtime = upsertMessageRow(
      initial,
      baseMessage({ id: "msg-2", sender: "you", body: "On the way!", created_at: "2026-12-21T10:01:01.000Z" }),
    );
    expect(afterRealtime.map((m) => m.id)).toEqual(["msg-1", "temp_msg_1", "msg-2"]);

    // Now HTTP response arrives with replaceTempId: temp_msg_1
    const afterHttp = upsertMessageRow(
      afterRealtime,
      baseMessage({ id: "msg-2", sender: "you", body: "On the way!", created_at: "2026-12-21T10:01:01.000Z" }),
      { replaceTempId: "temp_msg_1" },
    );
    expect(afterHttp.map((m) => m.id)).toEqual(["msg-1", "msg-2"]);
  });

  it("removes optimistic messages on failure", () => {
    const rows = [baseMessage({ id: "msg-1" }), baseMessage({ id: "temp_msg_9" })];
    expect(removeMessageById(rows, "temp_msg_9").map((m) => m.id)).toEqual(["msg-1"]);
  });

  it("upserts and bumps conversations keeping newest first", () => {
    const list = [
      baseConvo({ id: "c-old", updated_at: "2026-12-21T09:00:00.000Z" }),
      baseConvo({ id: "c-mid", updated_at: "2026-12-21T09:30:00.000Z" }),
    ];

    const upserted = upsertConversationRow(
      list,
      baseConvo({ id: "c-new", updated_at: "2026-12-21T10:00:00.000Z" }),
    );
    expect(upserted.map((c) => c.id)).toEqual(["c-new", "c-mid", "c-old"]);

    const bumped = bumpConversationUpdatedAt(upserted, "c-old", "2026-12-21T10:05:00.000Z");
    expect(bumped.found).toBe(true);
    expect(bumped.rows.map((c) => c.id)).toEqual(["c-old", "c-new", "c-mid"]);

    const missing = bumpConversationUpdatedAt(upserted, "c-missing", "2026-12-21T10:05:00.000Z");
    expect(missing.found).toBe(false);
  });

  it("patches inbox threadMeta cleanly", () => {
    const ws: TenantInboxWorkspacePublic = {
      threadMeta: {},
      quickReplies: [],
      staff: [],
      pendingSuggestions: {},
    };
    const next = patchInboxThreadMeta(ws, "convo-1", {
      conversationId: "convo-1",
      internalNote: "VIP",
      whisperNotes: [{ id: "w-1", authorLabel: "Ada", body: "Check size M", createdAt: "2026-12-21T10:00:00.000Z" }],
    });
    expect(next.threadMeta["convo-1"]?.whisperNotes).toHaveLength(1);
    expect(ws.threadMeta["convo-1"]).toBeUndefined();
  });

  it("patches social lead status and product link while keeping counts accurate", () => {
    const ws = baseSocialWorkspace();

    const afterReply = patchSocialLeadInWorkspace(ws, {
      leadId: "lead-1",
      status: "replied_dm",
    });
    expect(afterReply.metrics.activeLeadsCount).toBe(1);
    expect(afterReply.metrics.handledCount).toBe(1);
    expect(afterReply.metrics.potentialPipelineValue).toBe(0);
    expect(afterReply.posts[0]?.pendingCount).toBe(1);

    const afterLink = patchSocialLeadInWorkspace(ws, {
      leadId: "lead-2",
      productId: "prod-2",
      applyProductToPost: true,
    });
    expect(afterLink.metrics.potentialPipelineValue).toBe(80000);
    expect(afterLink.metrics.pricedLeadCount).toBe(2);
    expect(afterLink.posts[0]?.productName).toBe("Silk Set");
  });

  it("formats media previews cleanly and deduplicates/suppresses live banners", () => {
    expect(createMessagePreview("[[oja-media:image|https://example.com/a.jpg|image/jpeg|pic]]")).toBe(
      "Photo attachment",
    );
    expect(createMessagePreview("[[oja-media:audio|https://example.com/a.ogg|audio/ogg|voice]]")).toBe(
      "Voice note",
    );
    expect(createMessagePreview("Hello! Is this dress still available?")).toBe(
      "Hello! Is this dress still available?",
    );

    const seen = new Set<string>();
    // Suppressed when viewing the exact conversation
    expect(
      createLiveBannerItem({
        id: "m-1",
        kind: "message",
        title: "Ada",
        channel: "WhatsApp",
        preview: "Hi",
        targetId: "c-1",
        activeChatId: "c-1",
        seenIds: seen,
      }),
    ).toBeNull();

    // Shown when on a different chat
    const banner = createLiveBannerItem({
      id: "m-2",
      kind: "message",
      title: "Tobi",
      channel: "Instagram",
      preview: "Can I pay now?",
      targetId: "c-2",
      activeChatId: "c-1",
      seenIds: seen,
    });
    expect(banner?.title).toBe("Tobi");

    // Deduplicated on repeat event
    expect(
      createLiveBannerItem({
        id: "m-2",
        kind: "message",
        title: "Tobi",
        channel: "Instagram",
        preview: "Can I pay now?",
        targetId: "c-2",
        activeChatId: "c-1",
        seenIds: seen,
      }),
    ).toBeNull();
  });

  it("detects only new customer messages after initial baseline hydration", () => {
    const initialRows = [
      baseMessage({ id: "m-old-2", created_at: "2026-12-21T10:02:00.000Z" }),
      baseMessage({ id: "m-old-1", created_at: "2026-12-21T10:01:00.000Z" }),
    ];

    const baseline = detectNewInboundMessages(new Set(), initialRows, false);
    expect(baseline.newMessages).toEqual([]);
    expect(baseline.nextSeenIds.has("m-old-1")).toBe(true);
    expect(baseline.nextSeenIds.has("m-old-2")).toBe(true);

    const nextRows = [
      baseMessage({ id: "m-new-2", created_at: "2026-12-21T10:05:00.000Z" }),
      baseMessage({ id: "m-you", sender: "you", created_at: "2026-12-21T10:04:00.000Z" }),
      baseMessage({ id: "m-new-1", created_at: "2026-12-21T10:03:00.000Z" }),
      ...initialRows,
    ];

    const poll = detectNewInboundMessages(baseline.nextSeenIds, nextRows, true);
    expect(poll.newMessages.map((m) => m.id)).toEqual(["m-new-1", "m-new-2"]);

    const repeat = detectNewInboundMessages(poll.nextSeenIds, nextRows, true);
    expect(repeat.newMessages).toEqual([]);
  });

  it("caps seen ID cache size when polling", () => {
    const seed = new Set(["a", "b", "c"]);
    const res = detectNewInboundMessages(
      seed,
      [
        baseMessage({ id: "d", created_at: "2026-12-21T10:04:00.000Z" }),
        baseMessage({ id: "e", created_at: "2026-12-21T10:05:00.000Z" }),
      ],
      true,
      4,
    );
    expect(res.nextSeenIds.size).toBe(4);
    expect(res.nextSeenIds.has("a")).toBe(false);
    expect(res.nextSeenIds.has("e")).toBe(true);
  });

  it("formats unread document title and evaluates notification eligibility", () => {
    expect(formatUnreadDocumentTitle("Inbox · selliboo", 0)).toBe("Inbox · selliboo");
    expect(formatUnreadDocumentTitle("Inbox · selliboo", 3)).toBe("(3) Inbox · selliboo");
    expect(formatUnreadDocumentTitle("(2) Inbox · selliboo", 5)).toBe("(5) Inbox · selliboo");
    expect(formatUnreadDocumentTitle("(5) Inbox · selliboo", 0)).toBe("Inbox · selliboo");

    expect(resolveNotificationPrefs(null)).toEqual({
      pushEnabled: false,
      newMessageAlert: true,
    });
    expect(
      resolveNotificationPrefs({
        settings: { notifications: { pushEnabled: true, newMessageAlert: false } },
      }),
    ).toEqual({
      pushEnabled: true,
      newMessageAlert: false,
    });

    expect(
      shouldTriggerBrowserNotification({
        pushEnabled: true,
        newMessageAlert: true,
        permission: "granted",
        visibilityState: "hidden",
        hasFocus: false,
      }),
    ).toBe(true);
    expect(
      shouldTriggerBrowserNotification({
        pushEnabled: true,
        newMessageAlert: true,
        permission: "granted",
        visibilityState: "visible",
        hasFocus: false,
      }),
    ).toBe(true);
    expect(
      shouldTriggerBrowserNotification({
        pushEnabled: true,
        newMessageAlert: true,
        permission: "granted",
        visibilityState: "visible",
        hasFocus: true,
      }),
    ).toBe(false);
    expect(
      shouldTriggerBrowserNotification({
        pushEnabled: false,
        newMessageAlert: true,
        permission: "granted",
        visibilityState: "hidden",
        hasFocus: false,
      }),
    ).toBe(false);
  });
});
