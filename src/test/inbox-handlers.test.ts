import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  geminiThrow: new Error("INTERNAL_GEMINI_KEY_LEAK: quota exhausted for proj-999"),
  waBlocked: true,
  messageInsertCalled: false,
  convoUpdateCalled: false,
  createdConversation: {
    id: "convo_1",
    user_id: "user_1",
    customer_name: "Amaka Bello",
    channel: "WhatsApp",
    mode: "you",
    updated_at: "2026-12-20T00:00:00.000Z",
    created_at: "2026-12-20T00:00:00.000Z",
  },
};

function makeFakeDb() {
  return {
    from(table: string) {
      if (table === "conversations") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: state.createdConversation, error: null }),
              }),
              maybeSingle: async () => ({ data: state.createdConversation, error: null }),
            }),
          }),
          insert: () => ({
            select: () => ({
              single: async () => ({ data: state.createdConversation, error: null }),
            }),
          }),
          update: () => {
            state.convoUpdateCalled = true;
            return {
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          },
        };
      }
      if (table === "messages") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
          insert: () => {
            state.messageInsertCalled = true;
            return {
              select: () => ({
                single: async () => ({
                  data: {
                    id: "msg_1",
                    conversation_id: "convo_1",
                    user_id: "user_1",
                    sender: "you",
                    body: "Hello",
                    created_at: "2026-12-20T00:00:01.000Z",
                  },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
        insert: () => ({
          select: () => ({
            single: async () => ({ data: { id: "cust_1" }, error: null }),
          }),
        }),
      };
    },
  };
}

vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = {
      generateContent: async () => {
        throw state.geminiThrow;
      },
    };
  },
}));

vi.mock("../server/shared/auth.server", () => ({
  verifySupabaseUser: async () => ({ id: "user_1", email: "seller@test.local" }),
  getUserScopedSupabaseClient: () => makeFakeDb(),
}));

vi.mock("../server/merchant-whatsapp.server", () => ({
  sendMerchantWhatsAppCloudMedia: vi.fn(),
  sendMerchantWhatsAppCloudText: vi.fn(),
  resolveAuthorizedMerchantWhatsAppCredentials: async () =>
    state.waBlocked
      ? {
          ok: false,
          blocked: true,
          code: "WHATSAPP_MISSING_PERMISSION",
          error: "Reconnect WhatsApp to grant messaging permission.",
          missingPermissions: ["whatsapp_business_messaging"],
          declinedPermissions: [],
          reconnectUrl: "/settings?tab=channels",
        }
      : { ok: false, blocked: false },
}));

vi.mock("../server/storefront-store.server", () => ({
  addPendingOrder: vi.fn(),
  appendInboxWhisperNote: vi.fn(),
  bindConversationCustomerIdentity: vi.fn(),
  deleteInboxWhisperNote: vi.fn(),
  getConnectedChannelAssetId: vi.fn(),
  getNextOrderNumberForUser: vi.fn(),
  getPendingOrderByNumber: vi.fn(),
  getStorefrontByUserId: async () => ({ businessName: "Test Shop" }),
  getTenantBusinessTikTok: vi.fn(),
  getTenantCatalogWorkspace: async () => ({ products: [] }),
  getTenantChannels: vi.fn(),
  getTenantCustomerIdentityById: vi.fn(),
  getTenantInboxWorkspace: async () => ({ threadMeta: {}, staff: [], quickReplies: [] }),
  getTenantSettingsWorkspace: async () => ({ businessProfile: { businessName: "Test Shop", deliveryAreas: [] } }),
  readTenantInboxMedia: vi.fn(),
  recordInboxMessageDelivery: vi.fn(),
  resolveTenantExternalContact: vi.fn(),
  saveTenantInboxMedia: vi.fn(),
  saveTenantQuickReplies: vi.fn(),
  saveTenantStaff: vi.fn(),
  saveTenantSuggestedReply: vi.fn(),
  updateTenantPaymentsWorkspace: vi.fn(),
  updateTenantThreadMeta: async () => ({ statusLabel: "needs_action" }),
  upsertTenantChannels: vi.fn(),
}));

vi.mock("../server/api.server", () => ({
  ALLOWED_AUDIO_MIMES: new Set(),
  ALLOWED_IMAGE_MIMES: new Set(),
  MAX_MEDIA_BYTES: 1024,
  buildPaystackSubaccountFields: vi.fn(),
  buildPublicChannelsStatus: vi.fn(),
  checkRateLimit: async () => ({ allowed: true }),
  lookupProfileByUserIdFromSupabasePostgres: async () => null,
  normalizeMime: (m: string) => m,
  requireVerifiedPayoutDestination: vi.fn(),
  resolvePublicPayerEmail: vi.fn(),
  sendWhatsAppCloudTextForUser: vi.fn(),
}));

vi.mock("../server/enterprise-store.server", () => ({
  getPlatformGlobalSettings: async () => ({ pauseAiAutoReplies: false }),
}));

vi.mock("../server/instagram-adapters.server", () => ({
  createInstagramAdapter: vi.fn(),
  sendFacebookPageMessengerMessage: vi.fn(),
}));

vi.mock("../server/meta-permissions.server", () => ({
  recordMetaGraphErrorIntoSnapshot: vi.fn(),
}));

vi.mock("../server/tiktok.server", () => ({
  sendTikTokBusinessDirectMessage: vi.fn(),
}));

vi.mock("../server/whatsapp-templates.server", () => ({
  checkWhatsAppConsentEligibility: async () => ({ allowed: true }),
  enforceWhatsApp24hWindowForText: async () => ({ ok: true }),
  resolveLatestWhatsAppInboundAt: async () => null,
  sendMerchantWhatsAppTemplate: vi.fn(),
}));

import {
  handleCreateNewInboxChat,
  handleSuggestReply,
} from "../server/domains/inbox/handlers";

describe("Inbox backend handler hardening", () => {
  beforeEach(() => {
    state.messageInsertCalled = false;
    state.convoUpdateCalled = false;
    state.waBlocked = true;
    process.env["GEMINI_API_KEY"] = "test-key";
  });

  it("masks raw Gemini error messages in handleSuggestReply", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const req = new Request("https://example.test/api/inbox/suggest-reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: "convo_1",
          customerName: "Amaka Bello",
          channel: "WhatsApp",
          recentMessages: [{ sender: "customer", body: "How much is the bag?" }],
        }),
      });

      const res = await handleSuggestReply(req);
      const body = (await res.json()) as { error?: string };

      expect(res.status).toBe(502);
      expect(body.error).toBe("Could not draft reply right now. Please try again.");
      expect(body.error).not.toContain("INTERNAL_GEMINI_KEY_LEAK");
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
      delete process.env["GEMINI_API_KEY"];
    }
  });

  it("blocks first WhatsApp message insertion when precheckWhatsAppOutbound fails", async () => {
    const req = new Request("https://example.test/api/inbox/new-chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customerName: "Amaka Bello",
        phone: "08031234567",
        channel: "WhatsApp",
        firstMessage: "Hello Amaka!",
      }),
    });

    const res = await handleCreateNewInboxChat(req);
    const body = (await res.json()) as {
      ok?: boolean;
      conversation?: { id: string };
      message?: unknown;
      replyError?: string;
    };

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.conversation?.id).toBe("convo_1");
    expect(body.message).toBeUndefined();
    expect(body.replyError).toContain("Reconnect WhatsApp");
    expect(state.messageInsertCalled).toBe(false);
    expect(state.convoUpdateCalled).toBe(false);
  });
});
