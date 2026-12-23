/**
 * Shared pure Meta Template Starter Pack, Pre-Submit Compliance Linter,
 * Rejection & Permission Recovery Guide, Version Bumper, and Smart Inbox Recommender.
 *
 * Zero Node.js, network, or secret dependencies — shared across client UI and server routes.
 */

import { isStrictNonPromotionalUtilityContent } from "./messenger-utility";
import {
  extractPlaceholderIndices,
  type WhatsAppTemplateCategory,
  type WhatsAppTemplateLike,
} from "./whatsapp-templates";

export type MetaTemplateTriggerKey =
  | "order_confirmed"
  | "payment_verified"
  | "dispatched"
  | "pickup_ready"
  | "payment_reminder"
  | "customer_checkin";

export interface MetaStarterTemplateDefinition {
  key: MetaTemplateTriggerKey;
  label: string;
  description: string;
  name: string;
  category: "UTILITY" | "MARKETING";
  whatsappLanguage: string;
  messengerLanguage: string;
  channels: ReadonlyArray<"whatsapp" | "messenger">;
  headerText?: string | undefined;
  headerExample?: string | undefined;
  bodyText: string;
  exampleValues: readonly string[];
  strictBodyText: string;
  strictExampleValues: readonly string[];
  footerText?: string | undefined;
  buttonLabel?: string | undefined;
}

export const META_STARTER_TEMPLATE_PACK: readonly MetaStarterTemplateDefinition[] = [
  {
    key: "order_confirmed",
    label: "Order confirmed",
    description: "Sent when a customer places a new order from your store or chat.",
    name: "selliboo_order_confirmed_v1",
    category: "UTILITY",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp", "messenger"],
    bodyText:
      "Hello {{1}}, your order #{{2}} for {{3}} has been confirmed. Total amount: {{4}}. We will share your next update here.",
    exampleValues: ["Adaeze", "1048", "Linen Midi Dress", "₦28,500"],
    strictBodyText:
      "Order confirmation for {{1}}: Order #{{2}} for {{3}} totaling {{4}} has been confirmed and processing has started.",
    strictExampleValues: ["Adaeze", "1048", "Linen Midi Dress", "₦28,500"],
    footerText: "Order status notification",
    buttonLabel: "View Order Receipt",
  },
  {
    key: "payment_verified",
    label: "Payment verified & receipt",
    description: "Confirms a Paystack payment and lets the buyer open their receipt.",
    name: "selliboo_payment_verified_v1",
    category: "UTILITY",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp", "messenger"],
    bodyText:
      "Hi {{1}}, we verified your payment of {{2}} for order #{{3}}. Your official receipt is ready whenever you need it.",
    exampleValues: ["Chidi", "₦42,000", "1052"],
    strictBodyText:
      "Payment receipt for {{1}}: Payment of {{2}} for order #{{3}} has been verified and recorded.",
    strictExampleValues: ["Chidi", "₦42,000", "1052"],
    footerText: "Payment confirmation notice",
    buttonLabel: "Open Receipt",
  },
  {
    key: "dispatched",
    label: "Dispatched with rider",
    description: "Updates the buyer once their package leaves your shop for delivery.",
    name: "selliboo_dispatch_update_v1",
    category: "UTILITY",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp", "messenger"],
    bodyText:
      "Update on order #{{1}}: your package is now with the dispatch rider heading to {{2}}. Please keep your phone reachable for delivery.",
    exampleValues: ["1052", "Lekki Phase 1, Lagos"],
    strictBodyText:
      "Dispatch notification for order #{{1}}: Your package has left our shop for delivery to {{2}}. Delivery is now in progress.",
    strictExampleValues: ["1052", "Lekki Phase 1, Lagos"],
    footerText: "Delivery status notification",
    buttonLabel: "Track Delivery",
  },
  {
    key: "pickup_ready",
    label: "Ready for pickup",
    description: "Notifies customers when a walk-in or pickup order is packed and waiting.",
    name: "selliboo_pickup_ready_v1",
    category: "UTILITY",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp", "messenger"],
    bodyText:
      "Order update for {{1}}: your order #{{2}} is now ready for pickup at {{3}}. Please present your order number at collection.",
    exampleValues: ["Tola", "1064", "Ikeja Storefront"],
    strictBodyText:
      "Order pickup update for {{1}}: Your order #{{2}} is ready for collection at {{3}}. Please present your order number when picking up.",
    strictExampleValues: ["Tola", "1064", "Ikeja Storefront"],
    footerText: "Order pickup notification",
  },
  {
    key: "payment_reminder",
    label: "Pending order payment reminder",
    description: "Neutral reminder for an open order awaiting payment outside 24 hours.",
    name: "selliboo_payment_reminder_v1",
    category: "UTILITY",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp", "messenger"],
    bodyText:
      "Hello {{1}}, order #{{2}} for {{3}} is still awaiting confirmation of payment. Let us know if you need the payment link again.",
    exampleValues: ["Emeka", "1071", "₦19,500"],
    strictBodyText:
      "Order payment update for {{1}}: Order #{{2}} for {{3}} is awaiting payment confirmation.",
    strictExampleValues: ["Emeka", "1071", "₦19,500"],
    footerText: "Payment status notification",
  },
  {
    key: "customer_checkin",
    label: "Greeting & customer check-in",
    description:
      "Warm conversation starter to greet customers or check back in outside 24 hours. Uses WhatsApp Marketing category (requires opt-in).",
    name: "selliboo_customer_checkin_v1",
    category: "MARKETING",
    whatsappLanguage: "en",
    messengerLanguage: "en_US",
    channels: ["whatsapp"],
    bodyText:
      "Hello {{1}}, thank you for connecting with {{2}}. We are checking in to see if you have any questions or need help with a product or order today.",
    exampleValues: ["Adaeze", "Selliboo Store"],
    strictBodyText:
      "Hello {{1}}, this is a friendly check-in from {{2}}. Reply anytime if you need help with an inquiry or past order.",
    strictExampleValues: ["Adaeze", "Selliboo Store"],
    footerText: "Reply STOP to opt out",
  },
] as const;

export function findStarterTemplateByName(name: string): MetaStarterTemplateDefinition | null {
  const lower = (name || "").trim().toLowerCase();
  if (!lower) return null;
  for (const def of META_STARTER_TEMPLATE_PACK) {
    const basePrefix = def.name.replace(/_v\d+$/, "").toLowerCase();
    if (lower === def.name.toLowerCase() || lower.startsWith(`${basePrefix}_v`)) {
      return def;
    }
  }
  return null;
}

export type TemplateLintSeverity = "error" | "warning";

export interface TemplateLintIssue {
  code:
    | "empty_name"
    | "invalid_name"
    | "empty_body"
    | "body_too_short"
    | "non_sequential_vars"
    | "out_of_order_vars"
    | "leading_variable"
    | "trailing_variable"
    | "adjacent_variables"
    | "missing_example"
    | "generic_example"
    | "promotional_in_utility"
    | "harsh_tone"
    | "url_shortener"
    | "invalid_button_url"
    | "footer_has_variable"
    | "header_var_limit";
  severity: TemplateLintSeverity;
  message: string;
  suggestion: string;
}

export interface TemplateLintResult {
  canSubmit: boolean;
  issues: TemplateLintIssue[];
  errorCount: number;
  warningCount: number;
}

const URL_SHORTENER_RE =
  /\b(?:bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|shorturl\.at|rebrand\.ly|rb\.gy)\b/i;

const HARSH_TONE_RE =
  /\b(?:final\s+notice|last\s+warning|legal\s+action|defaulted|debt\s+collector|blacklisted|pay\s+immediately\s+or|overdue\s+penalty|account\s+terminated|publicly)\b/i;

const GENERIC_EXAMPLE_RE = /^(?:test|sample|example|abc|xyz|123|placeholder|foo|bar|n\/a|na|-+)$/i;

/**
 * Checks WhatsApp & Messenger Utility templates against Meta's real formatting,
 * category, sample-value, URL-shortener, and tone rules before calling Meta's API.
 */
export function lintMetaTemplateDraft(input: {
  platform: "whatsapp" | "messenger";
  name: string;
  category: WhatsAppTemplateCategory;
  bodyText: string;
  exampleValues: readonly string[];
  headerText?: string | undefined;
  footerText?: string | undefined;
  buttons?:
    | ReadonlyArray<{
        type?: string | undefined;
        text?: string | undefined;
        url?: string | undefined;
        exampleUrl?: string | undefined;
      }>
    | undefined;
}): TemplateLintResult {
  const issues: TemplateLintIssue[] = [];
  const cleanName = (input.name || "").trim();
  const cleanBody = (input.bodyText || "").trim();

  if (!cleanName) {
    issues.push({
      code: "empty_name",
      severity: "error",
      message: "Template name is required.",
      suggestion: "Use lowercase words separated by underscores, e.g. order_update_v1.",
    });
  } else if (!/^[a-z0-9_]+$/.test(cleanName)) {
    issues.push({
      code: "invalid_name",
      severity: "error",
      message: "Meta only allows lowercase letters, numbers, and underscores in template names.",
      suggestion: "Replace spaces, dashes, or capital letters with underscores.",
    });
  }

  if (!cleanBody) {
    issues.push({
      code: "empty_body",
      severity: "error",
      message: "Message body cannot be empty.",
      suggestion: "Write a clear transactional message describing the order or account update.",
    });
  } else {
    if (cleanBody.length < 15) {
      issues.push({
        code: "body_too_short",
        severity: "warning",
        message: "Very short messages are often rejected by Meta as vague.",
        suggestion: "Add brief order or update context so reviewers understand the purpose.",
      });
    }

    const indices = extractPlaceholderIndices(cleanBody);
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== i + 1) {
        issues.push({
          code: "non_sequential_vars",
          severity: "error",
          message: `Variables must run sequentially from {{1}} (missing {{${i + 1}}}).`,
          suggestion: `Renumber your placeholders so they go {{1}}, {{2}}, {{3}} without gaps.`,
        });
        break;
      }
    }

    const firstAppearances: number[] = [];
    for (const m of cleanBody.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
      const idx = Number.parseInt(m[1] || "", 10);
      if (Number.isFinite(idx) && !firstAppearances.includes(idx)) {
        firstAppearances.push(idx);
      }
    }
    for (let i = 0; i < firstAppearances.length; i++) {
      if (firstAppearances[i] !== i + 1) {
        issues.push({
          code: "out_of_order_vars",
          severity: "error",
          message: `Variables must appear in order ({{1}}, then {{2}}, then {{3}}).`,
          suggestion: `Reorder the placeholder numbers in reading order from left to right.`,
        });
        break;
      }
    }

    if (/^\s*\{\{\s*\d+\s*\}\}/.test(cleanBody)) {
      issues.push({
        code: "leading_variable",
        severity: "error",
        message: "Meta rejects templates that start directly with a variable.",
        suggestion: 'Add a short word before the variable, such as "Hello {{1}},".',
      });
    }

    if (/\{\{\s*\d+\s*\}\}\s*[.!?]?\s*$/.test(cleanBody)) {
      issues.push({
        code: "trailing_variable",
        severity: "error",
        message: "Meta frequently rejects templates that end with a variable.",
        suggestion: 'Add a short closing phrase after the last variable, such as "Thank you.".',
      });
    }

    if (/\{\{\s*\d+\s*\}\}\s*\{\{\s*\d+\s*\}\}/.test(cleanBody)) {
      issues.push({
        code: "adjacent_variables",
        severity: "error",
        message: "Two variables cannot sit right next to each other.",
        suggestion: "Put plain words or punctuation between them (e.g. \"order #{{1}} for {{2}}\").",
      });
    }

    for (let i = 0; i < indices.length; i++) {
      const ex = (input.exampleValues[i] ?? "").trim();
      if (!ex) {
        issues.push({
          code: "missing_example",
          severity: "error",
          message: `Add a realistic sample value for {{${i + 1}}}.`,
          suggestion: "Meta reviewers reject templates with blank sample values.",
        });
      } else if (GENERIC_EXAMPLE_RE.test(ex)) {
        issues.push({
          code: "generic_example",
          severity: "warning",
          message: `Sample "${ex}" for {{${i + 1}}} looks like placeholder text.`,
          suggestion: 'Use realistic examples like "Adaeze", "1048", or "₦28,500".',
        });
      }
    }

    if (input.category === "UTILITY") {
      const promoCheck = isStrictNonPromotionalUtilityContent(cleanBody);
      if (!promoCheck.valid) {
        issues.push({
          code: "promotional_in_utility",
          severity: input.platform === "messenger" ? "error" : "warning",
          message:
            promoCheck.reason ||
            "Promotional wording detected inside a Utility template.",
          suggestion:
            input.platform === "messenger"
              ? "Remove discounts, sales, or promo words — Messenger Utility forbids marketing."
              : "Remove promo words or switch category to Marketing so Meta does not reject or reclassify it.",
        });
      }
    }

    if (HARSH_TONE_RE.test(cleanBody)) {
      issues.push({
        code: "harsh_tone",
        severity: "warning",
        message: "Overly aggressive payment wording can trigger Meta's abusive-content rejection.",
        suggestion: "Use calm, neutral language like \"still awaiting confirmation of payment\".",
      });
    }

    if (URL_SHORTENER_RE.test(cleanBody)) {
      issues.push({
        code: "url_shortener",
        severity: "error",
        message: "URL shorteners like bit.ly or tinyurl are blocked by Meta.",
        suggestion: "Use your full storefront or payment link domain instead.",
      });
    }
  }

  if (input.headerText?.trim()) {
    const hIndices = extractPlaceholderIndices(input.headerText);
    if (hIndices.length > 1 || (hIndices.length === 1 && hIndices[0] !== 1)) {
      issues.push({
        code: "header_var_limit",
        severity: "error",
        message: "Template headers allow at most one variable ({{1}}).",
        suggestion: "Remove extra header variables or move them into the message body.",
      });
    }
  }

  if (input.footerText?.trim() && extractPlaceholderIndices(input.footerText).length > 0) {
    issues.push({
      code: "footer_has_variable",
      severity: "error",
      message: "Template footers cannot contain {{variables}}.",
      suggestion: "Use plain static text in the footer (e.g. \"Reply STOP to opt out\").",
    });
  }

  for (const btn of input.buttons ?? []) {
    if (btn.type === "URL" && btn.url?.trim()) {
      if (URL_SHORTENER_RE.test(btn.url)) {
        issues.push({
          code: "url_shortener",
          severity: "error",
          message: `Button "${btn.text || "Link"}" uses a shortened URL.`,
          suggestion: "Replace it with your full verified https:// link.",
        });
      } else if (!/^https?:\/\//i.test(btn.url.trim())) {
        issues.push({
          code: "invalid_button_url",
          severity: "error",
          message: `Button "${btn.text || "Link"}" URL must start with https://.`,
          suggestion: "Add https:// to the start of the button URL.",
        });
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    canSubmit: errorCount === 0,
    issues,
    errorCount,
    warningCount,
  };
}

/**
 * Automatically applies safe mechanical fixes for common Meta formatting errors.
 */
export function autoFixTemplateBody(rawBody: string): string {
  let text = (rawBody || "").trim();
  if (!text) return text;
  // Separate adjacent variables like {{1}}{{2}} or {{1}} {{2}}
  text = text.replace(/(\{\{\s*\d+\s*\}\})\s*(\{\{\s*\d+\s*\}\})/g, "$1 — $2");
  // Buffer leading variable
  if (/^\s*\{\{\s*\d+\s*\}\}/.test(text)) {
    text = `Hello ${text}`;
  }
  // Buffer trailing variable
  if (/\{\{\s*\d+\s*\}\}\s*[.!?]?\s*$/.test(text)) {
    text = `${text.replace(/[.!?]?\s*$/, "")}. Thank you.`;
  }
  return text;
}

/**
 * Bumps template version suffix (e.g. order_update_v1 -> order_update_v2)
 * so resubmitting a fixed template does not collide with Meta's rejected name lock.
 */
export function bumpTemplateVersionName(name: string): string {
  const clean = (name || "template")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  const match = /^(.*)_v(\d+)$/.exec(clean);
  if (match && match[1] && match[2]) {
    const nextVersion = Number.parseInt(match[2], 10) + 1;
    return `${match[1]}_v${nextVersion}`.slice(0, 512);
  }
  return `${clean || "template"}_v2`.slice(0, 512);
}

/**
 * Returns just the next version suffix label for buttons (e.g. "_v3").
 */
export function formatVersionSuffixLabel(currentName: string): string {
  const bumped = bumpTemplateVersionName(currentName);
  const match = /(_v\d+)$/.exec(bumped);
  return match?.[1] ?? "_v2";
}

export interface MetaRejectionGuidance {
  code: string;
  headline: string;
  explanation: string;
  fixes: string[];
  requiresReconnect: boolean;
  suggestVersionBump: boolean;
}

export function explainMetaTemplateRejection(rawReason?: string | null): MetaRejectionGuidance {
  const raw = (rawReason || "").trim();
  const upper = raw.toUpperCase();

  if (
    upper.includes("WHATSAPP_BUSINESS_MANAGEMENT") ||
    upper.includes("PAGE_UTILITY_MESSAGING") ||
    upper.includes("PERMISSION") ||
    upper.includes("OAUTH") ||
    upper.includes("(#10)") ||
    upper.includes("(#200)") ||
    upper.includes("(#190)")
  ) {
    return {
      code: "PERMISSION_REQUIRED",
      headline: "Meta permission needs to be reconnected",
      explanation:
        "Your connected Meta account has not granted permission to create or manage message templates right now.",
      fixes: [
        "Open Settings → Channels and click Reconnect for WhatsApp or Facebook Page.",
        "Approve all template management checkboxes in the Meta popup (do not untick any).",
        "Return here and tap Submit missing templates.",
      ],
      requiresReconnect: true,
      suggestVersionBump: false,
    };
  }

  if (upper.includes("INCORRECT_CATEGORY") || upper.includes("TAG_CONTENT_MISMATCH")) {
    return {
      code: upper.includes("INCORRECT_CATEGORY") ? "INCORRECT_CATEGORY" : "TAG_CONTENT_MISMATCH",
      headline: "Wrong category for this message wording",
      explanation:
        "Meta decided this copy does not qualify as a strictly transactional Utility update (usually because of promotional or vague phrasing).",
      fixes: [
        "Remove any discount, sale, promo, or upsell wording.",
        "Mention the specific order number, receipt, or delivery update clearly.",
        "Or resubmit under Marketing if the message is meant to promote an offer.",
      ],
      requiresReconnect: false,
      suggestVersionBump: true,
    };
  }

  if (upper.includes("PROMOTIONAL") || upper.includes("SCAM")) {
    return {
      code: upper.includes("SCAM") ? "SCAM" : "PROMOTIONAL",
      headline: "Flagged as promotional or too vague",
      explanation:
        "Meta's automated reviewer flagged sales language, urgency hooks, or untrusted links.",
      fixes: [
        "Keep the message factual and calm (no \"limited offer\", \"hurry\", or \"% off\").",
        "Replace any shortened link (like bit.ly) with your full store domain.",
        "Add realistic sample values before resubmitting.",
      ],
      requiresReconnect: false,
      suggestVersionBump: true,
    };
  }

  if (upper.includes("INVALID_FORMAT") || upper.includes("VARIABLE") || upper.includes("PARAMETER")) {
    return {
      code: "INVALID_FORMAT",
      headline: "Formatting issue with variables or samples",
      explanation:
        "Meta rejected the template structure because of placeholder placement, skipped numbers, or missing sample values.",
      fixes: [
        "Do not start or end the message directly with {{1}}.",
        "Separate consecutive variables with plain words (never {{1}}{{2}}).",
        "Use sequential numbers ({{1}}, {{2}}, {{3}}) with realistic sample text.",
      ],
      requiresReconnect: false,
      suggestVersionBump: true,
    };
  }

  if (upper.includes("ABUSIVE_CONTENT") || upper.includes("HARASSMENT")) {
    return {
      code: "ABUSIVE_CONTENT",
      headline: "Tone sounded too harsh or threatening",
      explanation:
        "Meta blocks payment reminders or alerts that sound aggressive, threatening, or shaming.",
      fixes: [
        "Rewrite with polite, neutral language like \"still awaiting confirmation of payment\".",
        "Avoid words like \"final notice\", \"legal action\", or \"blacklisted\".",
      ],
      requiresReconnect: false,
      suggestVersionBump: true,
    };
  }

  if (upper.includes("DUPLICATE") || upper.includes("ALREADY EXISTS") || upper.includes("ALREADY_EXISTS")) {
    return {
      code: "DUPLICATE",
      headline: "A template with this name already exists in Meta",
      explanation:
        "Meta already has a template under this exact name and language on your account.",
      fixes: [
        "Tap Sync from Meta first to pull in the existing template status.",
        "If editing wording, save with a new version suffix like _v2.",
      ],
      requiresReconnect: false,
      suggestVersionBump: true,
    };
  }

  return {
    code: "META_REVIEW_FEEDBACK",
    headline: "Meta asked for changes before approving",
    explanation:
      raw ||
      "Meta did not include a reason code in its API reply (common on automated reviews). Check Meta WhatsApp Manager → Message Templates to see the exact label or tap Request Review.",
    fixes: [
      "Open Meta Business Suite → WhatsApp Manager → Message Templates to see the exact reason or request a manual review.",
      "Ensure variables appear in order ({{1}}, {{2}}, {{3}}) with realistic sample values.",
      "If Meta still flags Utility, use Edit as Marketing or adjust the wording with Edit & resubmit.",
    ],
    requiresReconnect: false,
    suggestVersionBump: true,
  };
}

export interface StarterPackRowStatus {
  definition: MetaStarterTemplateDefinition;
  state: "approved" | "pending" | "rejected" | "paused" | "missing";
  matchedName?: string | undefined;
  matchedId?: string | undefined;
  rejectionReason?: string | undefined;
}

export interface StarterPackReadiness {
  total: number;
  approvedCount: number;
  pendingCount: number;
  needsFixCount: number;
  missingCount: number;
  rows: StarterPackRowStatus[];
}

export function computeStarterPackReadiness(params: {
  channel: "whatsapp" | "messenger";
  existing: ReadonlyArray<{
    id: string;
    name: string;
    status: string;
    rejectionReason?: string | undefined;
    metaTemplateId?: string | undefined;
  }>;
}): StarterPackReadiness {
  const relevantDefs = META_STARTER_TEMPLATE_PACK.filter((d) =>
    d.channels.includes(params.channel),
  );

  let approvedCount = 0;
  let pendingCount = 0;
  let needsFixCount = 0;
  let missingCount = 0;

  const rows: StarterPackRowStatus[] = relevantDefs.map((definition) => {
    const basePrefix = definition.name.replace(/_v\d+$/, "");
    // Prefer exact match, then versioned bump match (e.g. _v2), preferring approved > pending > rejected and newest version first
    const extractVer = (name: string) => {
      const m = /_v(\d+)$/i.exec(name);
      return m?.[1] ? Number.parseInt(m[1], 10) : 1;
    };
    const candidates = params.existing
      .filter((item) => {
        const n = item.name.toLowerCase();
        return n === definition.name || n.startsWith(`${basePrefix}_v`);
      })
      .sort((a, b) => extractVer(b.name) - extractVer(a.name));

    const pick =
      candidates.find((c) => c.status.toLowerCase() === "approved") ??
      candidates.find((c) => c.status.toLowerCase() === "pending" || c.status.toLowerCase() === "in_appeal") ??
      candidates.find((c) => c.status.toLowerCase() === "rejected") ??
      candidates[0];

    if (!pick) {
      missingCount++;
      return { definition, state: "missing" };
    }

    const st = pick.status.toLowerCase();
    // For Messenger, treat locally saved unverified rows without metaTemplateId as still missing remote submission
    if (params.channel === "messenger" && !pick.metaTemplateId && st === "pending") {
      if (pick.rejectionReason) {
        needsFixCount++;
        return {
          definition,
          state: "rejected",
          matchedName: pick.name,
          matchedId: pick.id,
          rejectionReason: pick.rejectionReason,
        };
      }
      missingCount++;
      return {
        definition,
        state: "missing",
        matchedName: pick.name,
        matchedId: pick.id,
      };
    }

    if (st === "approved") {
      approvedCount++;
      return { definition, state: "approved", matchedName: pick.name, matchedId: pick.id };
    }
    if (st === "pending" || st === "in_appeal") {
      pendingCount++;
      return { definition, state: "pending", matchedName: pick.name, matchedId: pick.id };
    }
    if (st === "paused" || st === "disabled") {
      needsFixCount++;
      return {
        definition,
        state: "paused",
        matchedName: pick.name,
        matchedId: pick.id,
        rejectionReason: pick.rejectionReason,
      };
    }
    needsFixCount++;
    return {
      definition,
      state: "rejected",
      matchedName: pick.name,
      matchedId: pick.id,
      rejectionReason: pick.rejectionReason,
    };
  });

  return {
    total: relevantDefs.length,
    approvedCount,
    pendingCount,
    needsFixCount,
    missingCount,
    rows,
  };
}

/**
 * Picks the best matching approved WhatsApp template for the current Inbox / Order context.
 */
export function recommendBestWhatsAppTemplate<T extends Pick<WhatsAppTemplateLike, "id" | "name" | "category" | "status" | "body">>(params: {
  templates: readonly T[];
  contextPurpose:
    | "general"
    | "order_update"
    | "payment_nudge"
    | "payment_receipt"
    | "follow_up";
  initialTemplateId?: string | undefined;
}): T | null {
  const approved = params.templates.filter((t) => t.status === "approved");
  if (approved.length === 0) return params.templates[0] ?? null;

  if (params.initialTemplateId) {
    const exact = approved.find((t) => t.id === params.initialTemplateId);
    if (exact) return exact;
  }

  const intentHints: Record<typeof params.contextPurpose, string[]> = {
    payment_nudge: ["payment_reminder", "reminder", "awaiting", "pay"],
    payment_receipt: ["payment_verified", "receipt", "verified", "paid"],
    order_update: ["dispatch", "order_confirmed", "pickup", "delivery", "order"],
    follow_up: ["customer_checkin", "check", "follow", "order", "update"],
    general: ["customer_checkin", "order_confirmed", "update", "hello"],
  };

  const isTransactional =
    params.contextPurpose === "order_update" ||
    params.contextPurpose === "payment_nudge" ||
    params.contextPurpose === "payment_receipt";

  const pool = isTransactional
    ? approved.filter((t) => t.category === "UTILITY").length > 0
      ? approved.filter((t) => t.category === "UTILITY")
      : approved
    : approved;

  const hints = intentHints[params.contextPurpose] ?? [];
  for (const hint of hints) {
    const hit = pool.find(
      (t) => t.name.toLowerCase().includes(hint) || t.body.toLowerCase().includes(hint),
    );
    if (hit) return hit;
  }

  return pool[0] ?? approved[0] ?? null;
}
