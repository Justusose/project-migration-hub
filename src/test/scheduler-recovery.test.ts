import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  attempts: number;
  provider_id: string | null;
  lease_token: string | null;
  lease_until: string | null;
  status: string;
  run_at: string;
  last_error: string | null;
};

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  heartbeats: new Map<string, { id: string; last_seen_at: string; detail: Record<string, unknown> }>(),
}));

vi.mock("../server/postgres-db.server", () => ({
  PostgresRequiredError: class PostgresRequiredError extends Error {},
  getPgAdminClient: () => ({
    from(table: string) {
      if (table === "scheduler_jobs") {
        let eqStatus: string | null = null;
        let eqId: string | null = null;
        let ltLease: string | null = null;
        let patch: Partial<Row> | null = null;
        const builder = {
          select: () => builder,
          update: (p: Partial<Row>) => {
            patch = p;
            return builder;
          },
          eq: (k: string, v: string) => {
            if (k === "status") eqStatus = v;
            if (k === "id") eqId = v;
            return builder;
          },
          lt: (k: string, v: string) => {
            if (k === "lease_until") ltLease = v;
            return builder;
          },
          limit: () => builder,
          then: (resolve: (res: { data: Row[]; error: null }) => unknown) => {
            const matched = state.rows.filter((r) => {
              if (eqStatus && r.status !== eqStatus) return false;
              if (eqId && r.id !== eqId) return false;
              if (ltLease && (!r.lease_until || r.lease_until >= ltLease)) return false;
              return true;
            });
            if (patch) {
              for (const r of matched) Object.assign(r, patch);
            }
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          },
        };
        return builder;
      }
      if (table === "scheduler_heartbeat") {
        return {
          upsert: async (hb: { id: string; last_seen_at: string; detail: Record<string, unknown> }) => {
            state.heartbeats.set(hb.id, hb);
            return { data: hb, error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  }),
}));

import { recoverScheduler } from "../server/scheduler-store.server";

describe("recoverScheduler", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");

  beforeEach(() => {
    state.heartbeats.clear();
    state.rows = [
      {
        id: "stuck-no-provider-id",
        attempts: 1,
        provider_id: null,
        lease_token: "lease-1",
        lease_until: "2026-12-20T11:45:00Z",
        status: "processing",
        run_at: "2026-12-20T11:40:00Z",
        last_error: null,
      },
      {
        id: "stuck-with-provider-id",
        attempts: 1,
        provider_id: "remote-123",
        lease_token: "lease-2",
        lease_until: "2026-12-20T11:45:00Z",
        status: "processing",
        run_at: "2026-12-20T11:40:00Z",
        last_error: null,
      },
      {
        id: "active-processing",
        attempts: 1,
        provider_id: null,
        lease_token: "lease-3",
        lease_until: "2026-12-20T12:09:00Z",
        status: "processing",
        run_at: "2026-12-20T11:59:00Z",
        last_error: null,
      },
    ];
  });

  it("marks all expired processing jobs as unknown for manual review and never auto-requeues", async () => {
    const out = await recoverScheduler(now);
    expect(out).toEqual({ requeued: 0, failed: 0, markedUnknown: 2, redispatched: 0 });

    const byId = new Map(state.rows.map((r) => [r.id, r]));
    expect(byId.get("stuck-no-provider-id")?.status).toBe("unknown");
    expect(byId.get("stuck-no-provider-id")?.lease_until).toBeNull();
    expect(byId.get("stuck-no-provider-id")?.last_error).toMatch(/automatic resubmission blocked/i);

    expect(byId.get("stuck-with-provider-id")?.status).toBe("unknown");
    expect(byId.get("stuck-with-provider-id")?.lease_until).toBeNull();
    expect(byId.get("stuck-with-provider-id")?.last_error).toMatch(/provider ID/i);

    expect(byId.get("active-processing")?.status).toBe("processing");
    expect(state.heartbeats.get("recovery")?.detail).toMatchObject({
      requeued: 0,
      failed: 0,
      markedUnknown: 2,
      redispatched: 0,
    });
  });
});
