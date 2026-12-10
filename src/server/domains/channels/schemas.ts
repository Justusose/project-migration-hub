// Extracted from api.server.ts — behaviour unchanged.
import { z } from "zod";

export const ConnectWhatsAppSchema = z
  .object({
    displayPhone: z.string().trim().max(30).default(""),
    phoneNumberId: z.string().trim().max(80).default(""),
    wabaId: z.string().trim().max(80).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
    registerPin: z.string().trim().max(10).optional(),
  })
  .refine(
    (d) => d.displayPhone.replace(/\D/g, "").length >= 7 || d.phoneNumberId.trim().length >= 3,
    {
      message: "Enter your business WhatsApp number or Cloud API Phone Number ID",
    },
  )
  .refine((d) => !d.registerPin || /^\d{6}$/.test(d.registerPin.trim()), {
    message: "Cloud API registration PIN must be exactly 6 digits",
  });

export const ConnectInstagramSchema = z
  .object({
    accountId: z.string().trim().max(80).default(""),
    handle: z.string().trim().max(80).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    authProvider: z.enum(["meta", "instagram_login"]).optional(),
    linkedPageId: z.string().trim().max(80).optional(),
    linkedPageName: z.string().trim().max(120).optional(),
    confirmSwitch: z.boolean().optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
  })
  .refine((d) => d.handle.replace(/^@/, "").length >= 2 || d.accountId.length >= 2, {
    message: "Enter your Instagram handle (e.g. @mybrand) or connect with Meta",
  });

export const ConnectFacebookSchema = z
  .object({
    pageId: z.string().trim().max(80).default(""),
    pageName: z.string().trim().max(120).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
  })
  .refine((d) => d.pageName.length >= 2 || d.pageId.length >= 2, {
    message: "Enter your Facebook Page name or connect with Meta",
  });

export const ConnectTikTokSchema = z
  .object({
    handle: z.string().trim().max(80).default(""),
    displayName: z.string().trim().max(120).default(""),
    accountType: z.literal("business").default("business"),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
  })
  .refine((d) => d.handle.replace(/^@/, "").length >= 2 || d.displayName.length >= 2, {
    message: "Enter your TikTok Business @handle (e.g. @mybrand)",
  });

export const ChannelReplySchema = z
  .object({
    channel: z.enum(["Instagram", "Facebook", "TikTok"]),
    customerName: z.string().trim().max(120).optional(),
    conversationId: z.string().trim().max(160).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    recipientId: z.string().trim().max(160).optional(),
    message: z.string().trim().min(1).max(1600),
  })
  .refine(
    (d) => Boolean(d.customerIdentityId || d.conversationId || d.recipientId || d.customerName),
    { message: "Specify a customerIdentityId, conversationId, recipientId, or customerName." },
  );
