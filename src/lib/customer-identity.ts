import { z } from "zod";

export const CustomerIdentityProviderSchema = z.enum([
  "whatsapp",
  "instagram",
  "facebook",
  "tiktok",
]);

export type CustomerIdentityProvider = z.infer<typeof CustomerIdentityProviderSchema>;

export const DEFAULT_CUSTOMER_ASSET_ID = "default";

export interface CustomerIdentityRecord {
  /** Immutable tenant-scoped opaque identity ID (never derived from display name). */
  id: string;
  merchantId: string;
  provider: CustomerIdentityProvider;
  /** Connected channel asset ID (WA phone_number_id, IG account ID, FB page ID, TikTok open_id). */
  assetId: string;
  /** Provider-scoped customer ID (WA wa_id, IG IGSID, FB PSID, TikTok open_id/user_id). */
  providerScopedId: string;
  /** Canonical database key: `v2:<provider>:<enc(assetId)>:<enc(providerScopedId)>`. */
  identityKey: string;
  /** Mutable display attributes — never used as database identity keys. */
  displayName: string;
  handle?: string | undefined;
  phone?: string | undefined;
  /** Bound inbox conversation ID for this customer identity, when mirrored. */
  conversationId?: string | undefined;
  firstSeenAt: string;
  lastSeenAt: string;
  updatedAt: string;
}

export interface RedactedCustomerIdentityCandidate {
  identityId: string;
  displayName: string;
  handle?: string | undefined;
  provider: CustomerIdentityProvider;
  assetId: string;
  maskedId: string;
  conversationId?: string | undefined;
}

export type CustomerIdentityResolution =
  | {
      status: "resolved";
      recipientId: string;
      identity?: CustomerIdentityRecord | undefined;
      matchedBy:
        | "identity_id"
        | "conversation_id"
        | "scoped_key"
        | "explicit_recipient_id"
        | "unique_display_name"
        | "legacy_key";
    }
  | {
      status: "ambiguous";
      code: "ambiguous_customer_identity";
      reason: string;
      candidateCount: number;
      candidates: RedactedCustomerIdentityCandidate[];
    }
  | {
      status: "not_found";
      reason: string;
    };

/**
 * Normalizes channel labels and webhook provider names into one of the four
 * canonical messaging providers.
 */
export function normalizeCustomerProvider(raw: string): CustomerIdentityProvider {
  const v = (raw || "").trim().toLowerCase();
  if (v.includes("insta") || v === "ig") return "instagram";
  if (v.includes("face") || v.includes("messenger") || v === "fb") return "facebook";
  if (v.includes("tiktok") || v === "tt") return "tiktok";
  return "whatsapp";
}

export function customerProviderDisplayName(provider: CustomerIdentityProvider): string {
  switch (provider) {
    case "instagram":
      return "Instagram";
    case "facebook":
      return "Facebook";
    case "tiktok":
      return "TikTok";
    default:
      return "WhatsApp";
  }
}

export function normalizeCustomerAssetId(raw?: string | null): string {
  const clean = (raw ?? "").trim();
  return clean || DEFAULT_CUSTOMER_ASSET_ID;
}

export function normalizeProviderScopedId(provider: CustomerIdentityProvider, raw: string): string {
  const clean = (raw ?? "").trim();
  if (!clean) return "";
  if (provider === "whatsapp") {
    const digits = clean.replace(/\D+/g, "");
    if (digits.length >= 7 && digits.length <= 20 && /^[\d+\s().-]+$/.test(clean)) {
      return digits;
    }
  }
  return clean;
}

/**
 * Builds the canonical immutable contact key from `(provider, assetId, providerScopedId)`.
 * Display names are strictly excluded so customers sharing a name can never overwrite one another.
 */
export function buildCustomerIdentityKey(
  provider: CustomerIdentityProvider,
  assetId: string,
  providerScopedId: string,
): string {
  const safeAsset = normalizeCustomerAssetId(assetId);
  const safeScoped = normalizeProviderScopedId(provider, providerScopedId);
  return `v2:${provider}:${encodeURIComponent(safeAsset)}:${encodeURIComponent(safeScoped)}`;
}

export function parseCustomerIdentityKey(contactKey: string): {
  provider: CustomerIdentityProvider;
  assetId: string;
  providerScopedId: string;
} | null {
  if (!contactKey.startsWith("v2:")) return null;
  const parts = contactKey.split(":");
  if (parts.length !== 4) return null;
  const providerParsed = CustomerIdentityProviderSchema.safeParse(parts[1]);
  if (!providerParsed.success) return null;
  try {
    const assetId = decodeURIComponent(parts[2] ?? "").trim() || DEFAULT_CUSTOMER_ASSET_ID;
    const providerScopedId = decodeURIComponent(parts[3] ?? "").trim();
    if (!providerScopedId) return null;
    return {
      provider: providerParsed.data,
      assetId,
      providerScopedId,
    };
  } catch {
    return null;
  }
}

export function maskProviderScopedId(id: string): string {
  const clean = (id || "").trim();
  if (!clean) return "****";
  if (clean.length <= 4) return `***${clean.slice(-1)}`;
  return `***${clean.slice(-4)}`;
}

export function formatIdentityDisambiguationTag(
  providerScopedId?: string | null,
  handle?: string | null,
): string {
  const cleanHandle = (handle ?? "").trim();
  if (cleanHandle) {
    return cleanHandle.startsWith("@") ? cleanHandle : `@${cleanHandle}`;
  }
  const cleanId = (providerScopedId ?? "").trim();
  if (!cleanId) return "";
  return `ID …${cleanId.slice(-4)}`;
}

export function normalizeComparableHandle(raw?: string | null): string {
  return (raw ?? "").trim().replace(/^@+/, "").toLowerCase();
}

export function normalizeComparableDisplayName(raw?: string | null): string {
  return (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}
