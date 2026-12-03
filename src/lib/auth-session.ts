import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export interface AuthErrorLike {
  message?: string | undefined;
  code?: string | undefined;
  status?: number | undefined;
  name?: string | undefined;
}

export interface SignInErrorDetails {
  message: string;
  canResendConfirmation: boolean;
}

export interface ResolvedAuthState {
  user: User | null;
  session: Session | null;
  reason: "authenticated" | "session_cached" | "unauthenticated" | "invalid_session";
}

let rememberedSession: Session | null = null;

function isSessionExpired(session: Session | null): boolean {
  if (!session?.expires_at) return false;
  return session.expires_at * 1000 <= Date.now() + 5_000;
}

export function rememberAuthenticatedSession(session: Session | null): void {
  if (session?.access_token && session.user && !isSessionExpired(session)) {
    rememberedSession = session;
  }
}

export function clearRememberedAuthSession(): void {
  rememberedSession = null;
}

export function getRememberedAuthSession(): Session | null {
  if (!rememberedSession || isSessionExpired(rememberedSession)) {
    rememberedSession = null;
    return null;
  }
  return rememberedSession;
}

export function isDefinitiveAuthRejection(error: AuthErrorLike | null | undefined): boolean {
  if (!error) return false;
  const code = (error.code ?? "").toLowerCase();
  const msg = (error.message ?? "").toLowerCase();
  const name = (error.name ?? "").toLowerCase();

  if (name === "authsessionmissingerror" || code === "session_not_found") return true;
  if (
    code === "user_not_found" ||
    code === "user_banned" ||
    code === "bad_jwt" ||
    code === "invalid_jwt"
  ) {
    return true;
  }
  if (error.status === 401 || error.status === 403) return true;
  if (
    msg.includes("user from sub claim in jwt does not exist") ||
    msg.includes("invalid jwt") ||
    msg.includes("session from session_id claim in jwt does not exist") ||
    msg.includes("user is banned") ||
    msg.includes("auth session missing")
  ) {
    return true;
  }
  return false;
}

export function isTransientAuthError(error: AuthErrorLike | null | undefined): boolean {
  if (!error || isDefinitiveAuthRejection(error)) return false;
  const msg = (error.message ?? "").toLowerCase();
  const name = (error.name ?? "").toLowerCase();
  if (name === "authretryablefetcherror") return true;
  if (typeof error.status === "number" && (error.status === 0 || error.status >= 500)) {
    return true;
  }
  return (
    msg.includes("failed to fetch") ||
    msg.includes("fetch failed") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("load failed") ||
    msg.includes("timeout") ||
    msg.includes("aborted")
  );
}

/**
 * Resolves the active user session safely without kicking signed-in users out
 * on transient network/storage hiccups, while failing closed on real 401/403
 * session invalidation or missing sessions.
 */
export async function resolveAuthenticatedSession(): Promise<ResolvedAuthState> {
  let session: Session | null = null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (!error && data.session?.user) {
      session = data.session;
      rememberAuthenticatedSession(session);
    }
  } catch {
    // Fall back to remembered session check below if storage threw transiently
  }

  if (!session) {
    const fallback = getRememberedAuthSession();
    if (fallback?.access_token && fallback.refresh_token) {
      session = fallback;
      try {
        await supabase.auth.setSession({
          access_token: fallback.access_token,
          refresh_token: fallback.refresh_token,
        });
      } catch {
        // Keep in-memory session when storage is blocked in a restricted iframe
      }
    }
  }

  if (session?.user && !isSessionExpired(session)) {
    try {
      const { data: userData, error: userError } = await supabase.auth.getUser(
        session.access_token,
      );
      if (!userError && userData.user) {
        return {
          user: userData.user,
          session: { ...session, user: userData.user },
          reason: "authenticated",
        };
      }
      if (isDefinitiveAuthRejection(userError)) {
        clearRememberedAuthSession();
        await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
        return { user: null, session: null, reason: "invalid_session" };
      }
      if (isTransientAuthError(userError) || !userError) {
        return { user: session.user, session, reason: "session_cached" };
      }
    } catch {
      return { user: session.user, session, reason: "session_cached" };
    }
    return { user: session.user, session, reason: "session_cached" };
  }

  try {
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user) {
      return { user: data.user, session: null, reason: "authenticated" };
    }
  } catch {
    // Ignore and return unauthenticated
  }

  return { user: null, session: null, reason: "unauthenticated" };
}

export async function getActiveAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token) {
      rememberAuthenticatedSession(data.session);
      return data.session.access_token;
    }
  } catch {
    // Fall through to remembered session
  }
  return getRememberedAuthSession()?.access_token ?? null;
}

export function formatSignInError(error: AuthErrorLike | null | undefined): SignInErrorDetails {
  if (!error) {
    return {
      message: "Unable to complete sign-in. Check your details and try again.",
      canResendConfirmation: false,
    };
  }

  const code = (error.code ?? "").toLowerCase();
  const msg = error.message?.trim() ?? "";
  const lower = msg.toLowerCase();

  if (code === "email_not_confirmed" || lower.includes("not confirmed")) {
    return {
      message: "Check your inbox and confirm your email address before signing in.",
      canResendConfirmation: true,
    };
  }

  if (code === "user_banned" || lower.includes("banned") || lower.includes("disabled")) {
    return {
      message: "This account has been paused or disabled. Contact support for help.",
      canResendConfirmation: false,
    };
  }

  if (
    code === "over_request_rate_limit" ||
    error.status === 429 ||
    lower.includes("rate") ||
    lower.includes("too many")
  ) {
    return {
      message: "Too many attempts. Please wait a minute and try again.",
      canResendConfirmation: false,
    };
  }

  if (isTransientAuthError(error)) {
    return {
      message: "Unable to reach the sign-in service. Check your internet connection and try again.",
      canResendConfirmation: false,
    };
  }

  if (code === "email_provider_disabled" || lower.includes("provider is not enabled")) {
    return {
      message: "Email sign-in is temporarily unavailable. Please try again shortly.",
      canResendConfirmation: false,
    };
  }

  if (
    code === "invalid_credentials" ||
    lower.includes("invalid login credentials") ||
    lower.includes("invalid_credentials")
  ) {
    return {
      message: "That email and password do not match. Check your details and try again.",
      canResendConfirmation: false,
    };
  }

  return {
    message: msg || "That email and password do not match. Check your details and try again.",
    canResendConfirmation: false,
  };
}

export function parseAuthUrlFeedback(href: string): {
  error: string;
  errorCode: string;
  isExpiredOrInvalidLink: boolean;
} | null {
  try {
    const url = new URL(href, "http://localhost");
    const hashRaw = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    const hashParams = new URLSearchParams(hashRaw);

    const rawError = url.searchParams.get("error") || hashParams.get("error") || "";
    const errorCode = url.searchParams.get("error_code") || hashParams.get("error_code") || "";
    const description =
      url.searchParams.get("error_description") || hashParams.get("error_description") || "";

    if (!rawError && !errorCode && !description) return null;

    const cleanDesc = description.replace(/\+/g, " ").trim();
    const expired =
      errorCode === "otp_expired" ||
      /expired|invalid|already been used/i.test(cleanDesc) ||
      rawError === "access_denied";

    return {
      error: expired
        ? "That email verification or reset link has expired or was already used. Request a fresh one below."
        : cleanDesc || "Could not verify that authentication link. Please try signing in again.",
      errorCode,
      isExpiredOrInvalidLink: expired,
    };
  } catch {
    return null;
  }
}
