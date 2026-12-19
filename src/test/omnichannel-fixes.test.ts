import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyMetaGraphError } from "../lib/meta-permissions";
import {
  encryptDbSecret,
  getSecretEncryptionKeyStatus,
  inspectDbSecret,
} from "../server/postgres-db.server";
import { sendTikTokBusinessDirectMessage } from "../server/tiktok.server";
import { buildUnifiedFourChannelDiagnostics } from "../server/channel-diagnostics.server";

const originalFetch = globalThis.fetch;
const originalEncKey = process.env["META_TOKEN_ENCRYPTION_KEY"];

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEncKey === undefined) delete process.env["META_TOKEN_ENCRYPTION_KEY"];
  else process.env["META_TOKEN_ENCRYPTION_KEY"] = originalEncKey;
  vi.restoreAllMocks();
});

describe("Omnichannel Inbox & 4-channel reliability fixes", () => {
  describe("Meta error classification (anti-poisoning)", () => {
    it("treats Messenger 24h window & recipient errors as delivery constraints, not OAuth denials", () => {
      const windowErr = classifyMetaGraphError({
        code: 10,
        error_subcode: 2018001,
        message: "This message is sent outside of allowed window. pages_messaging",
      });
      expect(windowErr.isDeliveryConstraint).toBe(true);
      expect(windowErr.isPermissionError).toBe(false);
      expect(windowErr.missingPermissions).toEqual([]);

      const unavailableErr = classifyMetaGraphError({
        code: 551,
        message: "This person isn't available right now.",
      });
      expect(unavailableErr.isDeliveryConstraint).toBe(true);
      expect(unavailableErr.isPermissionError).toBe(false);

      const waWindowErr = classifyMetaGraphError({
        code: 131047,
        error_subcode: 131047,
        message: "Re-engagement message",
      });
      expect(waWindowErr.isDeliveryConstraint).toBe(true);
      expect(waWindowErr.isPermissionError).toBe(false);
    });

    it("still classifies genuine token revocations, expirations, and explicit missing scopes", () => {
      const expired = classifyMetaGraphError({
        code: 190,
        message: "Error validating access token: Session has expired.",
      });
      expect(expired.tokenStatus).toBe("expired");
      expect(expired.isDeliveryConstraint).toBe(false);

      const revoked = classifyMetaGraphError({
        code: 190,
        error_subcode: 458,
        message: "The user has not authorized application.",
      });
      expect(revoked.tokenStatus).toBe("revoked");

      const perm = classifyMetaGraphError({
        code: 200,
        message: "(#200) Requires the 'pages_manage_posts' permission.",
      });
      expect(perm.isPermissionError).toBe(true);
      expect(perm.missingPermissions).toContain("pages_manage_posts");
    });
  });

  describe("Encryption key status & decrypt inspection", () => {
    it("detects wrong/rotated encryption keys explicitly instead of silent blank strings", () => {
      process.env["META_TOKEN_ENCRYPTION_KEY"] = "key-alpha-1234567890";
      expect(getSecretEncryptionKeyStatus().source).toBe("dedicated");

      const encrypted = encryptDbSecret("EAAG_secret_page_token");
      expect(encrypted).toMatch(/^enc:v1:/);
      expect(inspectDbSecret(encrypted)).toEqual({
        status: "ok",
        value: "EAAG_secret_page_token",
      });

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      process.env["META_TOKEN_ENCRYPTION_KEY"] = "key-beta-different-9876543210";
      expect(inspectDbSecret(encrypted)).toEqual({
        status: "decrypt_failed",
        value: "",
      });
      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe("TikTok Business DM guards & structured errors", () => {
    const baseChannel = {
      connected: true,
      connectionMode: "oauth" as const,
      accountType: "business" as const,
      authMode: "account_holder" as const,
      apiMode: "business_v1_3" as const,
      openId: "biz_open_123",
      displayName: "Demo Shop",
      accessToken: "tt_valid_token",
      updatedAt: new Date().toISOString(),
    };

    it("rejects Advertiser-mode connections with a clear reconnect error code", async () => {
      const res = await sendTikTokBusinessDirectMessage({
        channel: { ...baseChannel, authMode: "advertiser" },
        recipientId: "buyer_1",
        text: "Hello!",
      });
      expect(res.delivered).toBe(false);
      expect(res.errorCode).toBe("tiktok_advertiser_dm_unsupported");
      expect(res.reconnectRequired).toBe(true);
    });

    it("returns tiktok_recipient_unlinked when no buyer ID is present", async () => {
      const res = await sendTikTokBusinessDirectMessage({
        channel: baseChannel,
        recipientId: undefined,
        text: "Hello!",
      });
      expect(res.delivered).toBe(false);
      expect(res.errorCode).toBe("tiktok_recipient_unlinked");
    });

    it("captures providerMessageId on success and flags expired tokens for reconnect", async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ code: 0, message: "OK", data: { message_id: "tt_msg_99" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ) as typeof fetch;

      const okRes = await sendTikTokBusinessDirectMessage({
        channel: baseChannel,
        recipientId: "buyer_1",
        text: "Order confirmed!",
      });
      expect(okRes.delivered).toBe(true);
      expect(okRes.providerMessageId).toBe("tt_msg_99");

      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ code: 40101, message: "Access token expired" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ) as typeof fetch;

      const expRes = await sendTikTokBusinessDirectMessage({
        channel: baseChannel,
        recipientId: "buyer_1",
        text: "Order confirmed!",
      });
      expect(expRes.delivered).toBe(false);
      expect(expRes.errorCode).toBe("tiktok_token_expired");
      expect(expRes.reconnectRequired).toBe(true);
    });
  });

  describe("Unified 4-channel diagnostics report", () => {
    it("returns all four channels with safe status metadata and no secret values", async () => {
      const report = await buildUnifiedFourChannelDiagnostics("usr_diag_test");
      expect(report.channels.map((c) => c.channel)).toEqual([
        "facebook",
        "instagram",
        "whatsapp",
        "tiktok",
      ]);
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain("accessToken");
      expect(serialized).not.toContain("appSecret");
      expect(serialized).not.toContain("verifyTokenValue");
    });
  });
});
