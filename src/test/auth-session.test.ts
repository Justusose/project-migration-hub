import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Session, User } from "@supabase/supabase-js";

const mockAuth = vi.hoisted(() => ({
  getSession: vi.fn(),
  setSession: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: mockAuth,
  },
}));

import {
  clearRememberedAuthSession,
  formatSignInError,
  getActiveAccessToken,
  getRememberedAuthSession,
  parseAuthUrlFeedback,
  rememberAuthenticatedSession,
  resolveAuthenticatedSession,
} from "@/lib/auth-session";

function makeSession(overrides: Partial<Session> = {}): Session {
  const user: User = {
    id: "user-123",
    app_metadata: {},
    user_metadata: {},
    aud: "authenticated",
    created_at: "2026-01-01T00:00:00Z",
    email: "seller@example.com",
  };
  return {
    access_token: "access-token-abc",
    refresh_token: "refresh-token-xyz",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: "bearer",
    user,
    ...overrides,
  };
}

describe("auth-session helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRememberedAuthSession();
  });

  it("authenticates cleanly when getSession and getUser both succeed", async () => {
    const session = makeSession();
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({ data: { user: session.user }, error: null });

    const resolved = await resolveAuthenticatedSession();

    expect(resolved.reason).toBe("authenticated");
    expect(resolved.user?.id).toBe("user-123");
    expect(resolved.session?.access_token).toBe("access-token-abc");
    expect(mockAuth.getUser).toHaveBeenCalledWith("access-token-abc");
  });

  it("keeps cached session on transient network/5xx errors without kicking users out", async () => {
    const session = makeSession();
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({
      data: { user: null },
      error: {
        name: "AuthRetryableFetchError",
        message: "Failed to fetch",
        status: 0,
      },
    });

    const resolved = await resolveAuthenticatedSession();

    expect(resolved.reason).toBe("session_cached");
    expect(resolved.user?.id).toBe("user-123");
    expect(mockAuth.signOut).not.toHaveBeenCalled();
  });

  it("fails closed and clears local session on definitive 401/403 auth rejections", async () => {
    const session = makeSession();
    rememberAuthenticatedSession(session);
    mockAuth.getSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({
      data: { user: null },
      error: {
        name: "AuthApiError",
        code: "user_not_found",
        status: 403,
        message: "User from sub claim in JWT does not exist",
      },
    });
    mockAuth.signOut.mockResolvedValue({ error: null });

    const resolved = await resolveAuthenticatedSession();

    expect(resolved.reason).toBe("invalid_session");
    expect(resolved.user).toBeNull();
    expect(getRememberedAuthSession()).toBeNull();
    expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("restores session from in-memory fallback when iframe storage drops getSession()", async () => {
    const session = makeSession();
    rememberAuthenticatedSession(session);

    mockAuth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    mockAuth.setSession.mockResolvedValue({ data: { session }, error: null });
    mockAuth.getUser.mockResolvedValue({ data: { user: session.user }, error: null });

    const resolved = await resolveAuthenticatedSession();
    expect(resolved.reason).toBe("authenticated");
    expect(resolved.user?.email).toBe("seller@example.com");
    expect(mockAuth.setSession).toHaveBeenCalledWith({
      access_token: "access-token-abc",
      refresh_token: "refresh-token-xyz",
    });

    const token = await getActiveAccessToken();
    expect(token).toBe("access-token-abc");
  });

  it("distinguishes unconfirmed email, banned accounts, rate limits, network errors, and bad passwords", () => {
    const unconfirmed = formatSignInError({
      code: "email_not_confirmed",
      message: "Email not confirmed",
    });
    expect(unconfirmed.canResendConfirmation).toBe(true);
    expect(unconfirmed.message.toLowerCase()).toContain("confirm");

    const banned = formatSignInError({
      code: "user_banned",
      message: "User is banned",
      status: 400,
    });
    expect(banned.canResendConfirmation).toBe(false);
    expect(banned.message.toLowerCase()).toContain("paused");

    const rateLimited = formatSignInError({
      code: "over_request_rate_limit",
      status: 429,
      message: "Request rate limit reached",
    });
    expect(rateLimited.message.toLowerCase()).toContain("too many");

    const network = formatSignInError({
      name: "AuthRetryableFetchError",
      message: "Failed to fetch",
      status: 0,
    });
    expect(network.message.toLowerCase()).toContain("reach the sign-in service");

    const badCreds = formatSignInError({
      code: "invalid_credentials",
      message: "Invalid login credentials",
      status: 400,
    });
    expect(badCreds.canResendConfirmation).toBe(false);
    expect(badCreds.message.toLowerCase()).toContain("email and password do not match");
  });

  it("parses Supabase email link errors from hash fragments and query parameters", () => {
    const expired = parseAuthUrlFeedback(
      "https://selliboo.com.ng/signin#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired",
    );
    expect(expired).toEqual({
      error:
        "That email verification or reset link has expired or was already used. Request a fresh one below.",
      errorCode: "otp_expired",
      isExpiredOrInvalidLink: true,
    });

    const queryErr = parseAuthUrlFeedback(
      "https://selliboo.com.ng/reset-password?error=server_error&error_description=Something+went+wrong",
    );
    expect(queryErr).toEqual({
      error: "Something went wrong",
      errorCode: "",
      isExpiredOrInvalidLink: false,
    });

    expect(parseAuthUrlFeedback("https://selliboo.com.ng/signin")).toBeNull();
  });
});
