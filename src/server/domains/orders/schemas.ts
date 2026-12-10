// Extracted from api.server.ts — behaviour unchanged.
import { OrderDeliveryMethodSchema, OrderLineItemSchema, OrderPipelineStageSchema, OrderRefundFlagSchema } from "../../../lib/storefront-types";
import { z } from "zod";

export const CreateOrderPipelineSchema = z.object({
  initialStage: z.enum(["enquiry", "quoted", "awaiting_payment"]).default("awaiting_payment"),
  customerName: z.string().trim().min(1, "Customer name is required").max(160),
  customerPhone: z.string().trim().max(40).default(""),
  channel: z.string().trim().min(1).max(60).default("WhatsApp"),
  items: z.array(OrderLineItemSchema).max(50).default([]),
  deliveryMethod: OrderDeliveryMethodSchema.default("delivery"),
  deliveryArea: z.string().trim().max(120).default(""),
  deliveryAddress: z.string().trim().max(260).default(""),
  deliveryFee: z.number().int().min(0).max(5000000).default(0),
  discount: z.number().int().min(0).max(50000000).default(0),
  notes: z.string().trim().max(2000).default(""),
  enquiryMessage: z.string().trim().max(1000).default(""),
});

export const UpdateOrderPipelineSchema = z.object({
  key: z.string().trim().min(1).max(140),
  action: z
    .enum([
      "save_details",
      "convert_to_quote",
      "convert_to_awaiting",
      "mark_paid",
      "mark_delivered",
      "mark_delivery_transit",
      "set_override",
      "clear_override",
      "set_cancel",
      "set_refund",
      "save_notes",
      "log_reminder",
      "log_followup",
    ])
    .default("save_details"),
  items: z.array(OrderLineItemSchema).max(50).optional(),
  deliveryMethod: OrderDeliveryMethodSchema.optional(),
  deliveryArea: z.string().trim().max(120).optional(),
  deliveryAddress: z.string().trim().max(260).optional(),
  deliveryFee: z.number().int().min(0).max(5000000).optional(),
  discount: z.number().int().min(0).max(50000000).optional(),
  customerPhone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(2000).optional(),
  manualStage: OrderPipelineStageSchema.optional(),
  useManualOverride: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  cancelledReason: z.string().trim().max(300).optional(),
  refundFlag: OrderRefundFlagSchema.optional(),
  refundAmount: z.number().int().min(0).max(100000000).optional(),
  refundNote: z.string().trim().max(300).optional(),
  reminderLabel: z.string().trim().max(200).optional(),
});
