// Extracted from api.server.ts — behaviour unchanged.
import { z } from "zod";

export const GeneratePaymentLinkSchema = z.object({
  key: z.string().trim().min(1).max(140),
  balanceOnly: z.boolean().optional(),
});

export const VerifyOrderPaymentSchema = z.object({
  key: z.string().trim().min(1).max(140),
  reference: z.string().trim().min(2).max(120).optional(),
});

export const SendPaymentNudgeSchema = z
  .object({
    key: z.string().trim().min(1).max(140),
    kind: z.enum(["nudge", "receipt"]),
    message: z.string().trim().max(2000).optional(),
    conversationId: z.string().trim().max(160).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    templatePayload: z
      .object({
        templateId: z.string().trim().min(1).max(140).optional(),
        templateName: z.string().trim().min(1).max(512).optional(),
        language: z.string().trim().min(2).max(24).optional(),
        variables: z.record(z.string().max(1000)).optional(),
        idempotencyKey: z.string().trim().max(200).optional(),
      })
      .refine((t) => Boolean(t.templateId || t.templateName), {
        message: "Template ID or name is required.",
      })
      .optional(),
  })
  .refine((d) => Boolean(d.templatePayload || (d.message && d.message.trim().length >= 2)), {
    message: "Enter a message or select an approved WhatsApp template.",
  });

export const ConnectPaystackSubaccountSchema = z.object({
  mode: z.enum(["create", "link"]),
  businessName: z.string().trim().max(120).optional(),
  bankCode: z.string().trim().max(30).optional(),
  bankName: z.string().trim().max(120).optional(),
  accountNumber: z.string().trim().max(20).optional(),
  existingSubaccountCode: z.string().trim().max(80).optional(),
  payoutSchedule: z.enum(["daily", "weekly", "manual"]).optional(),
  autoSendReceipt: z.boolean().optional(),
  currentPassword: z.string().min(6).max(200),
});

export const IssuePaymentRefundSchema = z.object({
  key: z.string().trim().min(1).max(140),
  refundType: z.enum(["partial", "full"]),
  amount: z.number().int().min(1).max(100000000),
  reason: z.string().trim().min(2).max(300),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});
