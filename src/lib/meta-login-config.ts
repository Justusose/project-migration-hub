import { META_GRAPH_API_VERSION } from "./meta-permissions";

export type MetaLoginUseCase =
  | "all"
  | "facebook"
  | "instagram"
  | "whatsapp"
  | "whatsapp_embedded"
  | "ads"
  | "leads"
  | "identity"
  | "full_29";

export type MetaLoginTokenType = "system_user_token" | "user_token";

export type MetaLoginAssetKind =
  | "facebook_page"
  | "instagram_account"
  | "whatsapp_waba"
  | "ad_account"
  | "lead_form"
  | "identity_profile";

export interface MetaLoginConfigSpec {
  useCase: MetaLoginUseCase;
  primaryEnvVar: string | null;
  fallbackEnvVar: string | null;
  tokenType: MetaLoginTokenType;
  flowIntent: string;
  assetKinds: readonly MetaLoginAssetKind[];
  supportsPkce: boolean;
  supportsEmbeddedSignup: boolean;
  dashboardLabel: string;
}

export interface MetaLoginConfigDescriptor {
  useCase: MetaLoginUseCase;
  appId: string;
  configId: string;
  envVarUsed: string | null;
  fallbackEnvVar: string | null;
  tokenType: MetaLoginTokenType;
  flowIntent: string;
  assetKinds: MetaLoginAssetKind[];
  supportsPkce: boolean;
  usesEmbeddedSignup: boolean;
  coexistenceEligible: boolean;
  apiVersion: string;
  configured: boolean;
  dashboardLabel: string;
}

export interface MetaLoginConfigReadinessItem {
  useCase: MetaLoginUseCase;
  label: string;
  configured: boolean;
  envVarUsed: string | null;
  maskedConfigId: string | null;
  tokenType: MetaLoginTokenType;
  usesEmbeddedSignup: boolean;
}

export class MetaConfigValidationError extends Error {
  readonly code: "invalid_config_id" | "invalid_use_case";
  readonly envVar?: string | undefined;

  constructor(code: "invalid_config_id" | "invalid_use_case", message: string, envVar?: string) {
    super(message);
    this.name = "MetaConfigValidationError";
    this.code = code;
    this.envVar = envVar;
  }
}

const VALID_CONFIG_ID_RE = /^\d{5,32}$/;

export const META_LOGIN_CONFIG_REGISTRY: Record<MetaLoginUseCase, MetaLoginConfigSpec> = {
  all: {
    useCase: "all",
    primaryEnvVar: "META_CONFIG_ID",
    fallbackEnvVar: null,
    tokenType: "system_user_token",
    flowIntent: "Unified Meta Business onboarding (Pages, Instagram, WhatsApp)",
    assetKinds: ["facebook_page", "instagram_account", "whatsapp_waba"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Unified Business Login",
  },
  facebook: {
    useCase: "facebook",
    primaryEnvVar: "META_FACEBOOK_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "system_user_token",
    flowIntent: "Facebook Page & linked Instagram onboarding",
    assetKinds: ["facebook_page", "instagram_account"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Facebook Page Business Login",
  },
  instagram: {
    useCase: "instagram",
    primaryEnvVar: "META_INSTAGRAM_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "system_user_token",
    flowIntent: "Instagram Business discovery (Page-linked & SUAT assigned accounts)",
    assetKinds: ["instagram_account", "facebook_page"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Instagram Business Login",
  },
  whatsapp: {
    useCase: "whatsapp",
    primaryEnvVar: "META_WHATSAPP_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "system_user_token",
    flowIntent: "WhatsApp Business Account (WABA) & Cloud API onboarding",
    assetKinds: ["whatsapp_waba"],
    supportsPkce: true,
    supportsEmbeddedSignup: true,
    dashboardLabel: "WhatsApp Embedded Signup",
  },
  whatsapp_embedded: {
    useCase: "whatsapp_embedded",
    primaryEnvVar: "META_WHATSAPP_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "system_user_token",
    flowIntent: "Official WhatsApp Embedded Signup & Coexistence",
    assetKinds: ["whatsapp_waba"],
    supportsPkce: true,
    supportsEmbeddedSignup: true,
    dashboardLabel: "WhatsApp Embedded Signup",
  },
  ads: {
    useCase: "ads",
    primaryEnvVar: "META_ADS_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "user_token",
    flowIntent: "Meta Ads Manager & ad account authorization",
    assetKinds: ["ad_account", "facebook_page"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Ads Manager Business Login",
  },
  leads: {
    useCase: "leads",
    primaryEnvVar: "META_LEADS_CONFIG_ID",
    fallbackEnvVar: "META_CONFIG_ID",
    tokenType: "system_user_token",
    flowIntent: "Lead Ads forms & page comments authorization",
    assetKinds: ["facebook_page", "lead_form"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Leads Retrieval Business Login",
  },
  identity: {
    useCase: "identity",
    primaryEnvVar: null,
    fallbackEnvVar: null,
    tokenType: "user_token",
    flowIntent: "Workspace Facebook account linking (public_profile, email)",
    assetKinds: ["identity_profile"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Identity Linking",
  },
  full_29: {
    useCase: "full_29",
    primaryEnvVar: "META_CONFIG_ID",
    fallbackEnvVar: null,
    tokenType: "system_user_token",
    flowIntent: "Full business suite authorization",
    assetKinds: ["facebook_page", "instagram_account", "whatsapp_waba", "ad_account"],
    supportsPkce: true,
    supportsEmbeddedSignup: false,
    dashboardLabel: "Full Business Suite Login",
  },
};

export function isValidMetaLoginConfigId(raw: string): boolean {
  return VALID_CONFIG_ID_RE.test(raw.trim());
}

export function normalizeMetaLoginUseCase(raw: string, strict = false): MetaLoginUseCase {
  const clean = (raw || "all").trim().toLowerCase();
  if (clean in META_LOGIN_CONFIG_REGISTRY) {
    return clean as MetaLoginUseCase;
  }
  if (strict) {
    throw new MetaConfigValidationError(
      "invalid_use_case",
      `Unsupported Meta Login use case "${clean}".`,
    );
  }
  return "all";
}

function getDefaultEnv(): Record<string, string | undefined> {
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
}

function maskConfigId(id: string): string | null {
  const clean = id.trim();
  if (!clean) return null;
  if (clean.length <= 4) return `••${clean}`;
  return `•••${clean.slice(-4)}`;
}

export function isWhatsAppCoexistenceEligible(
  env: Record<string, string | undefined> = getDefaultEnv(),
): boolean {
  const disabled = (env["META_WHATSAPP_COEXISTENCE_DISABLED"] || "").trim().toLowerCase();
  return disabled !== "1" && disabled !== "true";
}

/**
 * Resolves the typed Meta Facebook Login for Business configuration descriptor
 * keyed by login use case and optional Meta App ID.
 * Supports app-scoped overrides (e.g. META_INSTAGRAM_CONFIG_ID_<appId>) and validates
 * that configured dashboard config_id values are strictly numeric (5-32 digits).
 */
export function resolveMetaLoginConfig(
  useCaseInput: string = "all",
  options?: {
    appId?: string | undefined;
    env?: Record<string, string | undefined> | undefined;
    strict?: boolean | undefined;
    allowFallback?: boolean | undefined;
  },
): MetaLoginConfigDescriptor {
  const env = options?.env ?? getDefaultEnv();
  const strict = options?.strict ?? false;
  const allowFallback = options?.allowFallback ?? true;
  const useCase = normalizeMetaLoginUseCase(useCaseInput, strict);
  const spec = META_LOGIN_CONFIG_REGISTRY[useCase];
  const appId = (options?.appId ?? env["META_APP_ID"] ?? "").trim();
  const safeAppSuffix = /^\d{5,32}$/.test(appId) ? `_${appId}` : "";

  const candidateVars: string[] = [];
  if (spec.primaryEnvVar) {
    if (safeAppSuffix) candidateVars.push(`${spec.primaryEnvVar}${safeAppSuffix}`);
    candidateVars.push(spec.primaryEnvVar);
  }
  if (allowFallback && spec.fallbackEnvVar) {
    if (safeAppSuffix) candidateVars.push(`${spec.fallbackEnvVar}${safeAppSuffix}`);
    candidateVars.push(spec.fallbackEnvVar);
  }

  let resolvedConfigId = "";
  let envVarUsed: string | null = null;

  for (const varName of candidateVars) {
    const raw = (env[varName] || "").trim();
    if (!raw) continue;
    if (!isValidMetaLoginConfigId(raw)) {
      if (strict) {
        throw new MetaConfigValidationError(
          "invalid_config_id",
          `Environment variable ${varName} must be a numeric Meta Login for Business configuration ID (5–32 digits).`,
          varName,
        );
      }
      continue;
    }
    resolvedConfigId = raw;
    envVarUsed = varName;
    break;
  }

  const dedicatedWaConfig = Boolean(
    spec.supportsEmbeddedSignup && envVarUsed && envVarUsed.startsWith("META_WHATSAPP_CONFIG_ID"),
  );

  return {
    useCase,
    appId,
    configId: resolvedConfigId,
    envVarUsed,
    fallbackEnvVar: spec.fallbackEnvVar,
    tokenType: resolvedConfigId ? spec.tokenType : "user_token",
    flowIntent: spec.flowIntent,
    assetKinds: [...spec.assetKinds],
    supportsPkce: spec.supportsPkce,
    usesEmbeddedSignup:
      useCase === "whatsapp_embedded" ? Boolean(resolvedConfigId) : dedicatedWaConfig,
    coexistenceEligible: spec.supportsEmbeddedSignup ? isWhatsAppCoexistenceEligible(env) : false,
    apiVersion: META_GRAPH_API_VERSION,
    configured: Boolean(resolvedConfigId),
    dashboardLabel: spec.dashboardLabel,
  };
}

export function summarizeMetaLoginConfigs(
  env: Record<string, string | undefined> = getDefaultEnv(),
): MetaLoginConfigReadinessItem[] {
  const cases: MetaLoginUseCase[] = ["all", "facebook", "instagram", "whatsapp", "ads", "leads"];
  return cases.map((uc) => {
    const desc = resolveMetaLoginConfig(uc, { env, strict: false });
    return {
      useCase: uc,
      label: desc.dashboardLabel,
      configured: desc.configured,
      envVarUsed: desc.envVarUsed,
      maskedConfigId: maskConfigId(desc.configId),
      tokenType: desc.tokenType,
      usesEmbeddedSignup: desc.usesEmbeddedSignup,
    };
  });
}
