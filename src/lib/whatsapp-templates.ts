import { z } from "zod";

export const WHATSAPP_LOCALES = [
  { code: "en", label: "English (en)" },
  { code: "en_US", label: "English US (en_US)" },
  { code: "en_GB", label: "English UK (en_GB)" },
  { code: "pcm", label: "Nigerian Pidgin (pcm)" },
  { code: "fr", label: "French (fr)" },
  { code: "es", label: "Spanish (es)" },
  { code: "pt_BR", label: "Portuguese BR (pt_BR)" },
  { code: "ar", label: "Arabic (ar)" },
  { code: "ha", label: "Hausa (ha)" },
  { code: "yo", label: "Yoruba (yo)" },
  { code: "ig", label: "Igbo (ig)" },
] as const;

export const WhatsAppTemplateStatusSchema = z.enum([
  "approved",
  "pending",
  "rejected",
  "paused",
  "disabled",
  "link_mode",
]);
export type WhatsAppTemplateStatus = z.infer<typeof WhatsAppTemplateStatusSchema>;

export const WhatsAppTemplateCategorySchema = z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]);
export type WhatsAppTemplateCategory = z.infer<typeof WhatsAppTemplateCategorySchema>;

export const WhatsAppDeliveryStatusSchema = z.enum([
  "accepted",
  "sent",
  "delivered",
  "read",
  "failed",
]);
export type WhatsAppDeliveryStatus = z.infer<typeof WhatsAppDeliveryStatusSchema>;

export const WhatsAppTemplateContextSourceSchema = z.enum([
  "settings",
  "inbox",
  "orders",
  "payments",
  "followups",
  "auto_receipt",
  "scheduler",
]);
export type WhatsAppTemplateContextSource = z.infer<typeof WhatsAppTemplateContextSourceSchema>;

export const WhatsAppTemplateHeaderSchema = z.object({
  format: z.enum(["NONE", "TEXT", "IMAGE", "VIDEO", "DOCUMENT"]).default("NONE"),
  text: z.string().max(60).optional(),
  example: z.string().max(200).optional(),
});

export const WhatsAppTemplateButtonSchema = z.object({
  type: z.enum(["URL", "QUICK_REPLY", "PHONE_NUMBER"]),
  text: z.string().min(1).max(25),
  url: z.string().max(2000).optional(),
  phoneNumber: z.string().max(30).optional(),
  exampleUrl: z.string().max(2000).optional(),
});

export const WhatsAppTemplateComponentsSchema = z.object({
  header: WhatsAppTemplateHeaderSchema.optional(),
  body: z
    .object({
      text: z.string().max(1024),
      exampleValues: z.array(z.string().max(300)).max(20).optional(),
    })
    .optional(),
  footer: z
    .object({
      text: z.string().max(60),
    })
    .optional(),
  buttons: z.array(WhatsAppTemplateButtonSchema).max(3).optional(),
});
export type WhatsAppTemplateComponents = z.infer<typeof WhatsAppTemplateComponentsSchema>;

export interface WhatsAppTemplateLike {
  id: string;
  name: string;
  category: WhatsAppTemplateCategory;
  language: string;
  status: WhatsAppTemplateStatus;
  body: string;
  rejectionReason?: string | undefined;
  qualityScore?: string | undefined;
  metaTemplateId?: string | undefined;
  wabaId?: string | undefined;
  lastSyncedAt?: string | undefined;
  components?: WhatsAppTemplateComponents | undefined;
}

export interface WhatsAppTemplateVariableSlot {
  /** Exact lookup key, e.g. `body:1`, `header:1`, `button:0:1` */
  key: string;
  /** Numeric placeholder index (`1`, `2`, ...) */
  index: number;
  location: "header" | "body" | "button";
  buttonIndex?: number | undefined;
  label: string;
  example?: string | undefined;
}

export interface WhatsApp24hWindowEvaluation {
  windowOpen: boolean;
  lastInboundAt: string | null;
  expiresAt?: string | undefined;
  hoursRemaining: number;
}

export function mapMetaTemplateStatus(rawStatus?: string | null): WhatsAppTemplateStatus {
  const s = (rawStatus || "").trim().toUpperCase();
  if (s === "APPROVED") return "approved";
  if (s === "REJECTED") return "rejected";
  if (s === "PAUSED") return "paused";
  if (s === "DISABLED") return "disabled";
  return "pending";
}

export function mapMetaDeliveryStatus(rawStatus?: string | null): WhatsAppDeliveryStatus | null {
  const s = (rawStatus || "").trim().toLowerCase();
  if (s === "sent" || s === "delivered" || s === "read" || s === "failed" || s === "accepted") {
    return s;
  }
  return null;
}

const DELIVERY_RANK: Record<WhatsAppDeliveryStatus, number> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 99,
};

export function shouldAdvanceWhatsAppDeliveryStatus(
  current: WhatsAppDeliveryStatus | undefined,
  next: WhatsAppDeliveryStatus,
): boolean {
  if (!current) return true;
  if (next === "failed") return current !== "read" && current !== "delivered";
  if (current === "failed") return false;
  return DELIVERY_RANK[next] > DELIVERY_RANK[current];
}

export function extractPlaceholderIndices(text?: string | null): number[] {
  if (!text) return [];
  const seen = new Set<number>();
  const matches = text.matchAll(/\{\{\s*(\d+)\s*\}\}/g);
  for (const m of matches) {
    const idx = Number.parseInt(m[1] || "", 10);
    if (Number.isFinite(idx) && idx > 0 && idx <= 50) {
      seen.add(idx);
    }
  }
  return Array.from(seen).sort((a, b) => a - b);
}

export function extractWhatsAppTemplateVariables(
  template: Pick<WhatsAppTemplateLike, "body" | "components">,
): WhatsAppTemplateVariableSlot[] {
  const slots: WhatsAppTemplateVariableSlot[] = [];
  const header = template.components?.header;
  if (header?.format === "TEXT" && header.text) {
    for (const idx of extractPlaceholderIndices(header.text)) {
      slots.push({
        key: `header:${idx}`,
        index: idx,
        location: "header",
        label: `Header {{${idx}}}`,
        ...(idx === 1 && header.example ? { example: header.example } : {}),
      });
    }
  }

  const bodyText = template.components?.body?.text || template.body || "";
  const examples = template.components?.body?.exampleValues ?? [];
  for (const idx of extractPlaceholderIndices(bodyText)) {
    slots.push({
      key: `body:${idx}`,
      index: idx,
      location: "body",
      label: `Body {{${idx}}}`,
      ...(examples[idx - 1] ? { example: examples[idx - 1] } : {}),
    });
  }

  const buttons = template.components?.buttons ?? [];
  buttons.forEach((btn, buttonIndex) => {
    if (btn.type === "URL" && btn.url) {
      for (const idx of extractPlaceholderIndices(btn.url)) {
        slots.push({
          key: `button:${buttonIndex}:${idx}`,
          index: idx,
          location: "button",
          buttonIndex,
          label: `Button "${btn.text}" URL {{${idx}}}`,
          ...(btn.exampleUrl ? { example: btn.exampleUrl } : {}),
        });
      }
    }
  });

  return slots;
}

/**
 * Meta Cloud API rejects newlines, tabs, and 4+ consecutive spaces inside text parameters.
 */
export function sanitizeWhatsAppTemplateParam(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{4,}/g, "   ")
    .trim();
}

export function resolveVariableSlotValue(
  slot: WhatsAppTemplateVariableSlot,
  mapping?: Record<string, string> | null,
): string {
  if (!mapping) return "";
  const exact = mapping[slot.key];
  if (typeof exact === "string" && exact.trim()) return exact;
  if (slot.location === "body") {
    const bare = mapping[String(slot.index)] ?? mapping[`{{${slot.index}}}`];
    if (typeof bare === "string" && bare.trim()) return bare;
  }
  const fallbackBare = mapping[String(slot.index)] ?? mapping[`{{${slot.index}}}`];
  if (typeof fallbackBare === "string" && fallbackBare.trim()) return fallbackBare;
  return "";
}

export function validateWhatsAppTemplateVariables(
  template: Pick<WhatsAppTemplateLike, "body" | "components">,
  mapping?: Record<string, string> | null,
): {
  valid: boolean;
  slots: WhatsAppTemplateVariableSlot[];
  missingKeys: string[];
  errors: string[];
  resolved: Record<string, string>;
} {
  const slots = extractWhatsAppTemplateVariables(template);
  const missingKeys: string[] = [];
  const errors: string[] = [];
  const resolved: Record<string, string> = {};

  for (const slot of slots) {
    const raw = resolveVariableSlotValue(slot, mapping);
    const cleaned = sanitizeWhatsAppTemplateParam(raw);
    if (!cleaned) {
      missingKeys.push(slot.key);
      errors.push(`${slot.label} is required.`);
    } else if (cleaned.length > 1000) {
      errors.push(`${slot.label} exceeds 1000 characters.`);
    } else {
      resolved[slot.key] = cleaned;
    }
  }

  return {
    valid: errors.length === 0,
    slots,
    missingKeys,
    errors,
    resolved,
  };
}

export interface MetaTemplateSendComponent {
  type: "header" | "body" | "button";
  sub_type?: "url" | undefined;
  index?: string | undefined;
  parameters: Array<{ type: "text"; text: string }>;
}

export function buildMetaTemplateSendComponents(
  template: Pick<WhatsAppTemplateLike, "body" | "components">,
  mapping?: Record<string, string> | null,
): MetaTemplateSendComponent[] {
  const { slots, resolved } = validateWhatsAppTemplateVariables(template, mapping);
  const components: MetaTemplateSendComponent[] = [];

  const headerSlots = slots
    .filter((s) => s.location === "header")
    .sort((a, b) => a.index - b.index);
  if (headerSlots.length > 0) {
    components.push({
      type: "header",
      parameters: headerSlots.map((s) => ({
        type: "text",
        text: resolved[s.key] ?? "",
      })),
    });
  }

  const bodySlots = slots.filter((s) => s.location === "body").sort((a, b) => a.index - b.index);
  if (bodySlots.length > 0) {
    components.push({
      type: "body",
      parameters: bodySlots.map((s) => ({
        type: "text",
        text: resolved[s.key] ?? "",
      })),
    });
  }

  const buttonGroups = new Map<number, WhatsAppTemplateVariableSlot[]>();
  for (const s of slots) {
    if (s.location === "button" && typeof s.buttonIndex === "number") {
      const list = buttonGroups.get(s.buttonIndex) ?? [];
      list.push(s);
      buttonGroups.set(s.buttonIndex, list);
    }
  }
  for (const [buttonIdx, bSlots] of buttonGroups.entries()) {
    bSlots.sort((a, b) => a.index - b.index);
    components.push({
      type: "button",
      sub_type: "url",
      index: String(buttonIdx),
      parameters: bSlots.map((s) => ({
        type: "text",
        text: resolved[s.key] ?? "",
      })),
    });
  }

  return components;
}

function interpolatePlaceholders(
  rawText: string,
  location: "header" | "body" | "button",
  mapping?: Record<string, string> | null,
  buttonIndex?: number,
): string {
  return rawText.replace(/\{\{\s*(\d+)\s*\}\}/g, (match, numStr) => {
    const idx = Number.parseInt(numStr, 10);
    const key = location === "button" ? `button:${buttonIndex ?? 0}:${idx}` : `${location}:${idx}`;
    const value =
      mapping?.[key]?.trim() || mapping?.[String(idx)]?.trim() || mapping?.[match]?.trim();
    return value ? sanitizeWhatsAppTemplateParam(value) : `{{${idx}}}`;
  });
}

export function renderWhatsAppTemplatePreview(
  template: Pick<WhatsAppTemplateLike, "body" | "components">,
  mapping?: Record<string, string> | null,
): {
  header?: string | undefined;
  body: string;
  footer?: string | undefined;
  buttons: Array<{
    type: "URL" | "QUICK_REPLY" | "PHONE_NUMBER";
    text: string;
    resolvedUrl?: string | undefined;
    phoneNumber?: string | undefined;
  }>;
  fullText: string;
} {
  const headerRaw =
    template.components?.header?.format === "TEXT" ? template.components.header.text : undefined;
  const header = headerRaw ? interpolatePlaceholders(headerRaw, "header", mapping) : undefined;
  const bodyRaw = template.components?.body?.text || template.body || "";
  const body = interpolatePlaceholders(bodyRaw, "body", mapping);
  const footer = template.components?.footer?.text?.trim() || undefined;
  const buttons = (template.components?.buttons ?? []).map((btn, idx) => ({
    type: btn.type,
    text: btn.text,
    ...(btn.type === "URL" && btn.url
      ? { resolvedUrl: interpolatePlaceholders(btn.url, "button", mapping, idx) }
      : {}),
    ...(btn.type === "PHONE_NUMBER" && btn.phoneNumber ? { phoneNumber: btn.phoneNumber } : {}),
  }));

  const parts = [
    header,
    body,
    footer,
    ...buttons.map((b) => (b.resolvedUrl ? `[${b.text}: ${b.resolvedUrl}]` : `[${b.text}]`)),
  ].filter((x): x is string => Boolean(x && x.trim()));

  return {
    ...(header ? { header } : {}),
    body,
    ...(footer ? { footer } : {}),
    buttons,
    fullText: parts.join("\n\n"),
  };
}

export function evaluateWhatsApp24hWindow(
  lastInboundAt: string | null | undefined,
  nowMs = Date.now(),
): WhatsApp24hWindowEvaluation {
  if (!lastInboundAt) {
    return { windowOpen: false, lastInboundAt: null, hoursRemaining: 0 };
  }
  const parsedMs = Date.parse(lastInboundAt);
  if (!Number.isFinite(parsedMs) || parsedMs > nowMs + 60_000) {
    return { windowOpen: false, lastInboundAt: null, hoursRemaining: 0 };
  }
  const elapsedMs = Math.max(0, nowMs - parsedMs);
  const expiresMs = parsedMs + 24 * 3_600_000;
  const windowOpen = elapsedMs < 24 * 3_600_000;
  const hoursRemaining = windowOpen ? Math.max(0, (expiresMs - nowMs) / 3_600_000) : 0;
  return {
    windowOpen,
    lastInboundAt: new Date(parsedMs).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    hoursRemaining: Math.round(hoursRemaining * 10) / 10,
  };
}

export const CreateWhatsAppTemplateInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Template name is required")
    .max(512)
    .regex(
      /^[a-z0-9_]+$/,
      "Use lowercase letters, numbers, and underscores only (e.g. order_update_v1)",
    ),
  category: WhatsAppTemplateCategorySchema,
  language: z
    .string()
    .trim()
    .min(2)
    .max(16)
    .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "Choose a valid Meta locale code (e.g. en, en_US, pcm)"),
  headerFormat: z.enum(["NONE", "TEXT"]).default("NONE"),
  headerText: z.string().trim().max(60).optional(),
  headerExample: z.string().trim().max(200).optional(),
  bodyText: z.string().trim().min(1, "Body text is required").max(1024),
  bodyExamples: z.array(z.string().trim().max(300)).max(20).default([]),
  footerText: z.string().trim().max(60).optional(),
  buttons: z
    .array(
      z.object({
        type: z.enum(["URL", "QUICK_REPLY", "PHONE_NUMBER"]),
        text: z.string().trim().min(1).max(25),
        url: z.string().trim().max(2000).optional(),
        phoneNumber: z.string().trim().max(30).optional(),
        exampleUrl: z.string().trim().max(2000).optional(),
      }),
    )
    .max(3)
    .default([]),
});
export type CreateWhatsAppTemplateInput = z.infer<typeof CreateWhatsAppTemplateInputSchema>;

export function validateWhatsAppTemplateCreateInput(
  raw: CreateWhatsAppTemplateInput,
): { ok: true; metaComponents: Array<Record<string, unknown>> } | { ok: false; error: string } {
  const parsed = CreateWhatsAppTemplateInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message || "Invalid template structure." };
  }
  const d = parsed.data;
  const metaComponents: Array<Record<string, unknown>> = [];

  if (d.headerFormat === "TEXT") {
    const hText = d.headerText?.trim() || "";
    if (!hText) {
      return { ok: false, error: "Header text is required when header type is TEXT." };
    }
    const hIndices = extractPlaceholderIndices(hText);
    if (hIndices.length > 1 || (hIndices.length === 1 && hIndices[0] !== 1)) {
      return {
        ok: false,
        error: "WhatsApp template headers support at most one variable ({{1}}).",
      };
    }
    const headerComp: Record<string, unknown> = {
      type: "HEADER",
      format: "TEXT",
      text: hText,
    };
    if (hIndices.length === 1) {
      const ex = d.headerExample?.trim() || "";
      if (!ex) {
        return { ok: false, error: "Provide a sample value for header variable {{1}}." };
      }
      headerComp["example"] = { header_text: [ex] };
    }
    metaComponents.push(headerComp);
  }

  const bodyIndices = extractPlaceholderIndices(d.bodyText);
  if (bodyIndices.length > 0) {
    for (let expected = 1; expected <= bodyIndices.length; expected++) {
      if (bodyIndices[expected - 1] !== expected) {
        return {
          ok: false,
          error: `Body variables must be sequential starting at {{1}} (missing {{${expected}}}).`,
        };
      }
    }
    const examples: string[] = [];
    for (let i = 0; i < bodyIndices.length; i++) {
      const val = (d.bodyExamples[i] ?? "").trim();
      if (!val) {
        return {
          ok: false,
          error: `Provide an example value for body variable {{${i + 1}}} for Meta review.`,
        };
      }
      examples.push(val);
    }
    metaComponents.push({
      type: "BODY",
      text: d.bodyText,
      example: { body_text: [examples] },
    });
  } else {
    metaComponents.push({
      type: "BODY",
      text: d.bodyText,
    });
  }

  if (d.footerText?.trim()) {
    if (extractPlaceholderIndices(d.footerText).length > 0) {
      return { ok: false, error: "WhatsApp template footers cannot contain {{variables}}." };
    }
    metaComponents.push({
      type: "FOOTER",
      text: d.footerText.trim(),
    });
  }

  if (d.buttons.length > 0) {
    const cleanButtons: Array<Record<string, unknown>> = [];
    for (const btn of d.buttons) {
      if (btn.type === "QUICK_REPLY") {
        cleanButtons.push({ type: "QUICK_REPLY", text: btn.text });
      } else if (btn.type === "PHONE_NUMBER") {
        if (!btn.phoneNumber?.trim()) {
          return { ok: false, error: `Phone number is required for button "${btn.text}".` };
        }
        cleanButtons.push({
          type: "PHONE_NUMBER",
          text: btn.text,
          phone_number: btn.phoneNumber.trim(),
        });
      } else {
        const url = btn.url?.trim() || "";
        if (!/^https?:\/\//i.test(url)) {
          return {
            ok: false,
            error: `Button "${btn.text}" URL must start with https:// or http://.`,
          };
        }
        const urlVars = extractPlaceholderIndices(url);
        const btnObj: Record<string, unknown> = {
          type: "URL",
          text: btn.text,
          url,
        };
        if (urlVars.length > 0) {
          if (urlVars.length > 1 || urlVars[0] !== 1) {
            return {
              ok: false,
              error: `URL button "${btn.text}" supports at most one trailing variable ({{1}}).`,
            };
          }
          const exUrl = btn.exampleUrl?.trim() || "";
          if (!/^https?:\/\//i.test(exUrl)) {
            return {
              ok: false,
              error: `Provide a full sample URL for dynamic button "${btn.text}" (e.g. https://selliboo.com.ng/doc/sample).`,
            };
          }
          btnObj["example"] = [exUrl];
        }
        cleanButtons.push(btnObj);
      }
    }
    metaComponents.push({
      type: "BUTTONS",
      buttons: cleanButtons,
    });
  }

  return { ok: true, metaComponents };
}

export function buildTemplateVariableDefaults(
  slots: WhatsAppTemplateVariableSlot[],
  context: {
    customerName?: string | undefined;
    orderNumber?: number | string | undefined;
    amountText?: string | undefined;
    itemsSummary?: string | undefined;
    linkUrl?: string | undefined;
    shopName?: string | undefined;
    deliveryEta?: string | undefined;
  },
): Record<string, string> {
  const firstName =
    (context.customerName || "").trim().split(/\s+/)[0] ||
    context.customerName?.trim() ||
    "Customer";
  const orderNum = context.orderNumber ? String(context.orderNumber).replace(/^#/, "") : "";
  const candidates = [
    firstName,
    orderNum || context.amountText || context.shopName || "",
    context.amountText || context.itemsSummary || context.linkUrl || "",
    context.linkUrl || context.deliveryEta || context.shopName || "",
    context.shopName || context.deliveryEta || "",
  ];

  const out: Record<string, string> = {};
  let bodyPos = 0;
  for (const slot of slots) {
    if (slot.location === "header") {
      out[slot.key] = sanitizeWhatsAppTemplateParam(orderNum ? `#${orderNum}` : firstName);
    } else if (slot.location === "button") {
      out[slot.key] = sanitizeWhatsAppTemplateParam(context.linkUrl || "");
    } else {
      const val = candidates[bodyPos] ?? slot.example ?? "";
      out[slot.key] = sanitizeWhatsAppTemplateParam(val);
      bodyPos++;
    }
  }
  return out;
}
