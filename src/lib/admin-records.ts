import { z } from "zod";
import { MERCHANT_LIMIT_POLICIES } from "./rate-limit-policy";

/** Workspace data a Super Admin can manage per merchant, without code. */
export type RecordFieldType = "text" | "longtext" | "number" | "boolean" | "select" | "datetime" | "tags";

export interface RecordField {
  key: string;
  label: string;
  type: RecordFieldType;
  required?: boolean;
  options?: readonly string[];
}

export const ORDER_STATUSES = ["awaiting", "paid", "delivery", "delivered"] as const;
export const FOLLOW_UP_STATUSES = ["draft", "scheduled", "sent", "cancelled"] as const;

export const WORKSPACE_RESOURCES = {
  customers: {
    label: "Customers",
    singular: "customer",
    table: "customers",
    titleKey: "name",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "phone", label: "Phone", type: "text" },
      { key: "channel", label: "Channel", type: "text" },
      { key: "tags", label: "Tags (comma separated)", type: "tags" },
      { key: "notes", label: "Notes", type: "longtext" },
    ],
  },
  products: {
    label: "Products",
    singular: "product",
    table: "products",
    titleKey: "name",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "price", label: "Price (₦)", type: "number", required: true },
      { key: "description", label: "Description", type: "longtext" },
      { key: "visible", label: "Visible in shop", type: "boolean" },
    ],
  },
  orders: {
    label: "Orders",
    singular: "order",
    table: "orders",
    titleKey: "customer_name",
    fields: [
      { key: "order_number", label: "Order number", type: "number", required: true },
      { key: "customer_name", label: "Customer name", type: "text", required: true },
      { key: "items", label: "Items", type: "longtext", required: true },
      { key: "total", label: "Total (₦)", type: "number", required: true },
      { key: "status", label: "Status", type: "select", options: ORDER_STATUSES },
      { key: "channel", label: "Channel", type: "text" },
    ],
  },
  follow_ups: {
    label: "Follow-ups",
    singular: "follow-up",
    table: "follow_ups",
    titleKey: "customer_name",
    fields: [
      { key: "customer_name", label: "Customer name", type: "text", required: true },
      { key: "message", label: "Message", type: "longtext", required: true },
      { key: "kind", label: "Kind", type: "text" },
      { key: "status", label: "Status", type: "select", options: FOLLOW_UP_STATUSES },
      { key: "scheduled_for", label: "Scheduled for", type: "datetime" },
    ],
  },
} as const satisfies Record<
  string,
  { label: string; singular: string; table: string; titleKey: string; fields: readonly RecordField[] }
>;

export type WorkspaceResource = keyof typeof WORKSPACE_RESOURCES;
export const WORKSPACE_RESOURCE_KEYS = Object.keys(WORKSPACE_RESOURCES) as WorkspaceResource[];

export function isWorkspaceResource(v: string): v is WorkspaceResource {
  return v in WORKSPACE_RESOURCES;
}

const text = (max: number) => z.string().trim().max(max);
const naira = z.coerce.number().int("Use whole naira").min(0, "Cannot be negative").max(1_000_000_000);

const SCHEMAS = {
  customers: z.object({
    name: text(200).min(1, "Name is required"),
    phone: text(40).default(""),
    channel: text(40).default("Manual"),
    tags: z.array(text(40)).max(30).default([]),
    notes: text(4000).default(""),
  }),
  products: z.object({
    name: text(200).min(1, "Name is required"),
    price: naira,
    description: text(4000).default(""),
    visible: z.boolean().default(true),
  }),
  orders: z.object({
    order_number: z.coerce.number().int().min(1, "Order number must be 1 or more"),
    customer_name: text(200).min(1, "Customer name is required"),
    items: text(4000).min(1, "Items are required"),
    total: naira,
    status: z.enum(ORDER_STATUSES).default("awaiting"),
    channel: text(40).default("Manual"),
  }),
  follow_ups: z.object({
    customer_name: text(200).min(1, "Customer name is required"),
    message: text(4000).min(1, "Message is required"),
    kind: text(60).default("Follow-up"),
    status: z.enum(FOLLOW_UP_STATUSES).default("draft"),
    scheduled_for: z.string().datetime({ offset: true }).nullable().default(null),
  }),
};

/** Validate a create (full) or update (partial) payload; unknown keys are dropped. */
export function parseRecordInput(
  resource: WorkspaceResource,
  body: unknown,
  mode: "create" | "update",
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const base = SCHEMAS[resource];
  const schema = mode === "create" ? base : base.partial();
  const raw = body && typeof body === "object" ? { ...(body as Record<string, unknown>) } : {};
  if (mode === "update") {
    // partial() keeps defaults; only keep keys actually sent.
    const sent = new Set(Object.keys(raw));
    const r = schema.safeParse(raw);
    if (!r.success) return { ok: false, error: r.error.issues[0]?.message ?? "Invalid input" };
    const data = Object.fromEntries(Object.entries(r.data).filter(([k]) => sent.has(k)));
    if (Object.keys(data).length === 0) return { ok: false, error: "Nothing to update" };
    return { ok: true, data };
  }
  const r = schema.safeParse(raw);
  if (!r.success) return { ok: false, error: r.error.issues[0]?.message ?? "Invalid input" };
  return { ok: true, data: r.data as Record<string, unknown> };
}

export const CreateMerchantSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(10, "Password must be at least 10 characters").max(128),
  full_name: text(120).default(""),
  business_name: text(160).min(1, "Business name is required"),
  business_type: text(80).default(""),
  phone: text(40).default(""),
  plan: z.enum(["free", "starter", "growth", "pro"]).default("free"),
  reason: text(500).min(5, "Give a reason of at least 5 characters"),
});
export type CreateMerchantInput = z.input<typeof CreateMerchantSchema>;

export const MerchantLimitInputSchema = z.object({
  policy: z.enum(MERCHANT_LIMIT_POLICIES).default("all"),
  period: z.enum(["daily", "weekly", "monthly"]),
  max_requests: z.coerce.number().int("Use a whole number").min(1, "Limit must be at least 1").max(100_000_000),
  active: z.boolean().default(true),
  note: z.string().trim().max(500).default(""),
});
export type MerchantLimitInput = z.input<typeof MerchantLimitInputSchema>;
