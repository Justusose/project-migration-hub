import { z } from "zod";

export const SectionTypeSchema = z.enum([
  "promo_banner",
  "info_table",
  "faq_accordion",
  "highlight_grid",
  "inquiry_form",
  "announcement_strip",
]);

export type SectionType = z.infer<typeof SectionTypeSchema>;

export const PromoBannerDataSchema = z.object({
  eyebrow: z.string().max(80).default(""),
  headline: z.string().min(1).max(160),
  body: z.string().max(400).default(""),
  ctaLabel: z.string().min(1).max(50).default("Shop now"),
  ctaTarget: z.string().max(120).default("#catalog"),
});

export const InfoTableRowSchema = z.object({
  label: z.string().min(1).max(120),
  detail: z.string().min(1).max(200),
  note: z.string().max(160).optional(),
});

export const InfoTableDataSchema = z.object({
  subtitle: z.string().max(240).default(""),
  col1Label: z.string().min(1).max(60).default("Option"),
  col2Label: z.string().min(1).max(60).default("Details"),
  rows: z.array(InfoTableRowSchema).min(1).max(12),
});

export const FaqItemSchema = z.object({
  question: z.string().min(1).max(200),
  answer: z.string().min(1).max(500),
});

export const FaqAccordionDataSchema = z.object({
  subtitle: z.string().max(240).default(""),
  items: z.array(FaqItemSchema).min(1).max(10),
});

export const HighlightItemSchema = z.object({
  heading: z.string().min(1).max(100),
  description: z.string().min(1).max(260),
});

export const HighlightGridDataSchema = z.object({
  subtitle: z.string().max(240).default(""),
  items: z.array(HighlightItemSchema).min(1).max(6),
});

export const InquiryFieldSchema = z.object({
  label: z.string().min(1).max(80),
  placeholder: z.string().max(120).default(""),
  required: z.boolean().default(true),
});

export const InquiryFormDataSchema = z.object({
  subtitle: z.string().max(240).default(""),
  fields: z.array(InquiryFieldSchema).min(1).max(6),
  submitLabel: z.string().min(1).max(50).default("Send request"),
  successMessage: z.string().min(1).max(240).default("Request received. We will reply shortly."),
});

export const AnnouncementStripDataSchema = z.object({
  message: z.string().min(1).max(220),
  linkLabel: z.string().max(50).optional(),
  linkTarget: z.string().max(120).optional(),
});

export const StoreSectionSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("promo_banner"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: PromoBannerDataSchema,
  }),
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("info_table"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: InfoTableDataSchema,
  }),
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("faq_accordion"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: FaqAccordionDataSchema,
  }),
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("highlight_grid"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: HighlightGridDataSchema,
  }),
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("inquiry_form"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: InquiryFormDataSchema,
  }),
  z.object({
    id: z.string().min(1).max(80),
    type: z.literal("announcement_strip"),
    title: z.string().min(1).max(120),
    visible: z.boolean().default(true),
    order: z.number().int().min(0).default(0),
    promptOrigin: z.string().max(400).optional(),
    data: AnnouncementStripDataSchema,
  }),
]);

export type StoreSection = z.infer<typeof StoreSectionSchema>;

export const StorefrontProductSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(160),
  price: z.number().int().min(0),
  description: z.string().max(800).default(""),
  visible: z.boolean().default(true),
  category: z.string().max(60).optional(),
  stockCount: z.number().int().min(0).nullable().optional(),
  imageUrl: z.string().max(500).optional(),
});

export type StorefrontProduct = z.infer<typeof StorefrontProductSchema>;

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/;

export const StorefrontSnapshotSchema = z.object({
  slug: z.string().regex(SLUG_REGEX, "Slug must be 3-50 lowercase letters, numbers, or hyphens"),
  userId: z.string().min(1),
  businessName: z.string().min(1).max(160),
  businessType: z.string().max(80).default("retail"),
  headline: z.string().max(200).default(""),
  about: z.string().max(1200).default(""),
  whatsappPhone: z.string().max(40).default(""),
  deliveryNote: z.string().max(300).default(""),
  published: z.boolean().default(false),
  products: z.array(StorefrontProductSchema),
  sections: z.array(StoreSectionSchema),
  updatedAt: z.string().optional(),
});

export type StorefrontSnapshot = z.infer<typeof StorefrontSnapshotSchema>;

export interface PublicStorefrontPayload {
  slug: string;
  businessName: string;
  businessType: string;
  headline: string;
  about: string;
  whatsappPhone: string;
  deliveryNote: string;
  products: StorefrontProduct[];
  sections: StoreSection[];
  paystackConfigured: boolean;
}

export interface PendingStorefrontOrder {
  id: string;
  slug: string;
  userId: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  deliveryAddress: string;
  note?: string;
  itemsSummary: string;
  total: number;
  status: "awaiting" | "paid";
  channel: string;
  paymentReference?: string;
  paymentUrl?: string;
  createdAt: string;
  syncedToSupabase: boolean;
}

export interface PendingStorefrontInquiry {
  id: string;
  slug: string;
  userId: string;
  customerName: string;
  customerPhone?: string | undefined;
  channel: string;
  sectionTitle: string;
  body: string;
  createdAt: string;
  syncedToSupabase: boolean;
}

export interface TenantChannelsPublicStatus {
  slug: string;
  whatsapp: {
    connected: boolean;
    phoneNumberId: string;
    displayPhone: string;
    hasAccessToken: boolean;
    hasCustomVerifyToken: boolean;
    webhookPath: string;
  };
  instagram: {
    connected: boolean;
    accountId: string;
    handle: string;
    hasAccessToken: boolean;
    webhookPath: string;
  };
  facebook: {
    connected: boolean;
    pageId: string;
    pageName: string;
    hasAccessToken: boolean;
    webhookPath: string;
  };
  websiteChat: {
    connected: boolean;
    shopPath: string;
  };
}

export type ThreadStatusLabel = "needs_action" | "waiting_customer" | "handled";

export interface InboxStaffMember {
  id: string;
  name: string;
  role: string;
}

export interface InboxQuickReply {
  id: string;
  title: string;
  body: string;
  channel?: "all" | "WhatsApp" | "Instagram" | "Facebook" | undefined;
}

export interface InboxSuggestedReply {
  id: string;
  conversationId: string;
  draft: string;
  createdAt: string;
  source: "ai" | "template";
  status: "pending" | "approved" | "dismissed";
}

export interface InboxThreadMeta {
  conversationId: string;
  internalNote: string;
  assignedToId?: string | undefined;
  statusLabel?: ThreadStatusLabel | undefined;
  updatedAt?: string | undefined;
}

export interface TenantInboxWorkspacePublic {
  threadMeta: Record<string, InboxThreadMeta>;
  quickReplies: InboxQuickReply[];
  staff: InboxStaffMember[];
  pendingSuggestions: Record<string, InboxSuggestedReply>;
}

export interface ParsedInboxMedia {
  kind: "image" | "audio";
  url: string;
  mimeType: string;
  label: string;
}

export interface ParsedInboxMessage {
  media: ParsedInboxMedia[];
  text: string;
}

export function serializeMediaToken(item: ParsedInboxMedia): string {
  const safeLabel = item.label.replace(/[\]|[\r\n]/g, " ").trim() || item.kind;
  const safeMime =
    item.mimeType.replace(/[\]|[\r\n]/g, "").trim() ||
    (item.kind === "image" ? "image/jpeg" : "audio/ogg");
  const safeUrl = item.url.replace(/[\]|[\r\n]/g, "").trim();
  return `[[oja-media:${item.kind}|${safeUrl}|${safeMime}|${safeLabel}]]`;
}

export function parseInboxMessageBody(rawBody: string): ParsedInboxMessage {
  const media: ParsedInboxMedia[] = [];
  const regex = /\[\[oja-media:(image|audio)\|([^|\]]+)\|([^|\]]*)\|([^\]]*)\]\]/g;
  const text = rawBody
    .replace(regex, (_, kind: string, url: string, mimeType: string, label: string) => {
      const cleanUrl = url.trim();
      if (isSafeHttpOrLocalUrl(cleanUrl)) {
        media.push({
          kind: kind === "audio" ? "audio" : "image",
          url: cleanUrl,
          mimeType: mimeType.trim() || (kind === "audio" ? "audio/ogg" : "image/jpeg"),
          label: label.trim() || (kind === "audio" ? "Voice note" : "Image"),
        });
      }
      return "";
    })
    .trim();

  return { media, text };
}

export function slugifyShopName(input: string): string {
  const cleaned = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (cleaned.length >= 3) return cleaned;
  return cleaned ? `${cleaned}-shop` : "my-oja-shop";
}

export function normalizeNigerianWhatsApp(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("234") && digits.length >= 13) return digits;
  if (digits.startsWith("0") && digits.length === 11) return `234${digits.slice(1)}`;
  if (digits.length === 10 && /^[789]/.test(digits)) return `234${digits}`;
  return digits;
}

export function isSafeHttpOrLocalUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (trimmed.startsWith("#")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function formatNaira(amount: number): string {
  return "₦" + (Math.round(amount) || 0).toLocaleString("en-US");
}
