export interface ParsedTikTokDirectMessage {
  skip?: "outbound_echo" | "eu_redacted" | "empty";
  text: string;
  conversationId: string;
  userId: string;
  displayName: string;
  avatar: string;
  messageId: string;
  messageType: string;
}

const NON_TEXT_PLACEHOLDERS: Record<string, string> = {
  IMAGE: "[TikTok image message]",
  VIDEO: "[TikTok video message]",
  SHARE_POST: "[TikTok shared post]",
  STICKER: "[TikTok sticker message]",
  EMOJI: "[TikTok emoji message]",
  TEMPLATE: "[TikTok template message]",
  OTHER: "[TikTok message]",
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readStr(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

/**
 * Parses a TikTok Business Messaging webhook event into normalized DM fields.
 *
 * Handles both the documented object shape (`text: { body }`, `from_user: { role, id, display_name, profile_image }`)
 * and legacy plain-string `text` / `from` / `sender` payloads.
 */
export function parseTikTokDirectMessageEvent(
  event: string,
  content: Record<string, unknown>,
): ParsedTikTokDirectMessage {
  const normalizedEvent = (event || "").trim().toLowerCase();
  const nestedMessage = asRecord(content["message"]);
  const sender =
    content["from_user"] && typeof content["from_user"] === "object"
      ? asRecord(content["from_user"])
      : content["from"] && typeof content["from"] === "object"
        ? asRecord(content["from"])
        : asRecord(content["sender"]);

  const senderRole = readStr(
    sender["role"],
    sender["sender_type"],
    content["sender_type"],
  ).toUpperCase();
  const userId = readStr(
    sender["id"],
    sender["sender_id"],
    content["from_user_id"],
    content["user_id"],
    content["sender_id"],
  );
  const displayName = readStr(
    sender["display_name"],
    sender["name"],
    content["from_user_name"],
    content["display_name"],
  );
  const avatar = readStr(sender["profile_image"], content["profile_image"]);
  const conversationId = readStr(content["conversation_id"], nestedMessage["conversation_id"]);
  const messageId = readStr(
    content["message_id"],
    content["msg_id"],
    content["id"],
    nestedMessage["message_id"],
    nestedMessage["id"],
  );
  const messageType = readStr(
    content["message_type"],
    content["type"],
    nestedMessage["message_type"],
    nestedMessage["type"],
  ).toUpperCase();

  const textField = content["text"];
  const nestedMsgText = nestedMessage["text"];
  const text =
    typeof textField === "string" && textField.trim()
      ? textField.trim()
      : typeof nestedMsgText === "string" && nestedMsgText.trim()
        ? nestedMsgText.trim()
        : readStr(
            asRecord(textField)["body"],
            asRecord(textField)["text"],
            asRecord(nestedMsgText)["body"],
            asRecord(nestedMsgText)["text"],
            content["body"],
            asRecord(content["content"])["text"],
          );

  const base: ParsedTikTokDirectMessage = {
    text,
    conversationId,
    userId,
    displayName,
    avatar,
    messageId,
    messageType,
  };

  if (
    normalizedEvent === "im_send_msg" ||
    senderRole === "BUSINESS_ACCOUNT" ||
    senderRole === "BUSINESS"
  ) {
    return { ...base, skip: "outbound_echo" };
  }

  if (normalizedEvent === "im_receive_msg_eu") {
    return { ...base, skip: "eu_redacted" };
  }

  if (text) {
    return base;
  }

  if (!messageType || messageType === "TEXT") {
    return { ...base, skip: "empty" };
  }

  const placeholder =
    NON_TEXT_PLACEHOLDERS[messageType] ?? `[TikTok ${messageType.toLowerCase()} message]`;
  return { ...base, text: placeholder };
}
