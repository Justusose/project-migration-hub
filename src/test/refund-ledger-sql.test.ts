import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { REFUND_LEDGER_SQL } from "../server/refund-ledger-schema.server";

const merchant = "00000000-0000-4000-8000-0000000000aa";
let db: PGlite;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const r = await db.query<{ v: T }>(sql, params);
  return r.rows[0]!.v;
}
const reserve = (amount: number, key: string) =>
  q<{ outcome: string; code?: string; refund?: { id: string } }>("SELECT selliboo_reserve_refund($1,'ref:p',$2,$3,'r') v", [merchant, amount, key]);
const event = (id: string, amount: number, status: string) =>
  q<{ outcome: string; confirmedTotal?: number }>("SELECT selliboo_apply_refund_provider_event('OJA-1',$1,$2,$3,null) v", [id, amount, status]);
const submit = (refundId: string, result: string, providerId: string | null) =>
  q<{ status: string; provider_refund_id: string | null }>("SELECT selliboo_record_refund_submission($1,$2,$3,null) v", [refundId, result, providerId]);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE TABLE profiles(id uuid PRIMARY KEY);
    CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
    CREATE FUNCTION selliboo_bump_version() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.version=OLD.version+1; RETURN NEW; END $$;
    CREATE TABLE tenant_payment_transactions(id text PRIMARY KEY,user_id uuid,tx_key text,reference text,payload jsonb);
    INSERT INTO profiles VALUES('${merchant}');
    INSERT INTO tenant_payment_transactions VALUES('p','${merchant}','ref:p','OJA-1','{"amountPaid":10000,"refundAmount":0,"reference":"OJA-1"}');`);
  await db.exec(REFUND_LEDGER_SQL);
});

describe("refund ledger SQL", () => {
  it("rejects a refund above the remaining balance", async () => {
    expect((await reserve(10001, "k1")).code).toBe("REFUND_EXCEEDS_REMAINING");
  });

  it("allows one refund in flight and answers a repeated key as a duplicate", async () => {
    expect((await reserve(4000, "k1")).outcome).toBe("reserved");
    expect((await reserve(4000, "k1")).outcome).toBe("duplicate");
    expect((await reserve(1000, "k2")).code).toBe("REFUND_IN_FLIGHT");
  });

  it("the database index blocks a second in-flight row even if the function is bypassed", async () => {
    await reserve(4000, "k1");
    await expect(db.query(`INSERT INTO payment_refunds(user_id,payment_key,transaction_reference,idempotency_key,amount) VALUES('${merchant}','ref:p','OJA-1','raw',1000)`)).rejects.toThrow();
  });

  it("counts only confirmed refunds against the balance and confirms exactly once", async () => {
    const r = await reserve(4000, "k1");
    await submit(r.refund!.id, "accepted", "900");
    expect((await event("900", 4000, "processed")).confirmedTotal).toBe(4000);
    expect((await event("900", 4000, "processed")).outcome).toBe("duplicate");
    expect((await reserve(6001, "k2")).code).toBe("REFUND_EXCEEDS_REMAINING");
    expect((await reserve(6000, "k3")).outcome).toBe("reserved");
  });

  it("adopts the reservation when the webhook arrives before the submission response", async () => {
    const r = await reserve(2500, "k1");
    expect((await event("901", 2500, "processed")).outcome).toBe("applied");
    const after = await submit(r.refund!.id, "accepted", "901");
    expect(after.status).toBe("processed");
  });

  it("never releases a held balance on a lost response; frees it only on provider failure", async () => {
    const r = await reserve(3000, "k1");
    expect((await submit(r.refund!.id, "unknown", null)).status).toBe("unknown");
    expect((await reserve(1000, "k2")).code).toBe("REFUND_IN_FLIGHT");
    await event("902", 3000, "failed");
    expect((await reserve(10000, "k3")).outcome).toBe("reserved");
  });

  it("blocks editing a finished refund", async () => {
    const r = await reserve(1000, "k1");
    await event("903", 1000, "processed");
    await expect(db.query("UPDATE payment_refunds SET status='failed' WHERE id=$1", [r.refund!.id])).rejects.toThrow(/REFUND_TERMINAL/);
  });
});
