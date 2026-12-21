import {
  classifyMetaGraphError,
  EXCLUDED_META_SCOPES,
  evaluateMetaChannelCapabilitySnapshot,
  META_GRAPH_API_VERSION,
  MetaEnvScopeConfigSchema,
  parseValidatedMetaScopes,
  resolveScopesForCapabilities,
  type MetaAuthProvider,
  type MetaCapabilityId,
  type MetaChannelCapabilitySnapshot,
  type MetaChannelKey,
  type MetaLoginConfigKey,
  type MetaTokenValidityStatus,
} from "../lib/meta-permissions";
import { getTenantChannels, upsertTenantChannels } from "./storefront-store.server";

function normalizeConfigKey(channel: string): MetaLoginConfigKey {
  if (channel === "facebook") return "facebook";
  if (channel === "instagram") return "instagram";
  if (channel === "whatsapp") return "whatsapp";
  if (channel === "instagram_login") return "instagram_login";
  return "all";
}

export function resolveValidatedMetaEnvScopes(
  channel: string = "all",
  requestedCapabilities?: readonly string[],
): string[] {
  const envParsed = MetaEnvScopeConfigSchema.parse({
    META_SCOPES: process.env["META_SCOPES"],
    META_ALL_SCOPES: process.env["META_ALL_SCOPES"],
    META_FACEBOOK_SCOPES: process.env["META_FACEBOOK_SCOPES"],
    META_PAGE_SCOPES: process.env["META_PAGE_SCOPES"],
    META_INSTAGRAM_SCOPES: process.env["META_INSTAGRAM_SCOPES"],
    META_WHATSAPP_SCOPES: process.env["META_WHATSAPP_SCOPES"],
    INSTAGRAM_SCOPES: process.env["INSTAGRAM_SCOPES"],
  });

  const configKey = normalizeConfigKey(channel);
  if (configKey === "instagram_login") {
    return resolveValidatedInstagramEnvScopes(requestedCapabilities);
  }

  let envOverride: string | undefined;
  if (configKey === "facebook") {
    envOverride = envParsed.META_FACEBOOK_SCOPES?.trim() || envParsed.META_PAGE_SCOPES?.trim();
  } else if (configKey === "instagram") {
    envOverride = envParsed.META_INSTAGRAM_SCOPES?.trim();
  } else if (configKey === "whatsapp") {
    envOverride = envParsed.META_WHATSAPP_SCOPES?.trim();
  } else {
    envOverride = envParsed.META_ALL_SCOPES?.trim() || envParsed.META_SCOPES?.trim();
  }

  if (envOverride) {
    let normalizedOverride = envOverride;
    if (configKey === "facebook" || configKey === "instagram" || configKey === "whatsapp") {
      // Ads scopes are requested incrementally inside Ads Manager (channel=ads),
      // and excluded legacy scopes (e.g. facebook_branded_content_ads_brand) are never
      // sent in OAuth dialogs. Strip them cleanly if left over from an older bundled env var
      // while still rejecting unknown, feature-name, or cross-provider scope tokens.
      const legacyIgnoredScopes = new Set<string>([
        "ads_read",
        "ads_management",
        ...EXCLUDED_META_SCOPES,
      ]);
      const strippedExcluded: string[] = [];
      const kept = envOverride
        .split(",")
        .map((s) => s.trim())
        .filter((s) => {
          if (!s) return false;
          const lower = s.toLowerCase();
          if (legacyIgnoredScopes.has(lower)) {
            if (lower !== "ads_read" && lower !== "ads_management") {
              strippedExcluded.push(lower);
            }
            return false;
          }
          return true;
        });
      if (strippedExcluded.length > 0) {
        console.warn(
          `[meta-oauth] Stripped excluded scope(s) from ${configKey} env override: ${strippedExcluded.join(", ")}`,
        );
      }
      if (kept.length === 0) {
        return resolveScopesForCapabilities(configKey, requestedCapabilities);
      }
      normalizedOverride = kept.join(",");
    }
    const validatedEnvScopes = parseValidatedMetaScopes({
      configKey,
      rawValue: normalizedOverride,
    });
    if (requestedCapabilities && requestedCapabilities.length > 0) {
      const capScopes = new Set(resolveScopesForCapabilities(configKey, requestedCapabilities));
      const narrowed = validatedEnvScopes.filter((s) => capScopes.has(s));
      return narrowed.length > 0 ? narrowed : validatedEnvScopes;
    }
    return validatedEnvScopes;
  }

  return resolveScopesForCapabilities(configKey, requestedCapabilities);
}

export function resolveValidatedInstagramEnvScopes(
  requestedCapabilities?: readonly string[],
): string[] {
  const configured = process.env["INSTAGRAM_SCOPES"]?.trim() || "";
  if (configured) {
    const validatedEnvScopes = parseValidatedMetaScopes({
      configKey: "instagram_login",
      rawValue: configured,
    });
    if (requestedCapabilities && requestedCapabilities.length > 0) {
      const capScopes = new Set(
        resolveScopesForCapabilities("instagram_login", requestedCapabilities),
      );
      const narrowed = validatedEnvScopes.filter((s) => capScopes.has(s));
      return narrowed.length > 0 ? narrowed : validatedEnvScopes;
    }
    return validatedEnvScopes;
  }
  return resolveScopesForCapabilities("instagram_login", requestedCapabilities);
}

export interface IntrospectedMetaTokenInfo {
  tokenStatus: MetaTokenValidityStatus;
  grantedScopes: string[];
  declinedScopes: string[];
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  granularScopes?: Array<{ scope: string; targetIds?: string[] | undefined }> | undefined;
  lastErrorCode?: number | undefined;
  lastErrorMessage?: string | undefined;
  introspectionSucceeded: boolean;
  debugTokenAppMismatch?: boolean | undefined;
}

export async function introspectMetaAccessToken(params: {
  accessToken: string;
  provider?: MetaAuthProvider | undefined;
  fallbackGrantedScopes?: readonly string[] | undefined;
}): Promise<IntrospectedMetaTokenInfo> {
  const token = params.accessToken.trim();
  if (!token) {
    return {
      tokenStatus: "missing",
      grantedScopes: [],
      declinedScopes: [],
      introspectionSucceeded: false,
    };
  }

  const provider = params.provider ?? "meta";
  const granted = new Set<string>(
    (params.fallbackGrantedScopes ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
  const declined = new Set<string>();
  let tokenStatus: MetaTokenValidityStatus = granted.size > 0 ? "valid" : "unverified";
  let tokenExpiresAt: string | undefined;
  let dataAccessExpiresAt: string | undefined;
  let granularScopes: Array<{ scope: string; targetIds?: string[] | undefined }> | undefined;
  let lastErrorCode: number | undefined;
  let lastErrorMessage: string | undefined;
  let introspectionSucceeded = false;
  let debugTokenAppMismatch = false;

  if (provider === "instagram_login") {
    try {
      const meRes = await fetch(
        `https://graph.instagram.com/${META_GRAPH_API_VERSION}/me?fields=user_id,username`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (meRes.ok) {
        introspectionSucceeded = true;
        tokenStatus = "valid";
      } else {
        const errJson = (await meRes.json().catch(() => ({}))) as {
          error?: { code?: number; error_subcode?: number; message?: string };
        };
        if (errJson.error) {
          introspectionSucceeded = true;
          lastErrorCode = errJson.error.code;
          lastErrorMessage = errJson.error.message;
          const classified = classifyMetaGraphError(errJson.error);
          if (classified.tokenStatus) {
            tokenStatus = classified.tokenStatus;
          } else {
            tokenStatus = "invalid";
          }
        }
      }
    } catch {
      // Network or mocked environment: preserve fallback state without inventing failure
    }

    return {
      tokenStatus,
      grantedScopes: Array.from(granted),
      declinedScopes: Array.from(declined),
      ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
      ...(dataAccessExpiresAt ? { dataAccessExpiresAt } : {}),
      ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
      ...(lastErrorMessage ? { lastErrorMessage } : {}),
      introspectionSucceeded,
    };
  }

  // 1. Inspect granted vs declined user permissions via /me/permissions
  try {
    const permRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/permissions`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const permJson = (await permRes.json().catch(() => ({}))) as {
      data?: Array<{ permission?: string; status?: string }>;
      error?: { code?: number; error_subcode?: number; message?: string };
    };
    if (permRes.ok && Array.isArray(permJson.data)) {
      introspectionSucceeded = true;
      tokenStatus = "valid";
      for (const row of permJson.data) {
        const perm = row.permission?.trim().toLowerCase();
        const st = row.status?.trim().toLowerCase();
        if (!perm) continue;
        if (st === "granted") {
          granted.add(perm);
          declined.delete(perm);
        } else if (st === "declined" || st === "expired") {
          declined.add(perm);
          granted.delete(perm);
        }
      }
    } else if (permJson.error) {
      const classified = classifyMetaGraphError(permJson.error);
      // Page access tokens routinely return non-190 errors (e.g. #100 nonexisting field)
      // on /me/permissions; only treat genuine OAuth token errors (190) as token invalidation.
      if (classified.tokenStatus) {
        lastErrorCode = permJson.error.code;
        lastErrorMessage = permJson.error.message;
        introspectionSucceeded = true;
        tokenStatus = classified.tokenStatus;
      }
    }
  } catch {
    // Page access tokens or restricted mocks may not expose /me/permissions directly; check debug_token next
  }

  // 2. Inspect token validity, expiry, scopes & granular_scopes via /debug_token using App Access Token header
  const appId = process.env["META_APP_ID"]?.trim() || "";
  const appSecret = process.env["META_APP_SECRET"]?.trim() || "";
  if (appId && appSecret) {
    try {
      const dbgUrl = new URL(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/debug_token`);
      dbgUrl.searchParams.set("input_token", token);
      const dbgRes = await fetch(dbgUrl.toString(), {
        headers: {
          Authorization: `Bearer ${appId}|${appSecret}`,
        },
      });
      const dbgJson = (await dbgRes.json().catch(() => ({}))) as {
        data?: {
          is_valid?: boolean;
          expires_at?: number;
          data_access_expires_at?: number;
          scopes?: string[];
          granular_scopes?: Array<{ scope?: string; target_ids?: string[] }>;
          error?: { code?: number; subcode?: number; message?: string };
        };
      };
      if (dbgRes.ok && dbgJson.data) {
        introspectionSucceeded = true;
        const d = dbgJson.data;
        if (typeof d.expires_at === "number" && d.expires_at > 0) {
          tokenExpiresAt = new Date(d.expires_at * 1000).toISOString();
        }
        if (typeof d.data_access_expires_at === "number" && d.data_access_expires_at > 0) {
          dataAccessExpiresAt = new Date(d.data_access_expires_at * 1000).toISOString();
        }
        if (Array.isArray(d.scopes)) {
          for (const s of d.scopes) {
            const clean = s.trim().toLowerCase();
            if (clean && !declined.has(clean)) granted.add(clean);
          }
        }
        if (Array.isArray(d.granular_scopes)) {
          granularScopes = d.granular_scopes
            .filter((g): g is { scope: string; target_ids?: string[] } => Boolean(g.scope))
            .map((g) => ({
              scope: g.scope.trim().toLowerCase(),
              ...(Array.isArray(g.target_ids) ? { targetIds: g.target_ids } : {}),
            }));
          for (const gs of granularScopes) {
            if (!declined.has(gs.scope)) granted.add(gs.scope);
          }
        }

        if (d.is_valid === false) {
          const dbgMsg = d.error?.message || "Meta debug_token reported invalid token.";
          const dbgLower = dbgMsg.toLowerCase();
          if (
            dbgLower.includes("different app") ||
            dbgLower.includes("app id") ||
            dbgLower.includes("does not match")
          ) {
            debugTokenAppMismatch = true;
          }
          lastErrorCode = d.error?.code;
          lastErrorMessage = dbgMsg;
          const classified = classifyMetaGraphError({
            code: d.error?.code ?? 190,
            error_subcode: d.error?.subcode,
            message: d.error?.message,
          });
          tokenStatus = classified.tokenStatus ?? "expired";
        } else if (d.is_valid === true && tokenStatus !== "revoked") {
          tokenStatus = "valid";
        }
      }
    } catch {
      // Non-fatal if debug_token is unreachable or unmocked
    }
  }

  return {
    tokenStatus,
    grantedScopes: Array.from(granted),
    declinedScopes: Array.from(declined),
    ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
    ...(dataAccessExpiresAt ? { dataAccessExpiresAt } : {}),
    ...(granularScopes ? { granularScopes } : {}),
    ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
    ...(lastErrorMessage ? { lastErrorMessage } : {}),
    introspectionSucceeded,
    ...(debugTokenAppMismatch ? { debugTokenAppMismatch } : {}),
  };
}

export async function inspectMetaPageTasks(pageId: string, accessToken: string): Promise<string[]> {
  if (!pageId.trim() || !accessToken.trim()) return [];
  try {
    const url = `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId.trim())}?fields=id,tasks`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken.trim()}` },
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as { tasks?: unknown };
    if (!Array.isArray(json.tasks)) return [];
    return json.tasks
      .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
      .map((t) => t.trim().toUpperCase());
  } catch {
    return [];
  }
}

export async function recordMetaGraphErrorIntoSnapshot(params: {
  userId: string;
  channel: MetaChannelKey;
  error: {
    code?: number | undefined;
    error_subcode?: number | undefined;
    message?: string | undefined;
  };
}): Promise<MetaChannelCapabilitySnapshot | undefined> {
  const classified = classifyMetaGraphError(params.error);
  if (classified.isDeliveryConstraint) {
    return undefined;
  }
  if (!classified.tokenStatus && (!classified.isPermissionError || classified.missingPermissions.length === 0)) {
    return undefined;
  }

  const cur = await getTenantChannels(params.userId);
  if (!cur) return undefined;

  const existingCh = cur[params.channel];
  if (!existingCh?.connected) return undefined;

  const prevSnap = existingCh.capabilitiesSnapshot;
  const provider: MetaAuthProvider =
    params.channel === "instagram" && cur.instagram?.authProvider === "instagram_login"
      ? "instagram_login"
      : "meta";

  const missingSet = new Set<string>(classified.missingPermissions.map((s) => s.toLowerCase()));
  const baseGranted = prevSnap
    ? prevSnap.grantedScopes.filter((s) => !missingSet.has(s.toLowerCase()))
    : [];
  const nextDeclined = Array.from(
    new Set([...(prevSnap?.declinedScopes ?? []), ...classified.missingPermissions]),
  );

  const nextTokenStatus: MetaTokenValidityStatus =
    classified.tokenStatus ?? prevSnap?.tokenStatus ?? "valid";

  const assetId =
    params.channel === "facebook"
      ? cur.facebook?.pageId
      : params.channel === "instagram"
        ? cur.instagram?.accountId
        : cur.whatsapp?.phoneNumberId;
  const assetName =
    params.channel === "facebook"
      ? cur.facebook?.pageName
      : params.channel === "instagram"
        ? cur.instagram?.handle
        : cur.whatsapp?.displayPhone;

  const nextSnapshot = evaluateMetaChannelCapabilitySnapshot({
    channel: params.channel,
    provider,
    assetId,
    assetName,
    tokenStatus: nextTokenStatus,
    tokenExpiresAt: prevSnap?.tokenExpiresAt,
    dataAccessExpiresAt: prevSnap?.dataAccessExpiresAt,
    grantedScopes: baseGranted,
    declinedScopes: nextDeclined,
    assetTasks: prevSnap?.assetTasks,
    optedInCapabilities: prevSnap?.optedInCapabilities as MetaCapabilityId[] | undefined,
    lastErrorCode: params.error.code,
    lastErrorMessage: params.error.message,
  });

  const nowIso = new Date().toISOString();
  const nextHealthStatus =
    nextTokenStatus === "expired" || nextTokenStatus === "revoked" ? "error" : "warning";
  const nextHealthDetail =
    params.error.message ||
    (classified.missingPermissions.length > 0
      ? `Missing Meta permission(s): ${classified.missingPermissions.join(", ")}`
      : "Meta authorization needs reconnection");

  await upsertTenantChannels(params.userId, (prev) => {
    const channelObj = prev[params.channel];
    if (!channelObj) return prev;
    return {
      ...prev,
      [params.channel]: {
        ...channelObj,
        capabilitiesSnapshot: nextSnapshot,
        lastHealthCheck: {
          status: nextHealthStatus,
          detail: nextHealthDetail,
          checkedAt: nowIso,
        },
        updatedAt: nowIso,
      },
    };
  });

  return nextSnapshot;
}
