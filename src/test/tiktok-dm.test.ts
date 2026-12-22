import { describe, expect, it } from "vitest";
import { parseTikTokDirectMessageEvent } from "../lib/tiktok-dm";

describe("parseTikTokDirectMessageEvent", () => {
  it("parses the documented TikTok Business Messaging object shape", () => {
    const parsed = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_12345",
      message_id: "msg_67890",
      message_type: "TEXT",
      text: { body: "Hi, is the silk dress available in size M?" },
      from_user: {
        role: "USER",
        id: "user_abc",
        display_name: "Amaka Okafor",
        profile_image: "https://cdn.tiktok.com/amaka.jpg",
      },
    });

    expect(parsed.skip).toBeUndefined();
    expect(parsed.text).toBe("Hi, is the silk dress available in size M?");
    expect(parsed.conversationId).toBe("conv_12345");
    expect(parsed.messageId).toBe("msg_67890");
    expect(parsed.messageType).toBe("TEXT");
    expect(parsed.userId).toBe("user_abc");
    expect(parsed.displayName).toBe("Amaka Okafor");
    expect(parsed.avatar).toBe("https://cdn.tiktok.com/amaka.jpg");
  });

  it("accepts plain string text and fallback sender objects", () => {
    const parsed = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_str_1",
      message_id: "msg_str_1",
      text: "Hello from legacy payload",
      sender: {
        id: "sender_99",
        display_name: "Tunde",
        profile_image: "https://cdn.tiktok.com/tunde.png",
      },
    });

    expect(parsed.skip).toBeUndefined();
    expect(parsed.text).toBe("Hello from legacy payload");
    expect(parsed.conversationId).toBe("conv_str_1");
    expect(parsed.userId).toBe("sender_99");
    expect(parsed.displayName).toBe("Tunde");
    expect(parsed.avatar).toBe("https://cdn.tiktok.com/tunde.png");
  });

  it("skips im_send_msg outbound echoes and BUSINESS_ACCOUNT senders", () => {
    const echoByEvent = parseTikTokDirectMessageEvent("im_send_msg", {
      conversation_id: "conv_echo_1",
      message_id: "msg_echo_1",
      message_type: "TEXT",
      text: { body: "Sure, we can ship tomorrow!" },
      from_user: { role: "USER", id: "user_1" },
    });
    expect(echoByEvent.skip).toBe("outbound_echo");

    const echoByRole = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_echo_2",
      message_id: "msg_echo_2",
      message_type: "TEXT",
      text: { body: "Reply sent from TikTok app" },
      from_user: { role: "BUSINESS_ACCOUNT", id: "biz_1" },
    });
    expect(echoByRole.skip).toBe("outbound_echo");
  });

  it("skips im_receive_msg_eu redacted events", () => {
    const parsed = parseTikTokDirectMessageEvent("im_receive_msg_eu", {
      message_id: "msg_eu_1",
    });
    expect(parsed.skip).toBe("eu_redacted");
  });

  it("skips empty payloads with no text and no non-text message_type", () => {
    expect(parseTikTokDirectMessageEvent("im_receive_msg", {}).skip).toBe("empty");
    expect(
      parseTikTokDirectMessageEvent("im_receive_msg", {
        message_type: "TEXT",
        text: { body: "   " },
      }).skip,
    ).toBe("empty");
  });

  it("returns placeholder text for non-text message types", () => {
    const img = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_img",
      message_id: "msg_img",
      message_type: "IMAGE",
      from_user: { role: "USER", id: "u_img", display_name: "Kemi" },
    });
    expect(img.skip).toBeUndefined();
    expect(img.text).toBe("[TikTok image message]");

    const video = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_vid",
      message_type: "VIDEO",
    });
    expect(video.text).toBe("[TikTok video message]");

    const share = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_share",
      message_type: "SHARE_POST",
    });
    expect(share.text).toBe("[TikTok shared post]");

    const sticker = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_stk",
      message_type: "STICKER",
    });
    expect(sticker.text).toBe("[TikTok sticker message]");

    const other = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "conv_oth",
      message_type: "OTHER",
    });
    expect(other.text).toBe("[TikTok message]");
  });

  it("parses nested message.text.text and sender.sender_id variants and skips BUSINESS echoes", () => {
    const parsed = parseTikTokDirectMessageEvent("im_receive_msg", {
      conversation_id: "cid_nested_1",
      sender: { sender_id: "u_nested_1", sender_type: "USER" },
      message: {
        message_id: "m_nested_1",
        message_type: "TEXT",
        text: { text: "Hello, is this still available?" },
      },
    });
    expect(parsed.skip).toBeUndefined();
    expect(parsed.conversationId).toBe("cid_nested_1");
    expect(parsed.userId).toBe("u_nested_1");
    expect(parsed.messageId).toBe("m_nested_1");
    expect(parsed.text).toBe("Hello, is this still available?");

    const echo = parseTikTokDirectMessageEvent("im_receive_msg", {
      sender: { sender_id: "biz_1", sender_type: "BUSINESS" },
      message: { message_type: "TEXT", text: { text: "Yes!" } },
    });
    expect(echo.skip).toBe("outbound_echo");
  });
});
