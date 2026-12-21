import { describe, expect, it } from "vitest";
import {
  applyDeliveryStatusUpdate,
  evaluateOutboundMediaCompatibility,
  extractInboxMediaRefs,
  resolveCustomerForThread,
  shouldAdvanceInboxDeliveryStatus,
} from "../../server/domains/inbox/service";
import { issueInboxMediaToken, verifyInboxMediaToken } from "../../server/domains/inbox/media-token";
import {
  createOrderWithRetry,
  fetchAllRowsPaged,
  fetchNextOrderNumberAtomic,
  matchOrdersForThread,
} from "../../lib/inbox-helpers";
import { serializeMediaToken, type InboxMessageDelivery } from "../../lib/storefront-types";

describe("Inbox delivery state machine", () => {
  it("progresses monotonically and never downgrades read/delivered back to sent", () => {
    expect(shouldAdvanceInboxDeliveryStatus(undefined, "queued")).toBe(true);
    expect(shouldAdvanceInboxDeliveryStatus("queued", "sent")).toBe(true);
    expect(shouldAdvanceInboxDeliveryStatus("sent", "delivered")).toBe(true);
    expect(shouldAdvanceInboxDeliveryStatus("delivered", "read")).toBe(true);

    // Prevent stale out-of-order webhooks from downgrading
    expect(shouldAdvanceInboxDeliveryStatus("read", "delivered")).toBe(false);
    expect(shouldAdvanceInboxDeliveryStatus("read", "sent")).toBe(false);
    expect(shouldAdvanceInboxDeliveryStatus("delivered", "sent")).toBe(false);
    expect(shouldAdvanceInboxDeliveryStatus("read", "failed")).toBe(false);
    expect(shouldAdvanceInboxDeliveryStatus("delivered", "failed")).toBe(false);
  });

  it("permits retrying failed/queued messages and clears previous errors", () => {
    const failed: InboxMessageDelivery = {
      messageId: "msg_1",
      conversationId: "convo_1",
      status: "failed",
      provider: "whatsapp",
      attemptCount: 1,
      errorCode: "TOKEN_EXPIRED",
      errorMessage: "Reconnect WhatsApp",
      reconnectChannel: "whatsapp",
      updatedAt: "2026-12-17T00:00:00.000Z",
    };

    expect(shouldAdvanceInboxDeliveryStatus("failed", "sent", { isRetry: true })).toBe(true);
    expect(shouldAdvanceInboxDeliveryStatus("sent", "sent", { isRetry: true })).toBe(false);

    const retried = applyDeliveryStatusUpdate(failed, "sent", "2026-12-17T00:01:00.000Z", {
      providerMessageId: "wamid.123",
      isRetry: true,
    });

    expect(retried.status).toBe("sent");
    expect(retried.providerMessageId).toBe("wamid.123");
    expect(retried.errorCode).toBeUndefined();
    expect(retried.errorMessage).toBeUndefined();
    expect(retried.reconnectChannel).toBeUndefined();
    expect(retried.sentAt).toBe("2026-12-17T00:01:00.000Z");

    const read = applyDeliveryStatusUpdate(retried, "read", "2026-12-17T00:02:00.000Z");
    expect(read.status).toBe("read");
    expect(read.deliveredAt).toBe("2026-12-17T00:02:00.000Z");
    expect(read.readAt).toBe("2026-12-17T00:02:00.000Z");
  });
});

describe("Inbox media extraction & channel compatibility", () => {
  it("extracts media tags and resolves /api/inbox/media/:id identifiers", () => {
    const body = `${serializeMediaToken({
      kind: "image",
      url: "/api/inbox/media/med_abc123",
      mimeType: "image/jpeg",
      label: "bag.jpg",
    })}Here is your bag photo`;

    const extracted = extractInboxMediaRefs(body);
    expect(extracted.text).toBe("Here is your bag photo");
    expect(extracted.media).toHaveLength(1);
    expect(extracted.media[0]?.mediaId).toBe("med_abc123");
    expect(extracted.media[0]?.kind).toBe("image");
  });

  it("enforces WhatsApp audio rules vs Instagram/Facebook and TikTok limits", () => {
    expect(
      evaluateOutboundMediaCompatibility({
        channel: "WhatsApp",
        kind: "audio",
        mimeType: "audio/ogg; codecs=opus",
      }).supported,
    ).toBe(true);

    expect(
      evaluateOutboundMediaCompatibility({
        channel: "WhatsApp",
        kind: "audio",
        mimeType: "audio/webm;codecs=opus",
      }).supported,
    ).toBe(false);

    expect(
      evaluateOutboundMediaCompatibility({
        channel: "Instagram",
        kind: "audio",
        mimeType: "audio/webm;codecs=opus",
      }).supported,
    ).toBe(true);

    expect(
      evaluateOutboundMediaCompatibility({
        channel: "Facebook",
        kind: "image",
        mimeType: "image/png",
      }).supported,
    ).toBe(true);

    expect(
      evaluateOutboundMediaCompatibility({
        channel: "TikTok",
        kind: "image",
        mimeType: "image/jpeg",
      }).supported,
    ).toBe(false);
  });
});

describe("Collision-free CRM customer linking", () => {
  const customers = [
    { id: "c1", name: "Chidi Okonkwo", phone: "08031112222" },
    { id: "c2", name: "Chidi Okonkwo", phone: "08093334444" },
    { id: "c3", name: "Amaka Bello", phone: "07015556666" },
  ];

  it("flags duplicate names as ambiguous until explicitly bound by customerId", () => {
    const res = resolveCustomerForThread({
      customerName: "Chidi Okonkwo",
      customers,
    });
    expect(res.matchedBy).toBe("ambiguous");
    expect(res.customer).toBeNull();
    expect(res.ambiguousMatches).toHaveLength(2);

    const bound = resolveCustomerForThread({
      customerName: "Chidi Okonkwo",
      boundCustomerId: "c2",
      customers,
    });
    expect(bound.matchedBy).toBe("id");
    expect(bound.customer?.id).toBe("c2");
    expect(bound.customer?.phone).toBe("08093334444");
  });

  it("resolves unique names automatically", () => {
    const res = resolveCustomerForThread({
      customerName: "  amaka bello ",
      customers,
    });
    expect(res.matchedBy).toBe("unique_name");
    expect(res.customer?.id).toBe("c3");
  });
});

describe("Signed Inbox media tokens", () => {
  it("issues, verifies, rejects tampered signatures, and expires properly", () => {
    const now = 1_700_000_000_000;
    const token = issueInboxMediaToken({
      userId: "user_1",
      mediaId: "med_xyz",
      ttlSeconds: 300,
      nowMs: now,
    });

    const verified = verifyInboxMediaToken(token, now + 10_000);
    expect(verified).toEqual({
      ok: true,
      payload: {
        u: "user_1",
        m: "med_xyz",
        exp: Math.floor(now / 1000) + 300,
      },
    });

    const expired = verifyInboxMediaToken(token, now + 305_000);
    expect(expired).toEqual({ ok: false, reason: "expired" });

    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(verifyInboxMediaToken(tampered, now + 10_000)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("Inbox client pagination & order retry helpers", () => {
  it("pages past a single batch and stops at the final short page or maxRows", async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }));
    const fetched = await fetchAllRowsPaged(
      () => ({
        range: async (from, to) => ({ data: all.slice(from, to + 1), error: null }),
      }),
      { pageSize: 2, maxRows: 10 },
    );
    expect(fetched).toEqual(all);

    const capped = await fetchAllRowsPaged(
      () => ({
        range: async (from, to) => ({ data: all.slice(from, to + 1), error: null }),
      }),
      { pageSize: 2, maxRows: 4 },
    );
    expect(capped).toEqual(all.slice(0, 4));
  });

  it("throws when a paged query returns an error", async () => {
    await expect(
      fetchAllRowsPaged(() => ({
        range: async () => ({ data: null, error: { message: "network down" } }),
      })),
    ).rejects.toEqual({ message: "network down" });
  });

  it("retries order creation on duplicate order_number (23505) and surfaces non-conflict errors", async () => {
    const attempted: number[] = [];
    const ok = await createOrderWithRetry({
      getLatestOrderNumber: async () => 1040,
      insertOrder: async (num) => {
        attempted.push(num);
        if (num === 1041) return { error: { code: "23505", message: "duplicate key value" } };
        return { error: null };
      },
    });
    expect(ok).toEqual({ ok: true, orderNumber: 1042 });
    expect(attempted).toEqual([1041, 1042]);

    const failed = await createOrderWithRetry({
      getLatestOrderNumber: async () => 1040,
      insertOrder: async () => ({ error: { code: "42501", message: "permission denied" } }),
    });
    expect(failed).toEqual({ ok: false, error: "permission denied" });

    const lookupFailed = await createOrderWithRetry({
      getLatestOrderNumber: async () => {
        throw new Error("db timeout");
      },
      insertOrder: async () => ({ error: null }),
    });
    expect(lookupFailed).toEqual({ ok: false, error: "db timeout" });
  });

  it("matches orders by customer_id without mixing duplicate names", () => {
    const orders = [
      { id: "o1", customer_id: "c1", customer_name: "Chidi Okonkwo" },
      { id: "o2", customer_id: "c2", customer_name: "Chidi Okonkwo" },
      { id: "o3", customer_id: null, customer_name: "Chidi Okonkwo" },
      { id: "o4", customer_id: "c1", customer_name: "Old Name" },
    ];

    expect(
      matchOrdersForThread({
        customerId: "c1",
        customerName: "Chidi Okonkwo",
        isAmbiguousName: true,
        orders,
      }).map((o) => o.id),
    ).toEqual(["o1", "o4"]);

    expect(
      matchOrdersForThread({
        customerId: null,
        customerName: "Chidi Okonkwo",
        isAmbiguousName: true,
        orders,
      }),
    ).toEqual([]);

    expect(
      matchOrdersForThread({
        customerId: "c1",
        customerName: "Chidi Okonkwo",
        isAmbiguousName: false,
        orders,
      }).map((o) => o.id),
    ).toEqual(["o1", "o3", "o4"]);
  });

  it("prefers atomic selliboo_next_order_number RPC and falls back cleanly when unavailable", async () => {
    const rpcNum = await fetchNextOrderNumberAtomic({
      rpc: async () => ({ data: 2055, error: null }),
    });
    expect(rpcNum).toBe(2055);

    const unavailable = await fetchNextOrderNumberAtomic({
      rpc: async () => ({ data: null, error: { message: "function not found" } }),
    });
    expect(unavailable).toBeNull();

    let latestCalled = false;
    const atomicResult = await createOrderWithRetry({
      allocateOrderNumber: async () => 3001,
      getLatestOrderNumber: async () => {
        latestCalled = true;
        return 1000;
      },
      insertOrder: async () => ({ error: null }),
    });
    expect(atomicResult).toEqual({ ok: true, orderNumber: 3001 });
    expect(latestCalled).toBe(false);
  });
});
