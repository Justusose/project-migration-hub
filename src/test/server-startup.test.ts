import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("server startup in the preview runtime", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("loads the complete API graph without generating random values at module scope", async () => {
    vi.resetModules();
    const randomBytes = vi
      .spyOn(crypto, "randomBytes")
      .mockImplementation((() => {
        throw new Error("Disallowed operation called within global scope");
      }) as typeof crypto.randomBytes);

    const api = await import("../server/api.server");

    expect(api.handleApiRequest).toBeTypeOf("function");
    expect(randomBytes).not.toHaveBeenCalled();
  });

  it("creates the webhook worker nonce only when a worker ID is requested", async () => {
    vi.resetModules();
    const randomBytes = vi
      .spyOn(crypto, "randomBytes")
      .mockImplementation((() => {
        throw new Error("Disallowed operation called within global scope");
      }) as typeof crypto.randomBytes);

    const webhook = await import("../server/webhook-reliability.server");
    expect(randomBytes).not.toHaveBeenCalled();

    randomBytes.mockRestore();
    const firstWorkerId = webhook.getWebhookWorkerId();
    const secondWorkerId = webhook.getWebhookWorkerId();

    expect(firstWorkerId).toMatch(/^node:.+:[a-f0-9]{8}$/);
    expect(secondWorkerId).toBe(firstWorkerId);
  });
});
