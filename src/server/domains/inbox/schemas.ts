// Extracted from api.server.ts — behaviour unchanged.
import { z } from "zod";

export const SendWhatsAppBodySchema = z
  .object({
    customerName: z.string().trim().min(1, "Customer name is required").max(120),
    customerPhone: z.string().trim().max(30).optional(),
    message: z.string().trim().max(1600).optional(),
    orderNumber: z.number().int().positive().optional(),
    orderId: z.string().trim().max(120).optional(),
    paymentKey: z.string().trim().max(140).optional(),
    itemsSummary: z.string().trim().max(500).optional(),
    amount: z.number().int().min(0).optional(),
    attachPaystackLink: z.boolean().default(false),
    conversationId: z.string().trim().max(160).optional(),
    customerId: z.string().trim().max(120).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    templateId: z.string().trim().max(140).optional(),
    templateName: z.string().trim().max(512).optional(),
    templateLanguage: z.string().trim().max(24).optional(),
    templateVariables: z.record(z.string().max(1000)).optional(),
    contextPurpose: z
      .enum(["general", "order_update", "payment_nudge", "payment_receipt", "follow_up"])
      .optional(),
    idempotencyKey: z.string().trim().max(200).optional(),
  })
  .refine(
    (d) => Boolean(d.templateId || d.templateName || (d.message && d.message.trim().length > 0)),
    { message: "Message or WhatsApp template is required." },
  );

export const SendWhatsAppTemplateBodySchema = z
  .object({
    templateId: z.string().trim().min(1).max(140).optional(),
    templateName: z.string().trim().min(1).max(512).optional(),
    language: z.string().trim().min(2).max(24).optional(),
    recipientPhone: z.string().trim().min(5, "Customer WhatsApp phone number is required").max(40),
    customerName: z.string().trim().min(1, "Customer name is required").max(120),
    customerId: z.string().trim().max(120).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    conversationId: z.string().trim().max(160).optional(),
    orderId: z.string().trim().max(120).optional(),
    orderNumber: z.number().int().positive().optional(),
    paymentKey: z.string().trim().max(140).optional(),
    followUpId: z.string().trim().max(120).optional(),
    variables: z.record(z.string().max(1000)).optional(),
    contextSource: z
      .enum(["settings", "inbox", "orders", "payments", "followups", "auto_receipt", "scheduler"])
      .default("inbox"),
    contextPurpose: z
      .enum(["general", "order_update", "payment_nudge", "payment_receipt", "follow_up"])
      .optional(),
    idempotencyKey: z.string().trim().max(200).optional(),
  })
  .refine((d) => Boolean(d.templateId || d.templateName), {
    message: "Select a WhatsApp template ID or template name.",
  });

export const ThreadMetaSchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  internalNote: z.string().max(1500).optional(),
  assignedToId: z.string().max(80).optional(),
  statusLabel: z.enum(["needs_action", "waiting_customer", "handled"]).optional(),
  customerIdentityId: z.string().trim().min(1).max(160).optional(),
});

export const QuickRepliesSaveSchema = z.object({
  quickReplies: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        title: z.string().trim().min(1).max(80),
        body: z.string().trim().min(1).max(1000),
        channel: z.enum(["all", "WhatsApp", "Instagram", "Facebook"]).optional(),
      }),
    )
    .max(40),
});

export const StaffSaveSchema = z.object({
  staff: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(80),
        role: z.string().trim().min(1).max(60),
      }),
    )
    .max(25),
});

export const SuggestReplySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  customerName: z.string().trim().min(1).max(120),
  channel: z.string().trim().min(1).max(40),
  orderSummary: z.string().max(600).default(""),
  recentMessages: z
    .array(
      z.object({
        sender: z.string().max(30),
        body: z.string().max(1200),
      }),
    )
    .max(12)
    .default([]),
});

export const ResolveSuggestReplySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  action: z.enum(["approve", "dismiss"]),
});

export const UploadMediaSchema = z.object({
  kind: z.enum(["image", "audio"]),
  mimeType: z.string().trim().min(3).max(80),
  base64Data: z.string().min(4).max(9_000_000),
  label: z.string().trim().max(120).optional(),
});

export const InboxSendSchema = z
  .object({
    conversationId: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1, "Enter a message or attach media").max(4000),
    plainText: z.string().trim().max(1600).optional(),
    sender: z.enum(["you", "customer"]).default("you"),
    customerPhone: z.string().trim().max(40).optional(),
    customerId: z.string().trim().max(120).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    attachPaystackLink: z.boolean().default(false),
    orderNumber: z.number().int().positive().optional(),
    itemsSummary: z.string().trim().max(500).optional(),
    amount: z.number().int().min(0).optional(),
  });

export const InboxRetrySchema = z.object({
  conversationId: z.string().trim().min(1).max(160),
  messageId: z.string().trim().min(1).max(160),
});

export const InboxWhisperSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add").default("add"),
    conversationId: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1, "Whisper note cannot be empty").max(1500),
  }),
  z.object({
    action: z.literal("delete"),
    conversationId: z.string().trim().min(1).max(160),
    noteId: z.string().trim().min(1).max(120),
  }),
]);

export const InboxLinkCustomerSchema = z.object({
  conversationId: z.string().trim().min(1).max(160),
  customerId: z.string().trim().max(120),
});

export const InboxNewChatSchema = z.object({
  customerName: z.string().trim().min(1, "Enter the customer's name").max(120),
  phone: z.string().trim().max(40).optional(),
  channel: z.enum(["WhatsApp", "Instagram", "Facebook", "TikTok", "Website"]).default("WhatsApp"),
  firstMessage: z.string().trim().max(2000).optional(),
  existingCustomerId: z.string().trim().max(120).optional(),
});
