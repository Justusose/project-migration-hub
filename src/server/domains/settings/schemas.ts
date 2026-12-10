// Extracted from api.server.ts — behaviour unchanged.
import { BusinessProfileSettingsSchema, NotificationPreferencesSchema, PaymentsSetupSchema, PrivacyGovernanceSchema, RegionPreferencesSchema, UnifiedPlanIdSchema, WhatsAppTemplateItemSchema } from "../../../lib/storefront-types";
import { z } from "zod";

export const SettingsSectionUpdateSchema = z.discriminatedUnion("section", [
  z.object({ section: z.literal("businessProfile"), data: BusinessProfileSettingsSchema }),
  z.object({ section: z.literal("payments"), data: PaymentsSetupSchema }),
  z.object({ section: z.literal("templates"), data: z.array(WhatsAppTemplateItemSchema).max(250) }),
  z.object({ section: z.literal("notifications"), data: NotificationPreferencesSchema }),
  z.object({ section: z.literal("region"), data: RegionPreferencesSchema }),
  z.object({ section: z.literal("privacy"), data: PrivacyGovernanceSchema }),
  z.object({
    section: z.literal("billingPrefs"),
    data: z.object({ autoTopUp: z.boolean() }),
  }),
]);

export const BillingCheckoutSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("plan"),
    planId: UnifiedPlanIdSchema,
    promoCode: z.string().max(40).optional(),
  }),
  z.object({
    kind: z.literal("topup"),
    packId: z.enum(["pack_500", "pack_2000", "pack_5000"]),
    promoCode: z.string().max(40).optional(),
  }),
]);
