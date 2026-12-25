import { z } from "zod";
import {
  WhatsAppDeliveryStatusSchema,
  WhatsAppTemplateComponentsSchema,
  WhatsAppTemplateContextSourceSchema,
  WhatsAppTemplateStatusSchema,
} from "./whatsapp-templates";
import type { MetaChannelCapabilitySnapshot } from "./meta-permissions";
import { MerchantPayoutChangeSchema, MerchantSecurityNotificationSchema } from "./payout-security";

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
  imageUrl: z.string().max(1500).optional(),
});

export type StorefrontProduct = z.infer<typeof StorefrontProductSchema>;

export const StorefrontFaqItemSchema = z.object({
  id: z.string().min(1).max(80),
  question: z.string().max(220).default(""),
  answer: z.string().max(700).default(""),
});

export type StorefrontFaqItem = z.infer<typeof StorefrontFaqItemSchema>;

export const StorefrontTrustTestimonialSchema = z.object({
  id: z.string().min(1).max(80),
  customerName: z.string().max(100).default(""),
  quote: z.string().max(420).default(""),
  caption: z.string().max(120).default(""),
  mediaUrl: z.string().max(1500).default(""),
});

export type StorefrontTrustTestimonial = z.infer<typeof StorefrontTrustTestimonialSchema>;

export const StorefrontTrustIdentitySchema = z.object({
  physicalAddress: z.string().max(240).default(""),
  pickupHours: z.string().max(160).default(""),
  registrationLabel: z.string().max(140).default(""),
  operatingSince: z.string().max(60).default(""),
  supportPhone: z.string().max(40).default(""),
  supportEmail: z.string().max(140).default(""),
  responseTime: z.string().max(120).default(""),
  instagramHandle: z.string().max(140).default(""),
  facebookHandle: z.string().max(140).default(""),
  tiktokHandle: z.string().max(140).default(""),
  brandStory: z.string().max(700).default(""),
  founderPhotoUrl: z.string().max(1500).default(""),
  approved: z.boolean().default(false),
});

export const StorefrontTrustReturnsSchema = z.object({
  returnWindow: z.string().max(140).default(""),
  refundTimeline: z.string().max(140).default(""),
  damagedItemGuarantee: z.string().max(320).default(""),
  cancellationPolicy: z.string().max(240).default(""),
  approved: z.boolean().default(false),
});

export const StorefrontTrustDispatchSchema = z.object({
  orderCutoff: z.string().max(160).default(""),
  dispatchPartners: z.string().max(200).default(""),
  paymentTerms: z.string().max(220).default(""),
  packagingStandard: z.string().max(220).default(""),
  approved: z.boolean().default(false),
});

export const StorefrontTrustPaymentSchema = z.object({
  verifiedAccountName: z.string().max(160).default(""),
  bankName: z.string().max(120).default(""),
  receiptGuarantee: z.string().max(220).default(""),
  noHiddenFeesNote: z.string().max(220).default(""),
  approved: z.boolean().default(false),
});

export const StorefrontTrustProductProofSchema = z.object({
  authenticityGuarantee: z.string().max(280).default(""),
  sizeAndUsageGuide: z.string().max(360).default(""),
  storageAndCareNote: z.string().max(360).default(""),
  preOrderLeadTime: z.string().max(220).default(""),
  approved: z.boolean().default(false),
});

export const StorefrontTrustTrackRecordSchema = z.object({
  ordersFulfilledLabel: z.string().max(140).default(""),
  authenticityGuarantee: z.string().max(280).default(""),
  careAndSizingNote: z.string().max(320).default(""),
  faqs: z.array(StorefrontFaqItemSchema).max(12).default([]),
  testimonials: z.array(StorefrontTrustTestimonialSchema).max(8).default([]),
  approved: z.boolean().default(false),
});

export const StorefrontTrustConfigSchema = z.object({
  identity: StorefrontTrustIdentitySchema.default(() => ({
    physicalAddress: "",
    pickupHours: "",
    registrationLabel: "",
    operatingSince: "",
    supportPhone: "",
    supportEmail: "",
    responseTime: "",
    instagramHandle: "",
    facebookHandle: "",
    tiktokHandle: "",
    brandStory: "",
    founderPhotoUrl: "",
    approved: false,
  })),
  returnsPolicy: StorefrontTrustReturnsSchema.default(() => ({
    returnWindow: "",
    refundTimeline: "",
    damagedItemGuarantee: "",
    cancellationPolicy: "",
    approved: false,
  })),
  dispatchPolicy: StorefrontTrustDispatchSchema.default(() => ({
    orderCutoff: "",
    dispatchPartners: "",
    paymentTerms: "",
    packagingStandard: "",
    approved: false,
  })),
  paymentTrust: StorefrontTrustPaymentSchema.default(() => ({
    verifiedAccountName: "",
    bankName: "",
    receiptGuarantee: "",
    noHiddenFeesNote: "",
    approved: false,
  })),
  productProof: StorefrontTrustProductProofSchema.default(() => ({
    authenticityGuarantee: "",
    sizeAndUsageGuide: "",
    storageAndCareNote: "",
    preOrderLeadTime: "",
    approved: false,
  })),
  trackRecordAndFaq: StorefrontTrustTrackRecordSchema.default(() => ({
    ordersFulfilledLabel: "",
    authenticityGuarantee: "",
    careAndSizingNote: "",
    faqs: [],
    testimonials: [],
    approved: false,
  })),
});

export type StorefrontTrustIdentity = z.infer<typeof StorefrontTrustIdentitySchema>;
export type StorefrontTrustReturns = z.infer<typeof StorefrontTrustReturnsSchema>;
export type StorefrontTrustDispatch = z.infer<typeof StorefrontTrustDispatchSchema>;
export type StorefrontTrustPayment = z.infer<typeof StorefrontTrustPaymentSchema>;
export type StorefrontTrustProductProof = z.infer<typeof StorefrontTrustProductProofSchema>;
export type StorefrontTrustTrackRecord = z.infer<typeof StorefrontTrustTrackRecordSchema>;
export type StorefrontTrustConfig = z.infer<typeof StorefrontTrustConfigSchema>;
export type StorefrontTrustModuleKey = keyof StorefrontTrustConfig;

export interface PublicStorefrontTrustPayload {
  identity?: Omit<StorefrontTrustIdentity, "approved"> | undefined;
  returnsPolicy?: Omit<StorefrontTrustReturns, "approved"> | undefined;
  dispatchPolicy?: Omit<StorefrontTrustDispatch, "approved"> | undefined;
  paymentTrust?: Omit<StorefrontTrustPayment, "approved"> | undefined;
  productProof?: Omit<StorefrontTrustProductProof, "approved"> | undefined;
  trackRecordAndFaq?: Omit<StorefrontTrustTrackRecord, "approved"> | undefined;
}

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/;

export const META_PIXEL_ID_REGEX = /^\d{8,20}$/;
export const GA4_MEASUREMENT_ID_REGEX = /^G-[A-Z0-9]{6,16}$/;

export const StorefrontThemePresetSchema = z.enum([
  "botanical",
  "editorial_dark",
  "minimal_sand",
  "royal_violet",
  "terracotta",
]);
export type StorefrontThemePreset = z.infer<typeof StorefrontThemePresetSchema>;

export const StorefrontFontPairSchema = z.enum([
  "fraunces_jakarta",
  "jakarta_clean",
  "playfair_jakarta",
]);
export type StorefrontFontPair = z.infer<typeof StorefrontFontPairSchema>;

export const StorefrontThemeConfigSchema = z.object({
  preset: StorefrontThemePresetSchema.default("botanical"),
  fontPair: StorefrontFontPairSchema.default("fraunces_jakarta"),
  accentHex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  heroImageUrl: z.string().max(1500).default(""),
  announcementText: z.string().max(220).default(""),
});
export type StorefrontThemeConfig = z.infer<typeof StorefrontThemeConfigSchema>;

export const StorefrontCouponSchema = z.object({
  id: z.string().min(1).max(80),
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]/g, "")),
  kind: z.enum(["percent", "fixed"]).default("percent"),
  value: z.number().int().min(1).max(100_000_000),
  minSubtotal: z.number().int().min(0).max(100_000_000).default(0),
  maxUses: z.number().int().min(1).max(1_000_000).nullable().optional(),
  usedCount: z.number().int().min(0).default(0),
  expiresAt: z.string().max(60).optional(),
  active: z.boolean().default(true),
  description: z.string().max(140).default(""),
  createdAt: z.string(),
});
export type StorefrontCoupon = z.infer<typeof StorefrontCouponSchema>;

export const StorefrontPixelsSchema = z.object({
  metaPixelId: z.string().trim().max(24).default(""),
  ga4MeasurementId: z.string().trim().max(24).default(""),
});
export type StorefrontPixelsConfig = z.infer<typeof StorefrontPixelsSchema>;

export const StorefrontAnalyticsEventTypeSchema = z.enum([
  "store_view",
  "product_view",
  "add_to_bag",
  "checkout_start",
  "purchase",
]);
export type StorefrontAnalyticsEventType = z.infer<typeof StorefrontAnalyticsEventTypeSchema>;

export interface StorefrontAnalyticsDailyBucket {
  date: string;
  storeViews: number;
  productViews: number;
  addToBags: number;
  checkoutStarts: number;
  purchases: number;
  revenue: number;
}

export interface TenantStorefrontAnalytics {
  storeViews: number;
  productViews: number;
  addToBags: number;
  checkoutStarts: number;
  purchases: number;
  revenue: number;
  productViewCounts: Record<string, number>;
  daily: Record<string, StorefrontAnalyticsDailyBucket>;
  updatedAt: string;
}

export const AbandonedBagRecordSchema = z.object({
  id: z.string().min(1).max(80),
  slug: z.string().min(1).max(60),
  userId: z.string().min(1).max(100),
  customerName: z.string().max(120).default(""),
  customerPhone: z.string().max(40).default(""),
  customerEmail: z.string().max(160).default(""),
  itemsSummary: z.string().max(600),
  subtotal: z.number().int().min(0),
  status: z.enum(["open", "recovered", "dismissed"]).default("open"),
  recoveryDraftId: z.string().max(100).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AbandonedBagRecord = z.infer<typeof AbandonedBagRecordSchema>;

export const StorefrontSnapshotSchema = z.object({
  slug: z.string().regex(SLUG_REGEX, "Slug must be 3-50 lowercase letters, numbers, or hyphens"),
  userId: z.string().min(1),
  businessName: z.string().min(1).max(160),
  businessType: z.string().max(80).default("retail"),
  headline: z.string().max(200).default(""),
  about: z.string().max(1200).default(""),
  whatsappPhone: z.string().max(40).default(""),
  deliveryNote: z.string().max(300).default(""),
  customDomain: z.string().max(160).optional(),
  published: z.boolean().default(false),
  products: z.array(StorefrontProductSchema),
  sections: z.array(StoreSectionSchema),
  trust: StorefrontTrustConfigSchema.optional(),
  theme: StorefrontThemeConfigSchema.optional(),
  coupons: z.array(StorefrontCouponSchema).max(50).optional(),
  pixels: StorefrontPixelsSchema.optional(),
  updatedAt: z.string().optional(),
});

export type StorefrontSnapshot = z.infer<typeof StorefrontSnapshotSchema>;

export interface PublicStorefrontProductMedia {
  id: string;
  url: string;
  mimeType?: string | undefined;
  label?: string | undefined;
}

export interface PublicStorefrontVariantOption {
  id: string;
  name: string;
  values: string[];
}

export interface PublicStorefrontVariant {
  id: string;
  title: string;
  sku?: string | undefined;
  options: Record<string, string>;
  price: number;
  compareAtPrice?: number | null | undefined;
  stockCount?: number | null | undefined;
  available: boolean;
  imageUrl?: string | undefined;
}

export interface PublicStorefrontProduct extends StorefrontProduct {
  sku?: string | undefined;
  compareAtPrice?: number | null | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
  priceDisplay?: string | undefined;
  trackStock?: boolean | undefined;
  quoteNotes?: string | undefined;
  photos?: PublicStorefrontProductMedia[] | undefined;
  videos?: PublicStorefrontProductMedia[] | undefined;
  variantOptions?: PublicStorefrontVariantOption[] | undefined;
  variants?: PublicStorefrontVariant[] | undefined;
}

export interface PublicStorefrontReview {
  id: string;
  rating: number;
  comment: string;
  authorName: string;
  createdAt: string;
  productId?: string | undefined;
  verifiedPurchase?: boolean | undefined;
  orderNumber?: number | undefined;
}

export interface PublicStorefrontPayload {
  slug: string;
  officialDomain: string;
  baseDomain: string;
  customDomain?: string | undefined;
  businessName: string;
  businessType: string;
  headline: string;
  about: string;
  tagline?: string | undefined;
  city?: string | undefined;
  logoUrl?: string | undefined;
  hours?: BusinessHourDay[] | undefined;
  deliveryAreas?: DeliveryAreaItem[] | undefined;
  reviews?: PublicStorefrontReview[] | undefined;
  whatsappPhone: string;
  deliveryNote: string;
  products: PublicStorefrontProduct[];
  sections: StoreSection[];
  trust?: PublicStorefrontTrustPayload | undefined;
  theme?: StorefrontThemeConfig | undefined;
  pixels?: StorefrontPixelsConfig | undefined;
  hasActiveCoupons?: boolean | undefined;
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
  /** Immutable merchant/provider/asset/scoped-ID reference — prevents merging same-named buyers. */
  customerIdentityId?: string | undefined;
  provider?: "whatsapp" | "instagram" | "facebook" | "tiktok" | undefined;
  assetId?: string | undefined;
  externalCustomerId?: string | undefined;
  customerHandle?: string | undefined;
  conversationId?: string | undefined;
  channel: string;
  sectionTitle: string;
  body: string;
  createdAt: string;
  syncedToSupabase: boolean;
}

export interface ChannelHealthStatus {
  status: "healthy" | "warning" | "error" | "disconnected";
  detail: string;
  checkedAt?: string | undefined;
}

export interface TenantChannelsPublicStatus {
  slug: string;
  metaOAuthAvailable?: boolean | undefined;
  metaRedirectUri?: string | undefined;
  metaUnifiedInstagramAvailable?: boolean | undefined;
  metaLoginConfigs?:
    | Array<{
        useCase: string;
        label: string;
        configured: boolean;
        envVarUsed: string | null;
        maskedConfigId: string | null;
        tokenType: "system_user_token" | "user_token";
        usesEmbeddedSignup: boolean;
      }>
    | undefined;
  instagramOAuthAvailable?: boolean | undefined;
  instagramRedirectUri?: string | undefined;
  whatsapp: {
    connected: boolean;
    connectionMode?: "oauth" | "easy" | "manual" | undefined;
    phoneNumberId: string;
    wabaId?: string | undefined;
    businessId?: string | undefined;
    appId?: string | undefined;
    configId?: string | undefined;
    coexistenceMode?: boolean | undefined;
    displayPhone: string;
    hasAccessToken: boolean;
    hasCustomVerifyToken: boolean;
    webhookPath: string;
    health?: ChannelHealthStatus | undefined;
    capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  };
  instagram: {
    connected: boolean;
    connectionMode?: "oauth" | "easy" | "manual" | undefined;
    authProvider?: "meta" | "instagram_login" | undefined;
    accountId: string;
    handle: string;
    linkedPageId?: string | undefined;
    linkedPageName?: string | undefined;
    appId?: string | undefined;
    configId?: string | undefined;
    tokenType?:
      | "facebook_page_token"
      | "meta_user_token"
      | "system_user_token"
      | "instagram_user_token"
      | undefined;
    tokenRef?: string | undefined;
    grantedScopes?: string[] | undefined;
    tokenExpiresAt?: string | undefined;
    lastTokenRefreshAt?: string | undefined;
    expiringSoon?: boolean | undefined;
    connectionHistory?:
      | Array<{
          authProvider: "meta" | "instagram_login";
          accountId: string;
          handle: string;
          linkedPageId?: string | undefined;
          linkedPageName?: string | undefined;
          connectedAt: string;
          replacedAt?: string | undefined;
          reason?: string | undefined;
        }>
      | undefined;
    hasAccessToken: boolean;
    webhookPath: string;
    health?: ChannelHealthStatus | undefined;
    capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  };
  facebook: {
    connected: boolean;
    connectionMode?: "oauth" | "easy" | "manual" | undefined;
    pageId: string;
    pageName: string;
    appId?: string | undefined;
    configId?: string | undefined;
    businessId?: string | undefined;
    hasAccessToken: boolean;
    webhookPath: string;
    health?: ChannelHealthStatus | undefined;
    capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  };
  tiktokOAuthAvailable?: boolean | undefined;
  tiktokBusinessOAuthAvailable?: boolean | undefined;
  tiktokRedirectUri?: string | undefined;
  tiktokBusiness?: TikTokPublicChannelSlot | undefined;
  tiktok?: TikTokPublicChannelSlot | undefined;
  websiteChat: {
    connected: boolean;
    shopPath: string;
  };
}

export interface TikTokCreatorStats {
  followerCount?: number | undefined;
  followingCount?: number | undefined;
  likesCount?: number | undefined;
  videoCount?: number | undefined;
}

export interface TikTokPublicChannelSlot {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  accountType?: "business" | undefined;
  authMode?: "account_holder" | "advertiser" | undefined;
  openId: string;
  advertiserIds?: string[] | undefined;
  unionId?: string | undefined;
  displayName: string;
  username?: string | undefined;
  avatarUrl?: string | undefined;
  bioDescription?: string | undefined;
  profileDeepLink?: string | undefined;
  isVerified?: boolean | undefined;
  stats?: TikTokCreatorStats | undefined;
  scopes?: string[] | undefined;
  hasAccessToken: boolean;
  hasRefreshToken?: boolean | undefined;
  messagingEnabled?: boolean | undefined;
  tokenExpiresAt?: string | undefined;
  refreshExpiresAt?: string | undefined;
  webhookPath: string;
  health?: ChannelHealthStatus | undefined;
}

export const BusinessHourDaySchema = z.object({
  day: z.enum(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]),
  open: z.boolean(),
  from: z.string().max(10),
  to: z.string().max(10),
});

export const DeliveryAreaItemSchema = z.object({
  id: z.string().min(1).max(60),
  zone: z.string().min(1).max(120),
  fee: z.number().int().min(0).max(500000),
  eta: z.string().max(80).default("Same day / 24h"),
});

export const BusinessProfileSettingsSchema = z.object({
  logoUrl: z.string().max(1500).default(""),
  tagline: z.string().max(180).default(""),
  city: z.string().max(100).default("Lagos"),
  hours: z.array(BusinessHourDaySchema).length(7),
  deliveryAreas: z.array(DeliveryAreaItemSchema).max(30),
});

export const PaymentsSetupSchema = z.object({
  provider: z.enum(["paystack"]).default("paystack"),
  bankName: z.string().max(120).default(""),
  accountNumber: z.string().max(20).default(""),
  accountName: z.string().max(140).default(""),
  payoutSchedule: z.enum(["daily", "weekly", "manual"]).default("daily"),
  subaccountCode: z.string().max(80).default(""),
  checkoutCurrency: z.enum(["NGN", "GHS", "KES", "ZAR", "USD"]).default("NGN"),
  autoSendReceipt: z.boolean().default(true),
  verificationStatus: z.enum(["unverified", "verified"]).default("unverified"),
  verifiedAt: z.string().max(60).optional(),
  lastRemoteCheckAt: z.string().max(60).optional(),
  stepUpVerifiedAt: z.string().max(60).optional(),
  payoutHistory: z.array(MerchantPayoutChangeSchema).max(30).default([]),
  payoutNotifications: z.array(MerchantSecurityNotificationSchema).max(10).default([]),
});

export const WhatsAppTemplateItemSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(512),
  category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]),
  language: z.string().min(2).max(16).default("en"),
  status: WhatsAppTemplateStatusSchema,
  body: z.string().min(1).max(1024),
  metaTemplateId: z.string().max(120).optional(),
  rejectionReason: z.string().max(500).optional(),
  qualityScore: z.string().max(40).optional(),
  wabaId: z.string().max(120).optional(),
  lastSyncedAt: z.string().max(60).optional(),
  components: WhatsAppTemplateComponentsSchema.optional(),
  updatedAt: z.string(),
});

export const WhatsAppTemplateDispatchRecordSchema = z.object({
  id: z.string().min(1).max(120),
  idempotencyKey: z.string().min(1).max(200),
  wabaMessageId: z.string().max(180).optional(),
  recipientPhone: z.string().max(40),
  waDigits: z.string().max(40),
  customerName: z.string().max(160),
  customerIdentityId: z.string().max(120).optional(),
  conversationId: z.string().max(120).optional(),
  orderId: z.string().max(120).optional(),
  orderNumber: z.number().int().positive().optional(),
  paymentKey: z.string().max(140).optional(),
  followUpId: z.string().max(120).optional(),
  templateId: z.string().max(120),
  templateName: z.string().max(512),
  language: z.string().max(16),
  category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]),
  renderedHeader: z.string().max(200).optional(),
  renderedBody: z.string().max(2000),
  renderedFooter: z.string().max(200).optional(),
  contextSource: WhatsAppTemplateContextSourceSchema,
  status: WhatsAppDeliveryStatusSchema,
  statusUpdatedAt: z.string(),
  errorCode: z.string().max(60).optional(),
  errorMessage: z.string().max(400).optional(),
  createdAt: z.string(),
});
export type WhatsAppTemplateDispatchRecord = z.infer<typeof WhatsAppTemplateDispatchRecordSchema>;

export const NotificationPreferencesSchema = z.object({
  pushEnabled: z.boolean().default(false),
  inAppSound: z.boolean().default(true),
  newMessageAlert: z.boolean().default(true),
  newOrderAlert: z.boolean().default(true),
  paymentConfirmedAlert: z.boolean().default(true),
  unpaidReminderDigest: z.boolean().default(true),
  lowStockAlert: z.boolean().default(false),
  dailySummaryHour: z.string().max(10).default("18:00"),
});

export const UnifiedPlanIdSchema = z.preprocess(
  (v) => (typeof v === "string" && v.trim().toLowerCase() === "business" ? "pro" : v),
  z.enum(["free", "starter", "growth", "pro"]),
);

export const BillingInvoiceSchema = z.object({
  id: z.string().min(1).max(80),
  date: z.string(),
  description: z.string().max(200),
  amount: z.number().int().min(0),
  status: z.enum(["paid", "pending"]),
  reference: z.string().max(100).optional(),
  kind: z.enum(["plan", "topup"]),
  planId: UnifiedPlanIdSchema.optional(),
  creditsAdded: z.number().int().min(0).optional(),
});

export const BillingWorkspaceSchema = z.object({
  planId: UnifiedPlanIdSchema.default("free"),
  messageCredits: z.number().int().min(0).default(250),
  monthlyIncludedCredits: z.number().int().min(0).default(250),
  creditsUsedThisMonth: z.number().int().min(0).default(0),
  autoTopUp: z.boolean().default(false),
  invoices: z.array(BillingInvoiceSchema).max(50).default([]),
});

export const RegionPreferencesSchema = z.object({
  language: z.enum(["en", "en-NG", "pcm"]).default("en-NG"),
  country: z.enum(["NG", "GH", "KE", "ZA", "GB", "US"]).default("NG"),
  currency: z.enum(["NGN", "GHS", "KES", "ZAR", "GBP", "USD"]).default("NGN"),
  timezone: z.string().max(80).default("Africa/Lagos"),
  dateFormat: z.enum(["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]).default("DD/MM/YYYY"),
  timeFormat: z.enum(["12h", "24h"]).default("12h"),
  autoFormatPhones: z.boolean().default(true),
});

export const SuppressedContactSchema = z.object({
  id: z.string().min(1).max(80),
  contact: z.string().min(1).max(120),
  reason: z.string().max(160).default("Customer requested opt-out"),
  createdAt: z.string(),
});

export const PrivacyGovernanceSchema = z.object({
  autoHonorOptOut: z.boolean().default(true),
  optOutKeywords: z.string().max(240).default("STOP, UNSUBSCRIBE, CANCEL, NO MORE"),
  optOutAutoReply: z
    .string()
    .max(300)
    .default("You have been opted out of promotional updates. Reply START anytime to resume."),
  quietHoursEnabled: z.boolean().default(true),
  quietHoursStart: z.string().max(10).default("21:00"),
  quietHoursEnd: z.string().max(10).default("08:00"),
  suppressedContacts: z.array(SuppressedContactSchema).max(200).default([]),
});

export type BusinessHourDay = z.infer<typeof BusinessHourDaySchema>;
export type DeliveryAreaItem = z.infer<typeof DeliveryAreaItemSchema>;
export type BusinessProfileSettings = z.infer<typeof BusinessProfileSettingsSchema>;
export type PaymentsSetupConfig = z.infer<typeof PaymentsSetupSchema>;
export type WhatsAppTemplateItem = z.infer<typeof WhatsAppTemplateItemSchema>;
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;
export type BillingInvoice = z.infer<typeof BillingInvoiceSchema>;
export type BillingWorkspaceState = z.infer<typeof BillingWorkspaceSchema>;
export type RegionPreferences = z.infer<typeof RegionPreferencesSchema>;
export type SuppressedContact = z.infer<typeof SuppressedContactSchema>;
export type PrivacyGovernanceConfig = z.infer<typeof PrivacyGovernanceSchema>;

export interface TenantSettingsWorkspace {
  businessProfile: BusinessProfileSettings;
  payments: PaymentsSetupConfig;
  templates: WhatsAppTemplateItem[];
  autoSubmitStarterTemplates?: boolean | undefined;
  whatsappDispatches?: WhatsAppTemplateDispatchRecord[] | undefined;
  notifications: NotificationPreferences;
  billing: BillingWorkspaceState;
  region: RegionPreferences;
  privacy: PrivacyGovernanceConfig;
  updatedAt: string;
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
  channel?: "all" | "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | undefined;
}

export type InboxDeliveryStatus = "queued" | "sent" | "delivered" | "read" | "failed";

export interface InboxMessageDelivery {
  messageId: string;
  conversationId: string;
  status: InboxDeliveryStatus;
  provider: "whatsapp" | "instagram" | "facebook" | "tiktok" | "website" | "manual";
  providerMessageId?: string | undefined;
  mediaId?: string | undefined;
  mediaKind?: "image" | "audio" | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  reconnectChannel?: "whatsapp" | "instagram" | "facebook" | "tiktok" | undefined;
  attemptCount: number;
  retryText?: string | undefined;
  sentAt?: string | undefined;
  deliveredAt?: string | undefined;
  readAt?: string | undefined;
  updatedAt: string;
}

export interface InboxWhisperNote {
  id: string;
  body: string;
  authorLabel: string;
  createdAt: string;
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
  /** Linked Selliboo CRM customer UUID for collision-free order/phone lookup. */
  customerId?: string | undefined;
  /** Immutable customer identity bound to this conversation thread. */
  customerIdentityId?: string | undefined;
  provider?: "whatsapp" | "instagram" | "facebook" | "tiktok" | "website" | undefined;
  assetId?: string | undefined;
  externalCustomerId?: string | undefined;
  customerHandle?: string | undefined;
  lastCustomerMessageAt?: string | undefined;
  whisperNotes?: InboxWhisperNote[] | undefined;
  messageDeliveries?: Record<string, InboxMessageDelivery> | undefined;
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
  if (cleaned.length >= 3 && !isReservedSubdomain(cleaned)) return cleaned;
  return cleaned && !isReservedSubdomain(cleaned) ? `${cleaned}-shop` : "my-selliboo-shop";
}

export function normalizeNigerianWhatsApp(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("2340") && digits.length === 14) return `234${digits.slice(4)}`;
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

export const DEFAULT_STOREFRONT_BASE_DOMAIN = "selliboo.com.ng";

const LEGACY_BASE_DOMAINS = new Set(["oja.ng", "selliboo.ng"]);

const SELLIBOO_OFFICIAL_ROOTS = [
  "selliboo.com.ng",
  "selliboo.ng",
  "selliboo.app",
  "selliboo.com",
] as const;

const RESERVED_SUBDOMAINS = new Set([
  "www",
  "app",
  "api",
  "mail",
  "smtp",
  "admin",
  "cdn",
  "static",
  "assets",
  "docs",
  "status",
  "oja",
  "selliboo",
  "shop",
  "support",
  "help",
  "auth",
  "billing",
]);

export function isReservedSubdomain(slug: string): boolean {
  return RESERVED_SUBDOMAINS.has(slug.trim().toLowerCase());
}

export function extractSubdomainSlugFromSavedDomain(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
  if (!cleaned) return "";

  const knownSuffixes = [
    ".selliboo.com.ng",
    ".selliboo.ng",
    ".selliboo.app",
    ".selliboo.com",
    ".oja.ng",
    ".selliboo.localhost",
    ".localhost",
  ];
  for (const suffix of knownSuffixes) {
    if (cleaned.endsWith(suffix)) {
      const candidate = cleaned.slice(0, -suffix.length);
      return candidate && !candidate.includes(".") ? candidate : "";
    }
  }
  return !cleaned.includes(".") ? cleaned : "";
}

function normalizeDomainRoot(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/^\.+|\.+$/g, "");
  if (!cleaned || LEGACY_BASE_DOMAINS.has(cleaned)) {
    return DEFAULT_STOREFRONT_BASE_DOMAIN;
  }
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned) ? cleaned : DEFAULT_STOREFRONT_BASE_DOMAIN;
}

export function getStorefrontBaseDomain(): string {
  const viteEnv =
    typeof import.meta !== "undefined" &&
    (import.meta as { env?: Record<string, string | undefined> }).env
      ? (import.meta as { env?: Record<string, string | undefined> }).env?.[
          "VITE_STOREFRONT_BASE_DOMAIN"
        ]
      : undefined;
  const procEnv =
    typeof process !== "undefined" && process.env
      ? process.env["STOREFRONT_BASE_DOMAIN"] || process.env["VITE_STOREFRONT_BASE_DOMAIN"]
      : undefined;

  const configured = (viteEnv || procEnv || "").trim().toLowerCase();
  if (configured && !LEGACY_BASE_DOMAINS.has(configured)) {
    return normalizeDomainRoot(configured);
  }

  if (typeof window !== "undefined") {
    const cleanHost = window.location.hostname.toLowerCase();
    const matchedRoot = SELLIBOO_OFFICIAL_ROOTS.find(
      (root) => cleanHost === root || cleanHost.endsWith(`.${root}`),
    );
    if (matchedRoot) return matchedRoot;
  }

  return DEFAULT_STOREFRONT_BASE_DOMAIN;
}

export function buildStorefrontHostname(slug: string, baseDomain?: string): string {
  const cleanSlug = slug.trim().toLowerCase();
  const root = normalizeDomainRoot(baseDomain || getStorefrontBaseDomain());
  return `${cleanSlug}.${root}`;
}

export function buildStorefrontCanonicalUrl(
  slug: string,
  subPath = "/",
  baseDomain?: string,
): string {
  const host = buildStorefrontHostname(slug, baseDomain);
  const cleanPath = subPath.startsWith("/") ? subPath : `/${subPath}`;
  return `https://${host}${cleanPath === "/" ? "" : cleanPath}`;
}

export function isWildcardSubdomainCapableHost(hostname: string, baseDomain?: string): boolean {
  const cleanHost = (hostname || "").trim().toLowerCase().replace(/:\d+$/, "");
  if (!cleanHost) return false;
  const root = normalizeDomainRoot(baseDomain || getStorefrontBaseDomain());
  return (
    cleanHost === root ||
    cleanHost === `www.${root}` ||
    cleanHost === `app.${root}` ||
    cleanHost.endsWith(`.${root}`) ||
    cleanHost.endsWith(".selliboo.localhost") ||
    cleanHost.endsWith(".selliboo.com.ng") ||
    cleanHost.endsWith(".selliboo.ng") ||
    cleanHost.endsWith(".selliboo.app") ||
    cleanHost.endsWith(".selliboo.com")
  );
}

export function buildStorefrontLiveUrl(slug: string, subPath = "/", baseDomain?: string): string {
  const cleanSlug = slug.trim().toLowerCase();
  const cleanPath = subPath.startsWith("/") ? subPath : `/${subPath}`;
  const pathSuffix = cleanPath === "/" ? "" : cleanPath;

  if (typeof window !== "undefined") {
    const { hostname, origin, protocol, port } = window.location;
    const cleanHost = hostname.toLowerCase();
    const root = normalizeDomainRoot(baseDomain || getStorefrontBaseDomain());

    if (isStoreSubdomainHost(cleanSlug, cleanHost)) {
      return `${origin}${pathSuffix}`;
    }
    if (cleanHost.endsWith(".selliboo.localhost") || cleanHost === "selliboo.localhost") {
      const portSuffix = port ? `:${port}` : "";
      return `${protocol}//${cleanSlug}.selliboo.localhost${portSuffix}${pathSuffix}`;
    }
    if (isWildcardSubdomainCapableHost(cleanHost, root)) {
      return `https://${cleanSlug}.${root}${pathSuffix}`;
    }
    return `${origin}/shop/${encodeURIComponent(cleanSlug)}${pathSuffix}`;
  }

  return buildStorefrontCanonicalUrl(cleanSlug, cleanPath, baseDomain);
}

export function extractStoreSlugFromHost(hostHeader: string, baseDomain?: string): string | null {
  const cleanHost =
    (hostHeader || "").split(",")[0]?.trim().toLowerCase().replace(/:\d+$/, "") ?? "";
  if (!cleanHost) return null;

  const root = normalizeDomainRoot(baseDomain || getStorefrontBaseDomain());
  const suffixes = Array.from(
    new Set([
      `.${root}`,
      ".selliboo.com.ng",
      ".selliboo.ng",
      ".selliboo.app",
      ".selliboo.com",
      ".selliboo.localhost",
      ".localhost",
    ]),
  );

  for (const suffix of suffixes) {
    if (cleanHost.endsWith(suffix)) {
      const candidate = cleanHost.slice(0, -suffix.length);
      if (
        candidate &&
        !candidate.includes(".") &&
        !RESERVED_SUBDOMAINS.has(candidate) &&
        SLUG_REGEX.test(candidate)
      ) {
        return candidate;
      }
    }
  }

  return null;
}

export function isStoreSubdomainHost(slug: string, hostname?: string): boolean {
  if (!hostname) return false;
  const extracted = extractStoreSlugFromHost(hostname);
  return extracted === slug.trim().toLowerCase();
}

export function formatNaira(amount: number): string {
  return "₦" + (Math.round(amount) || 0).toLocaleString("en-US");
}

export const OrderPipelineStageSchema = z.enum([
  "enquiry",
  "quoted",
  "awaiting_payment",
  "paid",
  "delivered",
  "follow_up_due",
  "repeat",
]);

export type OrderPipelineStage = z.infer<typeof OrderPipelineStageSchema>;

export const OrderDeliveryMethodSchema = z.enum(["delivery", "pickup"]);
export type OrderDeliveryMethod = z.infer<typeof OrderDeliveryMethodSchema>;

export const OrderRefundFlagSchema = z.enum([
  "none",
  "requested",
  "pending",
  "failed",
  "partial",
  "refunded",
]);
export type OrderRefundFlag = z.infer<typeof OrderRefundFlagSchema>;

export const OrderLineItemSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  size: z.string().max(60).default(""),
  qty: z.number().int().min(1).max(999).default(1),
  unitPrice: z.number().int().min(0).max(50000000).default(0),
});

export type OrderLineItem = z.infer<typeof OrderLineItemSchema>;

export const OrderTimelineEventSchema = z.object({
  id: z.string().min(1).max(80),
  at: z.string(),
  type: z.enum([
    "enquiry",
    "quoted",
    "awaiting_payment",
    "payment",
    "delivered",
    "follow_up",
    "repeat",
    "override",
    "note",
    "delivery_fee",
    "cancelled",
    "refund",
    "system",
  ]),
  label: z.string().min(1).max(240),
  actor: z.enum(["auto", "seller", "customer", "payment"]).default("auto"),
});

export type OrderTimelineEvent = z.infer<typeof OrderTimelineEventSchema>;

export const OrderPipelineRecordSchema = z.object({
  key: z.string().min(1).max(140),
  orderId: z.string().max(100).optional(),
  orderNumber: z.number().int().min(1).optional(),
  conversationId: z.string().max(100).optional(),
  customerIdentityId: z.string().max(100).optional(),
  externalCustomerId: z.string().max(160).optional(),
  assetId: z.string().max(160).optional(),
  customerName: z.string().min(1).max(160),
  customerPhone: z.string().max(40).default(""),
  channel: z.string().max(60).default("WhatsApp"),
  items: z.array(OrderLineItemSchema).max(50).default([]),
  deliveryMethod: OrderDeliveryMethodSchema.default("delivery"),
  deliveryArea: z.string().max(120).default(""),
  deliveryAddress: z.string().max(260).default(""),
  deliveryFee: z.number().int().min(0).max(5000000).default(0),
  subtotal: z.number().int().min(0).max(100000000).default(0),
  discount: z.number().int().min(0).max(50000000).default(0),
  total: z.number().int().min(0).max(100000000).default(0),
  autoStage: OrderPipelineStageSchema.default("enquiry"),
  manualStage: OrderPipelineStageSchema.optional(),
  useManualOverride: z.boolean().default(false),
  notes: z.string().max(2000).default(""),
  cancelled: z.boolean().default(false),
  cancelledReason: z.string().max(300).default(""),
  cancelledAt: z.string().optional(),
  refundFlag: OrderRefundFlagSchema.default("none"),
  refundAmount: z.number().int().min(0).max(100000000).default(0),
  refundNote: z.string().max(300).default(""),
  quotedAt: z.string().optional(),
  paidAt: z.string().optional(),
  deliveredAt: z.string().optional(),
  lastReminderAt: z.string().optional(),
  lastTemplateDispatchId: z.string().max(120).optional(),
  lastDeliveryStatus: WhatsAppDeliveryStatusSchema.optional(),
  timeline: z.array(OrderTimelineEventSchema).max(120).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type OrderPipelineRecord = z.infer<typeof OrderPipelineRecordSchema>;

export interface TenantOrdersWorkspace {
  records: Record<string, OrderPipelineRecord>;
  updatedAt: string;
}

export function isPaidRevenueStatus(status: string | null | undefined): boolean {
  const s = (status ?? "").trim().toLowerCase();
  return s === "paid" || s === "delivery" || s === "delivered";
}

export const PaymentConfirmationStatusSchema = z.enum([
  "awaiting",
  "confirmed",
  "part-paid",
  "overpaid",
  "expired",
]);
export type PaymentConfirmationStatus = z.infer<typeof PaymentConfirmationStatusSchema>;

export const PaymentSettlementStatusSchema = z.enum([
  "pending",
  "payment_confirmed",
  "scheduled",
  "processing",
  "completed",
  "settled",
  "failed",
]);
export type PaymentSettlementStatus = z.infer<typeof PaymentSettlementStatusSchema>;

export const PaymentRecordSchema = z.object({
  key: z.string().min(1).max(140),
  orderId: z.string().max(100).optional(),
  orderNumber: z.number().int().min(1).optional(),
  conversationId: z.string().max(100).optional(),
  customerIdentityId: z.string().max(100).optional(),
  externalCustomerId: z.string().max(160).optional(),
  assetId: z.string().max(160).optional(),
  customerName: z.string().min(1).max(160),
  customerPhone: z.string().max(40).default(""),
  customerEmail: z.string().max(160).default(""),
  channel: z.string().max(60).default("WhatsApp"),
  itemsSummary: z.string().max(500).default(""),
  orderAmount: z.number().int().min(0).default(0),
  platformFee: z.number().int().min(0).default(0),
  providerFee: z.number().int().min(0).default(0),
  customerFeeShare: z.number().int().min(0).default(0),
  sellerFeeShare: z.number().int().min(0).default(0),
  checkoutAmount: z.number().int().min(0).default(0),
  netSettlement: z.number().int().min(0).default(0),
  subaccountCode: z.string().max(80).default(""),
  reference: z.string().max(120).default(""),
  paymentUrl: z.string().max(600).default(""),
  expiresAt: z.string().optional(),
  amountPaid: z.number().int().min(0).default(0),
  status: PaymentConfirmationStatusSchema.default("awaiting"),
  paystackStatus: z.string().max(40).default("pending"),
  paystackChannel: z.string().max(40).default(""),
  paidAt: z.string().optional(),
  receiptSent: z.boolean().default(false),
  receiptSentAt: z.string().optional(),
  receiptMessage: z.string().max(2000).default(""),
  receiptChannel: z.string().max(40).default(""),
  lastTemplateDispatchId: z.string().max(120).optional(),
  lastDeliveryStatus: WhatsAppDeliveryStatusSchema.optional(),
  nudgeDraft: z.string().max(1500).default(""),
  lastNudgeAt: z.string().optional(),
  settlementStatus: PaymentSettlementStatusSchema.default("pending"),
  settlementBatchId: z.string().max(80).default(""),
  settlementScheduledAt: z.string().optional(),
  settledAt: z.string().optional(),
  settlementFailureReason: z.string().max(300).optional(),
  refundStatus: OrderRefundFlagSchema.default("none"),
  // Only provider-confirmed refunds contribute to refundAmount.
  refundAmount: z.number().int().min(0).default(0),
  refundPendingAmount: z.number().int().min(0).optional(),
  refundReference: z.string().max(120).default(""),
  refundReason: z.string().max(300).default(""),
  refundFailureReason: z.string().max(300).optional(),
  refundConfirmationIds: z.array(z.string().max(120)).max(50).optional(),
  refundedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type PaymentRecord = z.infer<typeof PaymentRecordSchema>;

export interface TenantPaymentsWorkspace {
  transactions: Record<string, PaymentRecord>;
  updatedAt: string;
}

export function createEmptyStorefrontTrustConfig(): StorefrontTrustConfig {
  return StorefrontTrustConfigSchema.parse({});
}

function cleanStr(val?: string | null): string {
  return (val ?? "").trim();
}

export function buildSafeSocialProfileUrl(
  platform: "instagram" | "facebook" | "tiktok",
  rawInput?: string | null,
): string | null {
  const raw = cleanStr(rawInput);
  if (!raw) return null;
  if (/^(javascript|data|vbscript):/i.test(raw) || raw.startsWith("//")) {
    return null;
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
      return parsed.toString();
    } catch {
      return null;
    }
  }

  const handle = raw.replace(/^@+/, "").replace(/[^a-zA-Z0-9._-]/g, "");
  if (!handle) return null;

  if (platform === "instagram") return `https://instagram.com/${handle}`;
  if (platform === "facebook") return `https://facebook.com/${handle}`;
  return `https://tiktok.com/@${handle}`;
}

export function normalizeStorefrontTrustConfig(
  raw?: Partial<StorefrontTrustConfig> | null,
): StorefrontTrustConfig {
  const parsed = StorefrontTrustConfigSchema.safeParse(raw ?? {});
  const base = parsed.success ? parsed.data : createEmptyStorefrontTrustConfig();

  const rawFounderUrl = cleanStr(base.identity.founderPhotoUrl);
  const identity = {
    physicalAddress: cleanStr(base.identity.physicalAddress),
    pickupHours: cleanStr(base.identity.pickupHours),
    registrationLabel: cleanStr(base.identity.registrationLabel),
    operatingSince: cleanStr(base.identity.operatingSince),
    supportPhone: cleanStr(base.identity.supportPhone),
    supportEmail: cleanStr(base.identity.supportEmail),
    responseTime: cleanStr(base.identity.responseTime),
    instagramHandle: cleanStr(base.identity.instagramHandle),
    facebookHandle: cleanStr(base.identity.facebookHandle),
    tiktokHandle: cleanStr(base.identity.tiktokHandle),
    brandStory: cleanStr(base.identity.brandStory),
    founderPhotoUrl: isSafeHttpOrLocalUrl(rawFounderUrl) ? rawFounderUrl : "",
    approved: Boolean(base.identity.approved),
  };

  const returnsPolicy = {
    returnWindow: cleanStr(base.returnsPolicy.returnWindow),
    refundTimeline: cleanStr(base.returnsPolicy.refundTimeline),
    damagedItemGuarantee: cleanStr(base.returnsPolicy.damagedItemGuarantee),
    cancellationPolicy: cleanStr(base.returnsPolicy.cancellationPolicy),
    approved: Boolean(base.returnsPolicy.approved),
  };

  const dispatchPolicy = {
    orderCutoff: cleanStr(base.dispatchPolicy.orderCutoff),
    dispatchPartners: cleanStr(base.dispatchPolicy.dispatchPartners),
    paymentTerms: cleanStr(base.dispatchPolicy.paymentTerms),
    packagingStandard: cleanStr(base.dispatchPolicy.packagingStandard),
    approved: Boolean(base.dispatchPolicy.approved),
  };

  const paymentTrust = {
    verifiedAccountName: cleanStr(base.paymentTrust.verifiedAccountName),
    bankName: cleanStr(base.paymentTrust.bankName),
    receiptGuarantee: cleanStr(base.paymentTrust.receiptGuarantee),
    noHiddenFeesNote: cleanStr(base.paymentTrust.noHiddenFeesNote),
    approved: Boolean(base.paymentTrust.approved),
  };

  const productProof = {
    authenticityGuarantee: cleanStr(base.productProof.authenticityGuarantee),
    sizeAndUsageGuide: cleanStr(base.productProof.sizeAndUsageGuide),
    storageAndCareNote: cleanStr(base.productProof.storageAndCareNote),
    preOrderLeadTime: cleanStr(base.productProof.preOrderLeadTime),
    approved: Boolean(base.productProof.approved),
  };

  const faqs = (base.trackRecordAndFaq.faqs ?? [])
    .map((item) => ({
      id: cleanStr(item.id) || `faq_${Math.random().toString(36).slice(2, 8)}`,
      question: cleanStr(item.question),
      answer: cleanStr(item.answer),
    }))
    .filter((item) => item.question.length > 0 || item.answer.length > 0);

  const testimonials = (base.trackRecordAndFaq.testimonials ?? [])
    .map((item) => {
      const cleanMedia = cleanStr(item.mediaUrl);
      return {
        id: cleanStr(item.id) || `testi_${Math.random().toString(36).slice(2, 8)}`,
        customerName: cleanStr(item.customerName),
        quote: cleanStr(item.quote),
        caption: cleanStr(item.caption),
        mediaUrl: isSafeHttpOrLocalUrl(cleanMedia) ? cleanMedia : "",
      };
    })
    .filter(
      (item) => item.customerName.length > 0 || item.quote.length > 0 || item.mediaUrl.length > 0,
    );

  const trackRecordAndFaq = {
    ordersFulfilledLabel: cleanStr(base.trackRecordAndFaq.ordersFulfilledLabel),
    authenticityGuarantee: cleanStr(base.trackRecordAndFaq.authenticityGuarantee),
    careAndSizingNote: cleanStr(base.trackRecordAndFaq.careAndSizingNote),
    faqs,
    testimonials,
    approved: Boolean(base.trackRecordAndFaq.approved),
  };

  return {
    identity,
    returnsPolicy,
    dispatchPolicy,
    paymentTrust,
    productProof,
    trackRecordAndFaq,
  };
}

export interface TrustModuleCompletionStatus {
  filledCount: number;
  totalFields: number;
  isComplete: boolean;
  approved: boolean;
  isLive: boolean;
}

export type TrustCompletionSummary = Record<
  StorefrontTrustModuleKey,
  TrustModuleCompletionStatus
> & {
  completedCount: number;
  liveCount: number;
  totalModules: number;
};

export function getTrustModuleCompletion(
  rawTrust?: Partial<StorefrontTrustConfig> | null,
): TrustCompletionSummary {
  const trust = normalizeStorefrontTrustConfig(rawTrust);

  const identityFields = [
    trust.identity.physicalAddress,
    trust.identity.pickupHours,
    trust.identity.registrationLabel,
    trust.identity.operatingSince,
    trust.identity.supportPhone,
    trust.identity.supportEmail,
    trust.identity.responseTime,
    trust.identity.instagramHandle,
    trust.identity.facebookHandle,
    trust.identity.tiktokHandle,
    trust.identity.brandStory,
    trust.identity.founderPhotoUrl,
  ].filter((v) => v.length > 0).length;

  const returnsFields = [
    trust.returnsPolicy.returnWindow,
    trust.returnsPolicy.refundTimeline,
    trust.returnsPolicy.damagedItemGuarantee,
    trust.returnsPolicy.cancellationPolicy,
  ].filter((v) => v.length > 0).length;

  const dispatchFields = [
    trust.dispatchPolicy.orderCutoff,
    trust.dispatchPolicy.dispatchPartners,
    trust.dispatchPolicy.paymentTerms,
    trust.dispatchPolicy.packagingStandard,
  ].filter((v) => v.length > 0).length;

  const paymentFields = [
    trust.paymentTrust.verifiedAccountName,
    trust.paymentTrust.bankName,
    trust.paymentTrust.receiptGuarantee,
    trust.paymentTrust.noHiddenFeesNote,
  ].filter((v) => v.length > 0).length;

  const productProofFields = [
    trust.productProof.authenticityGuarantee,
    trust.productProof.sizeAndUsageGuide,
    trust.productProof.storageAndCareNote,
    trust.productProof.preOrderLeadTime,
  ].filter((v) => v.length > 0).length;

  const validFaqsCount = trust.trackRecordAndFaq.faqs.filter(
    (f) => f.question.trim().length > 0 && f.answer.trim().length > 0,
  ).length;
  const validTestimonialsCount = trust.trackRecordAndFaq.testimonials.filter(
    (t) => t.quote.trim().length > 0 || isSafeHttpOrLocalUrl(t.mediaUrl),
  ).length;
  const legacyTrackFields = [
    trust.trackRecordAndFaq.authenticityGuarantee,
    trust.trackRecordAndFaq.careAndSizingNote,
  ].filter((v) => v.length > 0).length;
  const trackCoreFields =
    (trust.trackRecordAndFaq.ordersFulfilledLabel.length > 0 ? 1 : 0) +
    (validFaqsCount > 0 ? 1 : 0) +
    (validTestimonialsCount > 0 ? 1 : 0);
  const trackTotalFilled = trackCoreFields + (legacyTrackFields > 0 ? 1 : 0);

  const identity: TrustModuleCompletionStatus = {
    filledCount: identityFields,
    totalFields: 12,
    isComplete: identityFields > 0,
    approved: trust.identity.approved,
    isLive: identityFields > 0 && trust.identity.approved,
  };

  const returnsPolicy: TrustModuleCompletionStatus = {
    filledCount: returnsFields,
    totalFields: 4,
    isComplete: returnsFields > 0,
    approved: trust.returnsPolicy.approved,
    isLive: returnsFields > 0 && trust.returnsPolicy.approved,
  };

  const dispatchPolicy: TrustModuleCompletionStatus = {
    filledCount: dispatchFields,
    totalFields: 4,
    isComplete: dispatchFields > 0,
    approved: trust.dispatchPolicy.approved,
    isLive: dispatchFields > 0 && trust.dispatchPolicy.approved,
  };

  const paymentTrust: TrustModuleCompletionStatus = {
    filledCount: paymentFields,
    totalFields: 4,
    isComplete: paymentFields > 0,
    approved: trust.paymentTrust.approved,
    isLive: paymentFields > 0 && trust.paymentTrust.approved,
  };

  const productProof: TrustModuleCompletionStatus = {
    filledCount: productProofFields,
    totalFields: 4,
    isComplete: productProofFields > 0,
    approved: trust.productProof.approved,
    isLive: productProofFields > 0 && trust.productProof.approved,
  };

  const trackRecordAndFaq: TrustModuleCompletionStatus = {
    filledCount: Math.min(3, trackTotalFilled),
    totalFields: 3,
    isComplete: trackTotalFilled > 0,
    approved: trust.trackRecordAndFaq.approved,
    isLive: trackTotalFilled > 0 && trust.trackRecordAndFaq.approved,
  };

  const modules = [
    identity,
    returnsPolicy,
    dispatchPolicy,
    paymentTrust,
    productProof,
    trackRecordAndFaq,
  ];
  return {
    identity,
    returnsPolicy,
    dispatchPolicy,
    paymentTrust,
    productProof,
    trackRecordAndFaq,
    completedCount: modules.filter((m) => m.isComplete).length,
    liveCount: modules.filter((m) => m.isLive).length,
    totalModules: modules.length,
  };
}

export function sanitizeApprovedStorefrontTrust(
  rawTrust?: Partial<StorefrontTrustConfig> | null,
): PublicStorefrontTrustPayload | undefined {
  if (!rawTrust) return undefined;
  const trust = normalizeStorefrontTrustConfig(rawTrust);
  const completion = getTrustModuleCompletion(trust);
  const out: PublicStorefrontTrustPayload = {};

  if (completion.identity.isLive) {
    const { approved: _approved, ...fields } = trust.identity;
    out.identity = {
      ...fields,
      founderPhotoUrl: isSafeHttpOrLocalUrl(fields.founderPhotoUrl) ? fields.founderPhotoUrl : "",
      instagramHandle: buildSafeSocialProfileUrl("instagram", fields.instagramHandle)
        ? fields.instagramHandle
        : "",
      facebookHandle: buildSafeSocialProfileUrl("facebook", fields.facebookHandle)
        ? fields.facebookHandle
        : "",
      tiktokHandle: buildSafeSocialProfileUrl("tiktok", fields.tiktokHandle)
        ? fields.tiktokHandle
        : "",
    };
  }

  if (completion.returnsPolicy.isLive) {
    const { approved: _approved, ...fields } = trust.returnsPolicy;
    out.returnsPolicy = fields;
  }

  if (completion.dispatchPolicy.isLive) {
    const { approved: _approved, ...fields } = trust.dispatchPolicy;
    out.dispatchPolicy = fields;
  }

  if (completion.paymentTrust.isLive) {
    const { approved: _approved, ...fields } = trust.paymentTrust;
    out.paymentTrust = fields;
  }

  if (completion.productProof.isLive) {
    const { approved: _approved, ...fields } = trust.productProof;
    out.productProof = fields;
  }

  if (completion.trackRecordAndFaq.isLive) {
    const { approved: _approved, faqs, testimonials, ...fields } = trust.trackRecordAndFaq;
    out.trackRecordAndFaq = {
      ...fields,
      faqs: faqs.filter((f) => f.question.trim().length > 0 && f.answer.trim().length > 0),
      testimonials: testimonials
        .map((t) => ({
          ...t,
          mediaUrl: isSafeHttpOrLocalUrl(t.mediaUrl) ? t.mediaUrl : "",
        }))
        .filter((t) => t.quote.trim().length > 0 || t.mediaUrl.length > 0),
    };
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export interface StorefrontThemeTokens {
  preset: StorefrontThemePreset;
  label: string;
  pageBg: string;
  surfaceBg: string;
  subtleBg: string;
  border: string;
  ink: string;
  muted: string;
  softMuted: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentOnSoft: string;
  ctaBg: string;
  ctaText: string;
  headerBg: string;
  headerInk: string;
  headerMuted: string;
  headerBorder: string;
  isDarkTheme: boolean;
  headingFontFamily: string;
}

export const STOREFRONT_THEME_PRESETS: Record<
  StorefrontThemePreset,
  Omit<StorefrontThemeTokens, "preset" | "headingFontFamily">
> = {
  botanical: {
    label: "Botanical Green",
    pageBg: "#FAFAF9",
    surfaceBg: "#FFFFFF",
    subtleBg: "#F2F3F2",
    border: "#E5E8E6",
    ink: "#111815",
    muted: "#53605A",
    softMuted: "#79847E",
    accent: "#0B5D46",
    accentHover: "#084735",
    accentSoft: "#EEF7F3",
    accentOnSoft: "#08392C",
    ctaBg: "#0B5D46",
    ctaText: "#FFFFFF",
    headerBg: "#FFFFFF",
    headerInk: "#111815",
    headerMuted: "#53605A",
    headerBorder: "#E5E8E6",
    isDarkTheme: false,
  },
  editorial_dark: {
    label: "Obsidian & Gold",
    pageBg: "#F6F5F2",
    surfaceBg: "#FFFFFF",
    subtleBg: "#ECEAE4",
    border: "#DFDDD5",
    ink: "#141413",
    muted: "#4F4D47",
    softMuted: "#6F6D66",
    accent: "#1F1E1B",
    accentHover: "#33312C",
    accentSoft: "#ECEAE4",
    accentOnSoft: "#141413",
    ctaBg: "#1F1E1B",
    ctaText: "#FFFFFF",
    headerBg: "#141413",
    headerInk: "#FAF9F6",
    headerMuted: "#C7C3B8",
    headerBorder: "#292825",
    isDarkTheme: true,
  },
  minimal_sand: {
    label: "Warm Linen",
    pageBg: "#FAF7F2",
    surfaceBg: "#FFFFFF",
    subtleBg: "#F2ECE3",
    border: "#E6DDD0",
    ink: "#1E1914",
    muted: "#5D5246",
    softMuted: "#7C6F62",
    accent: "#7C4D25",
    accentHover: "#5E3818",
    accentSoft: "#F5ECE2",
    accentOnSoft: "#5E3818",
    ctaBg: "#7C4D25",
    ctaText: "#FFFFFF",
    headerBg: "#FFFFFF",
    headerInk: "#1E1914",
    headerMuted: "#5D5246",
    headerBorder: "#E6DDD0",
    isDarkTheme: false,
  },
  royal_violet: {
    label: "Studio Plum",
    pageBg: "#F8F7FC",
    surfaceBg: "#FFFFFF",
    subtleBg: "#EFEBF9",
    border: "#E3DCF5",
    ink: "#16132B",
    muted: "#524E6E",
    softMuted: "#767196",
    accent: "#512AD8",
    accentHover: "#3E1CB0",
    accentSoft: "#F0EBFE",
    accentOnSoft: "#3E1CB0",
    ctaBg: "#512AD8",
    ctaText: "#FFFFFF",
    headerBg: "#FFFFFF",
    headerInk: "#16132B",
    headerMuted: "#524E6E",
    headerBorder: "#E3DCF5",
    isDarkTheme: false,
  },
  terracotta: {
    label: "Clay & Espresso",
    pageBg: "#FBF8F6",
    surfaceBg: "#FFFFFF",
    subtleBg: "#F4ECE8",
    border: "#E8DAD4",
    ink: "#211512",
    muted: "#5F4A44",
    softMuted: "#826A63",
    accent: "#9E3B21",
    accentHover: "#7D2C16",
    accentSoft: "#FBECE8",
    accentOnSoft: "#7D2C16",
    ctaBg: "#9E3B21",
    ctaText: "#FFFFFF",
    headerBg: "#FFFFFF",
    headerInk: "#211512",
    headerMuted: "#5F4A44",
    headerBorder: "#E8DAD4",
    isDarkTheme: false,
  },
};

function getRelativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return 0;
  const rgb = [0, 2, 4].map((idx) => {
    const val = Number.parseInt(clean.slice(idx, idx + 2), 16) / 255;
    return val <= 0.03928 ? val / 12.92 : ((val + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);
}

export function isAccessibleDarkAccentHex(hex?: string | null): boolean {
  if (!hex || !/^#[0-9A-Fa-f]{6}$/.test(hex)) return false;
  const lum = getRelativeLuminance(hex);
  const contrastOnWhite = 1.05 / (lum + 0.05);
  return contrastOnWhite >= 4.5;
}

export function normalizeStorefrontThemeConfig(
  raw?: Partial<StorefrontThemeConfig> | null,
): StorefrontThemeConfig {
  const parsed = StorefrontThemeConfigSchema.safeParse(raw ?? {});
  const base = parsed.success
    ? parsed.data
    : {
        preset: "botanical" as const,
        fontPair: "fraunces_jakarta" as const,
        heroImageUrl: "",
        announcementText: "",
      };
  const safeHero = isSafeHttpOrLocalUrl(base.heroImageUrl) ? base.heroImageUrl.trim() : "";
  return {
    preset: base.preset,
    fontPair: base.fontPair,
    ...(base.accentHex && isAccessibleDarkAccentHex(base.accentHex)
      ? { accentHex: base.accentHex.toUpperCase() }
      : {}),
    heroImageUrl: safeHero,
    announcementText: base.announcementText.trim(),
  };
}

export function resolveStorefrontThemeTokens(
  raw?: Partial<StorefrontThemeConfig> | null,
): StorefrontThemeTokens {
  const normalized = normalizeStorefrontThemeConfig(raw);
  const base = STOREFRONT_THEME_PRESETS[normalized.preset] ?? STOREFRONT_THEME_PRESETS.botanical;
  const accent =
    normalized.accentHex && isAccessibleDarkAccentHex(normalized.accentHex)
      ? normalized.accentHex
      : base.accent;
  const headingFontFamily =
    normalized.fontPair === "jakarta_clean"
      ? "'Plus Jakarta Sans', system-ui, sans-serif"
      : normalized.fontPair === "playfair_jakarta"
        ? "'Playfair Display', Georgia, serif"
        : "'Fraunces', Georgia, serif";

  return {
    preset: normalized.preset,
    ...base,
    accent,
    ctaBg:
      normalized.accentHex && isAccessibleDarkAccentHex(normalized.accentHex) ? accent : base.ctaBg,
    headingFontFamily,
  };
}

export function sanitizePublicPixels(
  raw?: Partial<StorefrontPixelsConfig> | null,
): StorefrontPixelsConfig | undefined {
  const metaPixelId = (raw?.metaPixelId ?? "").trim();
  const ga4MeasurementId = (raw?.ga4MeasurementId ?? "").trim().toUpperCase();
  const safeMeta = META_PIXEL_ID_REGEX.test(metaPixelId) ? metaPixelId : "";
  const safeGa4 = GA4_MEASUREMENT_ID_REGEX.test(ga4MeasurementId) ? ga4MeasurementId : "";
  if (!safeMeta && !safeGa4) return undefined;
  return {
    metaPixelId: safeMeta,
    ga4MeasurementId: safeGa4,
  };
}

export interface CouponValidationResult {
  valid: boolean;
  code: string;
  discountAmount: number;
  coupon?: StorefrontCoupon | undefined;
  reason?: string | undefined;
}

export function validateAndApplyCoupon(params: {
  coupons?: StorefrontCoupon[] | undefined;
  code: string;
  itemsSubtotal: number;
  nowMs?: number | undefined;
}): CouponValidationResult {
  const cleanCode = params.code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
  if (!cleanCode) {
    return { valid: false, code: "", discountAmount: 0, reason: "Enter a promo code." };
  }

  const list = params.coupons ?? [];
  const matched = list.find((c) => c.code.trim().toUpperCase() === cleanCode);
  if (!matched) {
    return {
      valid: false,
      code: cleanCode,
      discountAmount: 0,
      reason: "That promo code is not valid for this store.",
    };
  }

  if (!matched.active) {
    return {
      valid: false,
      code: cleanCode,
      discountAmount: 0,
      reason: "This promo code is currently paused.",
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  if (matched.expiresAt) {
    const expMs = new Date(matched.expiresAt).getTime();
    if (Number.isFinite(expMs) && nowMs > expMs) {
      return {
        valid: false,
        code: cleanCode,
        discountAmount: 0,
        reason: "This promo code has expired.",
      };
    }
  }

  if (typeof matched.maxUses === "number" && matched.usedCount >= matched.maxUses) {
    return {
      valid: false,
      code: cleanCode,
      discountAmount: 0,
      reason: "This promo code has reached its usage limit.",
    };
  }

  const subtotal = Math.max(0, Math.round(params.itemsSubtotal));
  if (matched.minSubtotal > 0 && subtotal < matched.minSubtotal) {
    return {
      valid: false,
      code: cleanCode,
      discountAmount: 0,
      reason: `Minimum order of ${formatNaira(matched.minSubtotal)} required for ${cleanCode}.`,
    };
  }

  const rawDiscount =
    matched.kind === "percent"
      ? Math.round((subtotal * Math.min(100, matched.value)) / 100)
      : matched.value;
  const discountAmount = Math.max(0, Math.min(subtotal, rawDiscount));

  return {
    valid: true,
    code: cleanCode,
    discountAmount,
    coupon: matched,
  };
}
