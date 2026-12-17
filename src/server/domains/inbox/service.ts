import type {
  InboxDeliveryStatus,
  InboxMessageDelivery,
  ParsedInboxMedia,
} from "../../../lib/storefront-types";
import { parseInboxMessageBody } from "../../../lib/storefront-types";

const DELIVERY_RANK: Record<InboxDeliveryStatus, number> = {
  queued: 0,
  failed: 1,
  sent: 2,
  delivered: 3,
  read: 4,
};

/**
 * Monotonic state progression for webhook delivery updates.
 * Allows retries (failed -> queued/sent) and live error reporting (queued/sent -> failed),
 * while preventing stale webhooks from downgrading delivered/read back to sent.
 */
export function shouldAdvanceInboxDeliveryStatus(
  current: InboxDeliveryStatus | undefined,
  next: InboxDeliveryStatus,
  options?: { isRetry?: boolean | undefined },
): boolean {
  if (!current) return true;
  if (options?.isRetry) {
    return current === "failed" || current === "queued";
  }
  if (current === next) return false;
  if (next === "failed") {
    return current === "queued" || current === "sent";
  }
  if (current === "failed") {
    return next === "queued" || next === "sent" || next === "delivered" || next === "read";
  }
  return DELIVERY_RANK[next] > DELIVERY_RANK[current];
}

export function applyDeliveryStatusUpdate(
  existing: InboxMessageDelivery,
  nextStatus: InboxDeliveryStatus,
  nowIso: string,
  extra?: {
    providerMessageId?: string | undefined;
    errorCode?: string | undefined;
    errorMessage?: string | undefined;
    reconnectChannel?: "whatsapp" | "instagram" | "facebook" | "tiktok" | undefined;
    isRetry?: boolean | undefined;
  },
): InboxMessageDelivery {
  if (!shouldAdvanceInboxDeliveryStatus(existing.status, nextStatus, { isRetry: extra?.isRetry })) {
    return existing;
  }

  return {
    ...existing,
    status: nextStatus,
    ...(extra?.providerMessageId ? { providerMessageId: extra.providerMessageId } : {}),
    ...(nextStatus === "failed"
      ? {
          ...(extra?.errorCode ? { errorCode: extra.errorCode } : {}),
          ...(extra?.errorMessage ? { errorMessage: extra.errorMessage } : {}),
          ...(extra?.reconnectChannel ? { reconnectChannel: extra.reconnectChannel } : {}),
        }
      : {
          errorCode: undefined,
          errorMessage: undefined,
          reconnectChannel: undefined,
        }),
    ...(nextStatus === "sent" && !existing.sentAt ? { sentAt: nowIso } : {}),
    ...(nextStatus === "delivered" ? { deliveredAt: existing.deliveredAt || nowIso } : {}),
    ...(nextStatus === "read"
      ? {
          deliveredAt: existing.deliveredAt || nowIso,
          readAt: existing.readAt || nowIso,
        }
      : {}),
    updatedAt: nowIso,
  };
}

export interface ExtractedInboxMediaRef extends ParsedInboxMedia {
  mediaId: string | null;
}

export function extractInboxMediaRefs(rawBody: string): {
  media: ExtractedInboxMediaRef[];
  text: string;
} {
  const parsed = parseInboxMessageBody(rawBody);
  return {
    text: parsed.text,
    media: parsed.media.map((item) => {
      const m = /^\/api\/inbox\/media\/([a-zA-Z0-9_-]{4,80})$/.exec(item.url.trim());
      return {
        ...item,
        mediaId: m?.[1] ?? null,
      };
    }),
  };
}

const WHATSAPP_AUDIO_MIMES = new Set([
  "audio/aac",
  "audio/mp4",
  "audio/mpeg",
  "audio/amr",
  "audio/ogg",
  "audio/opus",
]);

export function evaluateOutboundMediaCompatibility(params: {
  channel: "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | "Website";
  kind: "image" | "audio";
  mimeType: string;
}): { supported: boolean; normalizedMime: string; reason?: string | undefined } {
  const cleanMime = params.mimeType.split(";")[0]?.trim().toLowerCase() || "";
  if (params.channel === "Website") {
    return {
      supported: false,
      normalizedMime: cleanMime,
      reason: "Website conversations are saved internally and do not push to an external DM channel.",
    };
  }
  if (params.channel === "TikTok") {
    return {
      supported: false,
      normalizedMime: cleanMime,
      reason: "TikTok Business DM API only supports text replies — attachment saved in Selliboo.",
    };
  }
  if (params.kind === "image") {
    if (
      cleanMime === "image/jpeg" ||
      cleanMime === "image/png" ||
      cleanMime === "image/webp" ||
      cleanMime === "image/gif"
    ) {
      return { supported: true, normalizedMime: cleanMime };
    }
    return {
      supported: false,
      normalizedMime: cleanMime,
      reason: `Unsupported image format (${cleanMime || "unknown"}). Use JPEG or PNG.`,
    };
  }

  // Audio / voice notes
  if (params.channel === "WhatsApp") {
    if (WHATSAPP_AUDIO_MIMES.has(cleanMime)) {
      return { supported: true, normalizedMime: cleanMime };
    }
    return {
      supported: false,
      normalizedMime: cleanMime,
      reason: `WhatsApp Cloud API does not accept ${cleanMime || "this audio format"}. Record using OGG/Opus or MP4/AAC, or send text.`,
    };
  }

  // Instagram & Facebook Messenger accept mp4, mpeg, ogg, aac, wav, webm
  if (
    cleanMime === "audio/mp4" ||
    cleanMime === "audio/mpeg" ||
    cleanMime === "audio/ogg" ||
    cleanMime === "audio/aac" ||
    cleanMime === "audio/webm" ||
    cleanMime === "audio/wav"
  ) {
    return { supported: true, normalizedMime: cleanMime };
  }

  return {
    supported: false,
    normalizedMime: cleanMime,
    reason: `Unsupported audio format (${cleanMime || "unknown"}) for ${params.channel}.`,
  };
}

export interface CustomerMatchCandidate {
  id: string;
  name: string;
  phone: string;
}

export function resolveCustomerForThread<T extends CustomerMatchCandidate>(params: {
  customerName: string;
  boundCustomerId?: string | undefined;
  customers: T[];
}): {
  customer: T | null;
  ambiguousMatches: T[];
  matchedBy: "id" | "unique_name" | "ambiguous" | "none";
} {
  if (params.boundCustomerId) {
    const exact = params.customers.find((c) => c.id === params.boundCustomerId);
    if (exact) {
      return { customer: exact, ambiguousMatches: [], matchedBy: "id" };
    }
  }

  const key = params.customerName.trim().toLowerCase();
  if (!key) {
    return { customer: null, ambiguousMatches: [], matchedBy: "none" };
  }

  const nameMatches = params.customers.filter((c) => c.name.trim().toLowerCase() === key);
  if (nameMatches.length === 1) {
    return { customer: nameMatches[0]!, ambiguousMatches: [], matchedBy: "unique_name" };
  }
  if (nameMatches.length > 1) {
    return { customer: null, ambiguousMatches: nameMatches, matchedBy: "ambiguous" };
  }
  return { customer: null, ambiguousMatches: [], matchedBy: "none" };
}
