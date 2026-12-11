/**
 * Pure Messenger Utility Messaging Compliance, Template Verification, Payload Builder,
 * Promotional Content Filter, Parameter Validator & Delivery State Machine.
 *
 * Shared across server Graph API handlers, webhook reconciliation workers, and React UI.
 * Zero Node.js or secret dependencies.
 */

export type MessengerUtilityTemplateStatus =
  | "APPROVED"
  | "PENDING"
  | "IN_APPEAL"
  | "REJECTED"
  | "PAUSED"
  | "DISABLED"
  | "LIMIT_EXCEEDED"
  | "UNKNOWN";

export type MessengerUtilityDeliveryStatus =
  "blocked" | "accepted" | "delivered" | "read" | "failed";

export type MessengerUtilityPolicyDecisionOutcome =
  | "allowed_provider_accepted"
  | "blocked_unapproved_template"
  | "blocked_unverified_template"
  | "blocked_promotional_content"
  | "blocked_missing_permission"
  | "blocked_page_mismatch"
  | "blocked_invalid_language"
  | "blocked_invalid_parameters"
  | "blocked_ambiguous_recipient"
  | "blocked_missing_recipient"
  | "blocked_opted_out"
  | "blocked_missing_consent"
  | "blocked_rule_violation"
  | "provider_rejected";

export interface MessengerUtilityTemplateLike {
  id: string;
  userId: string;
  pageId: string;
  name: string;
  language: string;
  category: string;
  status: MessengerUtilityTemplateStatus;
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string | undefined;
  buttonUrlPattern?: string | undefined;
  metaTemplateId?: string | undefined;
  rejectionReason?: string | undefined;
  source: "library" | "custom" | "synced";
  qualityScore?: string | undefined;
  lastSyncedAt?: string | undefined;
}

export interface MessengerUtilityDispatchRecord {
  id: string;
  userId: string;
  pageId: string;
  templateId: string;
  templateName: string;
  metaTemplateId?: string | undefined;
  language: string;
  customerName: string;
  customerIdentityId?: string | undefined;
  recipientIdMasked: string;
  recipientIdHash?: string | undefined;
  orderNumber?: number | undefined;
  variablesCount: number;
  providerMessageId?: string | undefined;
  providerRecipientId?: string | undefined;
  deliveryStatus: MessengerUtilityDeliveryStatus;
  /** True only when Meta Graph API accepted the outbound request (NOT confirmed delivery). */
  accepted: boolean;
  /** True ONLY once confirmed via Messenger `message_deliveries` webhook (or read receipt). */
  delivered: boolean;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  policyDecisionId?: string | undefined;
  createdAt: string;
  acceptedAt?: string | undefined;
  deliveredAt?: string | undefined;
  readAt?: string | undefined;
  failedAt?: string | undefined;
  updatedAt: string;
}

export interface MessengerUtilityPolicyDecisionRecord {
  id: string;
  userId: string;
  timestamp: string;
  action:
    "template_create" | "template_sync" | "rule_update" | "live_dispatch" | "webhook_reconcile";
  templateId?: string | undefined;
  templateName?: string | undefined;
  pageId?: string | undefined;
  recipientMasked?: string | undefined;
  outcome: MessengerUtilityPolicyDecisionOutcome;
  allowed: boolean;
  reason: string;
  structuredCode?: string | undefined;
  dispatchId?: string | undefined;
}

export interface MessengerUtilityApiPayload {
  messaging_type: "UTILITY";
  recipient: { id: string };
  message: {
    template: {
      name: string;
      language: { code: string };
      components?: Array<
        | {
            type: "body";
            parameters: Array<{ type: "text"; text: string }>;
          }
        | {
            type: "button";
            sub_type: "url";
            index: "0";
            parameters: Array<{ type: "text"; text: string }>;
          }
      >;
    };
  };
}

const PROMOTIONAL_PATTERNS: ReadonlyArray<{ pattern: RegExp; label: string }> = [
  {
    pattern:
      /\b(?:promo(?:\s*code)?|discount(?:\s*code)?|coupon(?:\s*code)?|voucher|flash\s*sale|black\s*friday|cyber\s*monday)\b/i,
    label: "promotional discount or coupon language",
  },
  {
    pattern:
      /\b(?:buy\s*one\s*get\s*one|bogo|limited[\s-]*time(?:\s*offer)?|special\s*offer|exclusive\s*(?:offer|deal)|hot\s*deal|mega\s*deal|bundle\s*deal|clearance\s*sale)\b/i,
    label: "promotional offer or sale urgency",
  },
  {
    pattern:
      /(?:\b\d{1,3}\s*%\s*off\b|\bpercent\s*off\b|\b(?:hurry|act\s*fast|don'?t\s*miss\s*out|shop\s*now|buy\s*now|order\s*now\s+to\s+save|upgrade\s+now)\b)/i,
    label: "sales call-to-action or percentage discount",
  },
  {
    pattern:
      /\b(?:free\s*gift|free\s*trial|giveaway|cashback|referral\s*bonus|upsell|subscribe\s*now|new\s*arrivals?\s+on\s+sale)\b/i,
    label: "marketing incentive or upsell copy",
  },
];

export function isStrictNonPromotionalUtilityContent(
  text: string,
  options?: { allowShortParameter?: boolean | undefined },
): {
  valid: boolean;
  reason?: string | undefined;
} {
  const clean = text.trim();
  if (!clean) {
    return {
      valid: false,
      reason: "Utility message content cannot be empty.",
    };
  }
  if (!options?.allowShortParameter && clean.length < 10) {
    return {
      valid: false,
      reason: "Utility template body must clearly describe a transactional or account update.",
    };
  }
  for (const rule of PROMOTIONAL_PATTERNS) {
    if (rule.pattern.test(clean)) {
      return {
        valid: false,
        reason: `Blocked promotional misuse (${rule.label}). Messenger Utility messages must remain strictly transactional.`,
      };
    }
  }
  return { valid: true };
}

export function normalizeMessengerTemplateStatus(
  raw?: string | null,
): MessengerUtilityTemplateStatus {
  const upper = (raw || "").trim().toUpperCase();
  if (upper === "APPROVED" || upper === "ACTIVE") return "APPROVED";
  if (upper === "PENDING" || upper === "IN_REVIEW" || upper === "PENDING_DELETION") {
    return "PENDING";
  }
  if (upper === "IN_APPEAL") return "IN_APPEAL";
  if (upper === "REJECTED") return "REJECTED";
  if (upper === "PAUSED") return "PAUSED";
  if (upper === "DISABLED") return "DISABLED";
  if (upper === "LIMIT_EXCEEDED") return "LIMIT_EXCEEDED";
  return "UNKNOWN";
}

export function isValidMetaLanguageCode(language?: string | null): boolean {
  const clean = (language || "").trim();
  return /^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(clean);
}

/**
 * Extract sorted positional placeholder indices `{{1}}, {{2}}, ...` from a template string.
 */
export function extractMessengerTemplatePlaceholders(text: string): number[] {
  const found = new Set<number>();
  const rx = /\{\{\s*(\d+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const num = Number(m[1]);
    if (Number.isInteger(num) && num >= 1 && num <= 20) {
      found.add(num);
    }
  }
  return Array.from(found).sort((a, b) => a - b);
}

export function hasContiguousPlaceholders(indices: readonly number[]): boolean {
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] !== i + 1) return false;
  }
  return true;
}

export function maskMessengerRecipientId(rawId?: string | null): string {
  const clean = (rawId || "").trim();
  if (!clean) return "unresolved";
  if (clean.length <= 6) return `psid_***${clean.slice(-2)}`;
  return `${clean.slice(0, 4)}***${clean.slice(-4)}`;
}

export function isTemplateRemotelyVerified(
  tpl: Pick<MessengerUtilityTemplateLike, "metaTemplateId">,
): boolean {
  return Boolean(tpl.metaTemplateId && tpl.metaTemplateId.trim().length >= 3);
}

export function evaluateMessengerUtilityTemplateEligibility(params: {
  template: MessengerUtilityTemplateLike;
  connectedPageId?: string | undefined;
}):
  | { eligible: true }
  | {
      eligible: false;
      outcome: MessengerUtilityPolicyDecisionOutcome;
      reason: string;
      httpStatus: 400 | 403;
    } {
  const { template, connectedPageId } = params;

  if (template.category.toUpperCase() !== "UTILITY") {
    return {
      eligible: false,
      outcome: "blocked_unapproved_template",
      reason: `Template "${template.name}" category is "${template.category}", not UTILITY.`,
      httpStatus: 400,
    };
  }

  const normalizedPage = (template.pageId || "").trim();
  if (!normalizedPage || normalizedPage === "unlinked_page") {
    return {
      eligible: false,
      outcome: "blocked_page_mismatch",
      reason: `Template "${template.name}" is not bound to a connected Facebook Page.`,
      httpStatus: 403,
    };
  }

  if (connectedPageId && connectedPageId.trim() && normalizedPage !== connectedPageId.trim()) {
    return {
      eligible: false,
      outcome: "blocked_page_mismatch",
      reason: `Template "${template.name}" belongs to Page ${normalizedPage}, not the merchant's active Facebook Page ${connectedPageId.trim()}.`,
      httpStatus: 403,
    };
  }

  if (!isValidMetaLanguageCode(template.language)) {
    return {
      eligible: false,
      outcome: "blocked_invalid_language",
      reason: `Template "${template.name}" has an invalid Meta language code ("${template.language || "empty"}").`,
      httpStatus: 400,
    };
  }

  if (!isTemplateRemotelyVerified(template)) {
    return {
      eligible: false,
      outcome: "blocked_unverified_template",
      reason: `Template "${template.name}" has not been verified from Meta Graph API yet. Synchronize templates from Meta before live dispatch.`,
      httpStatus: 403,
    };
  }

  if (template.status !== "APPROVED") {
    const statusHint =
      template.status === "REJECTED"
        ? `rejected by Meta${template.rejectionReason ? ` (${template.rejectionReason})` : ""}`
        : template.status === "PAUSED"
          ? "paused due to quality or policy limits"
          : template.status === "DISABLED"
            ? "disabled by Meta"
            : template.status === "LIMIT_EXCEEDED"
              ? "blocked by template limit"
              : template.status === "PENDING" || template.status === "IN_APPEAL"
                ? "still pending Meta approval"
                : `in status "${template.status}"`;
    return {
      eligible: false,
      outcome: "blocked_unapproved_template",
      reason: `Cannot dispatch Messenger utility template "${template.name}" because it is ${statusHint}. Only remotely verified APPROVED templates may be sent.`,
      httpStatus: 403,
    };
  }

  const bodyPolicy = isStrictNonPromotionalUtilityContent(template.bodyText);
  if (!bodyPolicy.valid) {
    return {
      eligible: false,
      outcome: "blocked_promotional_content",
      reason: bodyPolicy.reason || "Template body fails Messenger Utility non-promotional check.",
      httpStatus: 403,
    };
  }

  if (template.buttonLabel) {
    const btnPolicy = isStrictNonPromotionalUtilityContent(template.buttonLabel, {
      allowShortParameter: true,
    });
    if (!btnPolicy.valid) {
      return {
        eligible: false,
        outcome: "blocked_promotional_content",
        reason: btnPolicy.reason || "Template button label contains promotional language.",
        httpStatus: 403,
      };
    }
  }

  return { eligible: true };
}

export function validateMessengerUtilitySendParams(params: {
  template: Pick<
    MessengerUtilityTemplateLike,
    "name" | "bodyText" | "buttonUrlPattern" | "language"
  >;
  variables: readonly string[];
  buttonVariables?: readonly string[] | undefined;
}):
  | {
      valid: true;
      cleanVariables: string[];
      cleanButtonVariables: string[];
    }
  | {
      valid: false;
      outcome: MessengerUtilityPolicyDecisionOutcome;
      reason: string;
    } {
  if (!isValidMetaLanguageCode(params.template.language)) {
    return {
      valid: false,
      outcome: "blocked_invalid_language",
      reason: `Invalid template language code "${params.template.language}". Expected format like en_US or en.`,
    };
  }

  const bodyPlaceholders = extractMessengerTemplatePlaceholders(params.template.bodyText);
  if (!hasContiguousPlaceholders(bodyPlaceholders)) {
    return {
      valid: false,
      outcome: "blocked_invalid_parameters",
      reason: `Template "${params.template.name}" has non-sequential placeholders (${bodyPlaceholders.map((n) => `{{${n}}}`).join(", ")}).`,
    };
  }

  const cleanVariables = params.variables.map((v) => v.trim());
  if (cleanVariables.length !== bodyPlaceholders.length) {
    return {
      valid: false,
      outcome: "blocked_invalid_parameters",
      reason: `Template "${params.template.name}" requires exactly ${bodyPlaceholders.length} parameter(s), but received ${cleanVariables.length}.`,
    };
  }

  for (let i = 0; i < cleanVariables.length; i++) {
    const val = cleanVariables[i] ?? "";
    if (!val) {
      return {
        valid: false,
        outcome: "blocked_invalid_parameters",
        reason: `Parameter {{${i + 1}}} cannot be empty.`,
      };
    }
    if (val.length > 500) {
      return {
        valid: false,
        outcome: "blocked_invalid_parameters",
        reason: `Parameter {{${i + 1}}} exceeds the 500-character limit.`,
      };
    }
    const promoCheck = isStrictNonPromotionalUtilityContent(val, { allowShortParameter: true });
    if (!promoCheck.valid) {
      return {
        valid: false,
        outcome: "blocked_promotional_content",
        reason: `Parameter {{${i + 1}}} rejected: ${promoCheck.reason}`,
      };
    }
  }

  const urlPlaceholders = params.template.buttonUrlPattern
    ? extractMessengerTemplatePlaceholders(params.template.buttonUrlPattern)
    : [];
  const cleanButtonVariables = (params.buttonVariables ?? []).map((v) => v.trim()).filter(Boolean);
  if (urlPlaceholders.length > 0 && cleanButtonVariables.length !== urlPlaceholders.length) {
    return {
      valid: false,
      outcome: "blocked_invalid_parameters",
      reason: `Template "${params.template.name}" URL button requires ${urlPlaceholders.length} parameter(s).`,
    };
  }
  for (const bv of cleanButtonVariables) {
    const promoCheck = isStrictNonPromotionalUtilityContent(bv, { allowShortParameter: true });
    if (!promoCheck.valid) {
      return {
        valid: false,
        outcome: "blocked_promotional_content",
        reason: `URL button parameter rejected: ${promoCheck.reason}`,
      };
    }
  }

  return {
    valid: true,
    cleanVariables,
    cleanButtonVariables,
  };
}

/**
 * Build exact Meta Graph API v21.0 Messenger Utility message payload (`POST /{page-id}/messages`).
 */
export function buildMessengerUtilityApiPayload(params: {
  recipientId: string;
  templateName: string;
  language: string;
  variables: readonly string[];
  buttonVariables?: readonly string[] | undefined;
}): MessengerUtilityApiPayload {
  const components: NonNullable<MessengerUtilityApiPayload["message"]["template"]["components"]> =
    [];
  if (params.variables.length > 0) {
    components.push({
      type: "body",
      parameters: params.variables.map((v) => ({ type: "text", text: v })),
    });
  }
  if (params.buttonVariables && params.buttonVariables.length > 0) {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: params.buttonVariables.map((v) => ({ type: "text", text: v })),
    });
  }

  return {
    messaging_type: "UTILITY",
    recipient: { id: params.recipientId },
    message: {
      template: {
        name: params.templateName,
        language: { code: params.language },
        ...(components.length > 0 ? { components } : {}),
      },
    },
  };
}

const DELIVERY_RANK: Record<MessengerUtilityDeliveryStatus, number> = {
  blocked: 0,
  accepted: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

export function shouldAdvanceMessengerDeliveryStatus(
  current: MessengerUtilityDeliveryStatus,
  next: MessengerUtilityDeliveryStatus,
): boolean {
  if (current === next) return false;
  if (current === "failed") return false;
  if (next === "failed") return current === "accepted";
  return DELIVERY_RANK[next] > DELIVERY_RANK[current];
}

const INBOUND_OPT_OUT_PATTERNS: ReadonlyArray<RegExp> = [
  /^\s*(?:stop|unsubscribe|cancel|opt[\s-]*out|quit|end|stop\s+updates|no\s+more)\s*[!.]*\s*$/i,
];

export function isInboundMessengerOptOutText(text?: string | null): boolean {
  const clean = (text || "").trim();
  if (!clean) return false;
  return INBOUND_OPT_OUT_PATTERNS.some((rx) => rx.test(clean));
}
