import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOpsEmailPayload,
  resetOpsEmailSender,
  sendOpsEmail,
  sendResendOpsEmail,
  type OpsEmail,
} from "../server/ops-email.server";

const sampleEmail: OpsEmail = {
  to: "ops@selliboo.com.ng",
  kind: "alert",
  idempotencyKey: "alert-db-1",
  data: {
    area: "database",
    title: "Connection pool <critical>",
    detail: "Latency exceeded 5s & retries spiked",
    severity: "critical",
    startedAt: "2026-12-25T10:00:00.000Z",
    link: "https://selliboo.com.ng/admin/health",
  },
};

describe("ops-email delivery", () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env["RESEND_API_KEY"];
  const originalFrom = process.env["OPS_EMAIL_FROM"];
  const originalResendFrom = process.env["RESEND_FROM_EMAIL"];

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetOpsEmailSender();
    if (originalKey === undefined) delete process.env["RESEND_API_KEY"];
    else process.env["RESEND_API_KEY"] = originalKey;
    if (originalFrom === undefined) delete process.env["OPS_EMAIL_FROM"];
    else process.env["OPS_EMAIL_FROM"] = originalFrom;
    if (originalResendFrom === undefined) delete process.env["RESEND_FROM_EMAIL"];
    else process.env["RESEND_FROM_EMAIL"] = originalResendFrom;
    vi.restoreAllMocks();
  });

  it("escapes HTML and drops non-http links in email payloads", () => {
    const safe = buildOpsEmailPayload(sampleEmail);
    expect(safe.subject).toContain("[CRITICAL] selliboo database:");
    expect(safe.html).toContain("&lt;critical&gt;");
    expect(safe.html).toContain("&amp;");
    expect(safe.html).toContain("https://selliboo.com.ng/admin/health");

    const unsafe = buildOpsEmailPayload({
      ...sampleEmail,
      kind: "recovered",
      data: { ...sampleEmail.data, link: "javascript:alert(1)" },
    });
    expect(unsafe.subject).toContain("[RESOLVED]");
    expect(unsafe.html).not.toContain("javascript:");
  });

  it("reports email_not_configured when Resend env vars are missing", async () => {
    delete process.env["RESEND_API_KEY"];
    delete process.env["OPS_EMAIL_FROM"];
    delete process.env["RESEND_FROM_EMAIL"];
    const res = await sendResendOpsEmail(sampleEmail);
    expect(res).toEqual({ sent: false, reason: "email_not_configured" });
  });

  it("sends email via Resend REST API with idempotency key and handles API errors", async () => {
    process.env["RESEND_API_KEY"] = "re_test_123";
    process.env["OPS_EMAIL_FROM"] = "alerts@selliboo.com.ng";

    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ id: "em_1" }, { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const okRes = await sendOpsEmail(sampleEmail);
    expect(okRes).toEqual({ sent: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("alert-db-1");
    expect(headers["Authorization"]).toBe("Bearer re_test_123");

    fetchMock.mockResolvedValueOnce(
      Response.json({ message: "Domain not verified" }, { status: 403 }),
    );
    const failRes = await sendOpsEmail(sampleEmail);
    expect(failRes).toEqual({ sent: false, reason: "Domain not verified" });
  });
});
