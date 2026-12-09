import { afterEach, describe, expect, it } from "vitest";
import { isStrictPostgresRequired, PostgresRequiredError } from "../server/postgres-db.server";
import { pgPersistStoreSnapshotDiff } from "../server/storefront-pg-snapshot.server";
import type { StoreDataFile } from "../server/storefront-store.server";

const saved = {
  vitest: process.env["VITEST"],
  strict: process.env["REQUIRE_POSTGRES_PERSISTENCE"],
  key: process.env["SUPABASE_SERVICE_ROLE_KEY"],
};

afterEach(() => {
  for (const [name, value] of [
    ["VITEST", saved.vitest],
    ["REQUIRE_POSTGRES_PERSISTENCE", saved.strict],
    ["SUPABASE_SERVICE_ROLE_KEY", saved.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function emptyStore(): StoreDataFile {
  return {
    storefronts: {},
    orders: [],
    inquiries: [],
    channels: {},
    inboxWorkspaces: {},
    settingsWorkspaces: {},
    ordersWorkspaces: {},
    paymentWorkspaces: {},
    customerWorkspaces: {},
    followUpsWorkspaces: {},
    catalogWorkspaces: {},
    insightsWorkspaces: {},
    socialLeadsWorkspaces: {},
    socialContentWorkspaces: {},
    analyticsWorkspaces: {},
    abandonedBags: {},
    mediaIndex: {},
    catalogMediaIndex: {},
    workspaceControlsSnapshots: {},
    adminAuditFallback: [],
  };
}

describe("PostgreSQL is the only operational store", () => {
  it("is always strict outside the test runner, whatever the environment variable says", () => {
    delete process.env["VITEST"];
    for (const value of [undefined, "", "false", "0"]) {
      if (value === undefined) delete process.env["REQUIRE_POSTGRES_PERSISTENCE"];
      else process.env["REQUIRE_POSTGRES_PERSISTENCE"] = value;
      expect(isStrictPostgresRequired()).toBe(true);
    }
  });

  it("refuses to save a store snapshot when the database is not reachable", async () => {
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    const before = emptyStore();
    const after = emptyStore();
    after.workspaceControlsSnapshots["u1"] = {
      userId: "u1",
      plan: "free",
      status: "suspended",
      bonus_ad_days: 0,
      admin_notes: "",
      updatedAt: new Date().toISOString(),
    };
    await expect(
      pgPersistStoreSnapshotDiff(before, after, {
        emptyStore,
        mergeSettings: () => {
          throw new Error("unused");
        },
        buildFollowUps: () => {
          throw new Error("unused");
        },
      }),
    ).rejects.toBeInstanceOf(PostgresRequiredError);
  });
});
