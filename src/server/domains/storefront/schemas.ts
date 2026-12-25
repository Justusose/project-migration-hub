// Extracted from api.server.ts — behaviour unchanged.
import { StorefrontAnalyticsEventTypeSchema } from "../../../lib/storefront-types";
import { z } from "zod";

export const AckPendingBodySchema = z.object({
  orderIds: z.array(z.string().min(1)).max(100).default([]),
  inquiryIds: z.array(z.string().min(1)).max(100).default([]),
});

export const CheckoutBodySchema = z.object({
  customerName: z.string().trim().min(2, "Enter your full name").max(120),
  customerPhone: z.string().trim().min(7, "Enter a valid phone or WhatsApp number").max(25),
  customerEmail: z
    .string()
    .trim()
    .email("Enter a valid email address")
    .optional()
    .or(z.literal("")),
  deliveryMethod: z.enum(["delivery", "pickup"]).default("delivery"),
  deliveryAreaId: z.string().trim().max(80).optional(),
  deliveryAddress: z.string().trim().min(2, "Enter a delivery address or pickup note").max(300),
  note: z.string().trim().max(400).optional(),
  whatsappOptIn: z.boolean().optional(),
  couponCode: z.string().trim().max(40).optional(),
  paymentMethod: z.enum(["paystack", "whatsapp"]),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        variantId: z.string().trim().max(100).optional(),
        variantTitle: z.string().trim().max(140).optional(),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1, "Add at least one item to your bag"),
});

export const InquirySubmitSchema = z.object({
  sectionId: z.string().min(1).max(80),
  customerName: z.string().trim().min(2, "Enter your name").max(120),
  contact: z.string().trim().max(80).optional(),
  answers: z.record(z.string().max(500)).default({}),
});

export const ValidateCouponBodySchema = z.object({
  code: z.string().trim().min(1, "Enter a promo code").max(40),
  itemsSubtotal: z.number().min(0).max(100_000_000),
});

export const TrackOrderBodySchema = z.object({
  orderQuery: z.string().trim().min(1, "Enter your order number or payment reference").max(80),
  phone: z.string().trim().min(7, "Enter the phone number used for this order").max(30),
});

export const AbandonedBagBodySchema = z.object({
  customerName: z.string().trim().max(120).default(""),
  customerPhone: z.string().trim().min(7, "Enter a valid phone number").max(30),
  customerEmail: z.string().trim().max(160).default(""),
  itemsSummary: z.string().trim().min(1).max(600),
  subtotal: z.number().int().min(0).max(100_000_000),
});

export const PublicReviewBodySchema = z.object({
  productId: z.string().trim().max(100).optional(),
  orderNumber: z.coerce.number().int().min(1).max(9_999_999),
  phone: z.string().trim().min(7, "Enter the phone number used on your order").max(30),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(5, "Write a brief review (at least 5 characters)").max(800),
});

export const TrackEventBodySchema = z.object({
  event: StorefrontAnalyticsEventTypeSchema.exclude(["purchase"]),
  productId: z.string().trim().max(100).optional(),
});

export const UpdateAbandonedBagStatusSchema = z.object({
  bagId: z.string().trim().min(1).max(80),
  status: z.enum(["open", "recovered", "dismissed"]),
});
