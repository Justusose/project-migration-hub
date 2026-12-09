import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { INVENTORY_CHECKOUT_UPGRADE_SQL } from "../server/inventory-schema.server";
import { handleApiRequest } from "../server/api.server";

vi.mock("../server/storefront-public.server", async (original) => ({
  ...await original<typeof import("../server/storefront-public.server")>(),
  resolvePublishedStorefront: async () => ({ userId: merchant, slug: "inventory-test", businessName: "Inventory Test", whatsappPhone: "08012345678", products: [], coupons: [] }),
}));
vi.mock("../server/enterprise-store.server", async (original) => ({
  ...await original<typeof import("../server/enterprise-store.server")>(),
  getEffectiveMerchantFeePolicy: async () => ({ feePercent: 0 }),
}));
vi.mock("../server/storefront-store.server", async (original) => ({
  ...await original<typeof import("../server/storefront-store.server")>(),
  getSupabaseAdminConfig: () => null,
  getNextOrderNumberForUser: async () => 1001,
  getTenantChannels: async () => null,
  getTenantSettingsWorkspace: async () => ({ businessProfile: { deliveryAreas: [{ id: "lagos", zone: "Lagos", fee: 2500 }] } }),
  getTenantCatalogWorkspace: async () => ({ products: { last: { id: "last", name: "Last Item", available: true, price: 5000, trackStock: true, stockCount: 1, variants: [] } } }),
  recordStorefrontCheckoutBundle: async (params: { pendingOrder: { id: string; userId: string }; paymentRecord: { key: string; status: string }; stockDecrements: Array<{ productId: string; qty: number }> }) => {
    await db.transaction(async (tx) => {
      await tx.query("INSERT INTO storefront_pending_orders(id,user_id,order_number,payload) VALUES($1,$2,1001,$3)", [params.pendingOrder.id, params.pendingOrder.userId, JSON.stringify({ ...params.pendingOrder, inventoryLines: params.stockDecrements })]);
      await tx.query("INSERT INTO tenant_payment_transactions VALUES($1,$2,$3,$4,$5,now())", [params.pendingOrder.id, params.pendingOrder.userId, params.paymentRecord.key, params.paymentRecord.status, JSON.stringify(params.paymentRecord)]);
    });
  },
}));

const merchant = "00000000-0000-4000-8000-000000000001";
let db: PGlite;

async function reserve(order: string, lines: Array<{ productId: string; variantId?: string; qty: number }>) {
  return db.query("INSERT INTO storefront_pending_orders(id,user_id,order_number,payload) VALUES($1,$2,1001,$3)", [order, merchant, JSON.stringify({ inventoryLines: lines })]);
}
async function stock() {
  const result = await db.query<{ stock: number }>("SELECT (payload->>'stockCount')::integer stock FROM tenant_catalog_products WHERE product_id='last'");
  return result.rows[0]?.stock;
}
async function finish(order: string, outcome: string) {
  await db.query("SELECT selliboo_finish_inventory($1,$2,$3)", [merchant, order, outcome]);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE TABLE profiles(id uuid PRIMARY KEY);
    CREATE FUNCTION update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
    CREATE TABLE tenant_catalog_products(id text PRIMARY KEY,user_id uuid,product_id text,payload jsonb,stock_qty integer,updated_at timestamptz DEFAULT now(),version bigint NOT NULL DEFAULT 1);
    CREATE TABLE storefront_pending_orders(id text PRIMARY KEY,user_id uuid,order_number integer,status text DEFAULT 'awaiting',payload jsonb,updated_at timestamptz DEFAULT now(),created_at timestamptz DEFAULT now());
    CREATE TABLE tenant_payment_transactions(id text PRIMARY KEY,user_id uuid,tx_key text,status text,payload jsonb,updated_at timestamptz DEFAULT now());
    CREATE TABLE tenant_order_records(id text PRIMARY KEY,user_id uuid,order_key text,status text,payload jsonb);
    CREATE TABLE orders(id text PRIMARY KEY,user_id uuid,order_number integer,status text);
    CREATE FUNCTION bump_version() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.version=OLD.version+1; RETURN NEW; END $$; CREATE TRIGGER zz_version BEFORE UPDATE ON tenant_catalog_products FOR EACH ROW EXECUTE FUNCTION bump_version(); INSERT INTO profiles VALUES('${merchant}');`);
  // The upgrade amends the existing bundle; transaction-trigger tests do not need its unrelated analytics tables.
  const sql = INVENTORY_CHECKOUT_UPGRADE_SQL
    .replace(/CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/g, "")
    .replace(/SELECT cron.schedule\([^;]*;/g, "")
    .replace(/DO \$\$ DECLARE definition text;[\s\S]*?END \$\$;/g, (block) => block.includes("selliboo_finish_inventory") ? block : "");
  await db.exec(sql);
}, 30000);
beforeEach(async () => {
  await db.exec("TRUNCATE inventory_movements,inventory_reservations,storefront_pending_orders,tenant_payment_transactions,tenant_order_records,orders,tenant_catalog_products CASCADE");
  await db.query("INSERT INTO tenant_catalog_products(id,user_id,product_id,payload,stock_qty) VALUES('last',$1,'last',$2,1),('shirt',$1,'shirt',$3,NULL)", [merchant, JSON.stringify({ available: true, stockCount: 1, variants: [], inventoryVersion: 1 }), JSON.stringify({ available: true, variants: [{ id: "M", available: true, stockCount: 2 }], inventoryVersion: 1 })]);
});
afterAll(async () => { await db?.close(); });

describe("PostgreSQL inventory lifecycle", () => {
  function checkoutRequest(area = "lagos", items = [{ productId: "last", quantity: 1 }]) {
    return new Request("http://localhost:8080/api/storefront/inventory-test/order", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ customerName: "Inventory Buyer", customerPhone: "08012345678", deliveryMethod: "delivery", deliveryAreaId: area, deliveryAddress: "10 Test Street", paymentMethod: "whatsapp", items }),
    });
  }
  it("completes checkout through the real endpoint and reads back its stock hold and intent", async () => {
    const response = await handleApiRequest(checkoutRequest());
    expect(response?.status).toBe(201);
    const body = await response?.json() as { order?: { id: string; total: number } };
    expect(body.order?.total).toBe(7500);
    const holds = await db.query<{ order_id: string; quantity: number; status: string }>("SELECT order_id,quantity,status FROM inventory_reservations");
    expect(holds.rows[0]).toEqual({ order_id: body.order?.id, quantity: 1, status: "held" });
    expect((await db.query<{ tx_key: string }>("SELECT tx_key FROM tenant_payment_transactions")).rows[0]?.tx_key).toBe(`ref:${body.order?.id}`);
  });
  it("rejects an unsupported area through checkout without creating an order or payment", async () => {
    const response = await handleApiRequest(checkoutRequest("unsupported"));
    expect(response?.status).toBe(400);
    expect((await db.query("SELECT id FROM storefront_pending_orders")).rows).toHaveLength(0);
    expect((await db.query("SELECT id FROM tenant_payment_transactions")).rows).toHaveLength(0);
  });
  it("rejects repeated cart lines through checkout before creating financial records", async () => {
    const response = await handleApiRequest(checkoutRequest("lagos", [{ productId: "last", quantity: 1 }, { productId: "last", quantity: 1 }]));
    expect(response?.status).toBe(409);
    expect((await db.query("SELECT id FROM tenant_payment_transactions")).rows).toHaveLength(0);
  });
  it("allows only one checkout to reserve the last item", async () => {
    const outcomes = await Promise.allSettled([reserve("a", [{ productId: "last", qty: 1 }]), reserve("b", [{ productId: "last", qty: 1 }])]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await db.query("SELECT id FROM storefront_pending_orders")).rows).toHaveLength(1);
    expect(await stock()).toBe(1);
  });
  it("rejects aggregate repeated lines exceeding stock and rolls back the order", async () => {
    await expect(reserve("a", [{ productId: "last", qty: 1 }, { productId: "last", qty: 1 }])).rejects.toThrow("INSUFFICIENT_STOCK");
    expect((await db.query("SELECT id FROM storefront_pending_orders")).rows).toHaveLength(0);
    expect((await db.query("SELECT id FROM inventory_movements")).rows).toHaveLength(0);
  });
  it("aggregates variant quantities in the database", async () => {
    await reserve("a", [{ productId: "shirt", variantId: "M", qty: 1 }, { productId: "shirt", variantId: "M", qty: 1 }]);
    expect((await db.query<{ quantity: number }>("SELECT quantity FROM inventory_reservations")).rows[0]?.quantity).toBe(2);
    await expect(reserve("b", [{ productId: "shirt", variantId: "M", qty: 1 }])).rejects.toThrow("INSUFFICIENT_STOCK");
  });
  it("rolls back all holds when any cart item conflicts", async () => {
    await expect(reserve("a", [{ productId: "last", qty: 1 }, { productId: "shirt", variantId: "M", qty: 3 }])).rejects.toThrow();
    expect((await db.query("SELECT id FROM inventory_reservations")).rows).toHaveLength(0);
  });
  it("deducts confirmed inventory exactly once and records history", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await finish("a", "confirmed");
    await finish("a", "confirmed");
    expect(await stock()).toBe(0);
    expect((await db.query<{ kind: string }>("SELECT kind FROM inventory_movements ORDER BY created_at,id")).rows.map((r) => r.kind).sort()).toEqual(["confirmed", "reserved"]);
  });
  it("releases unpaid inventory on cancellation without increasing physical stock", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await finish("a", "cancelled");
    await reserve("b", [{ productId: "last", qty: 1 }]);
    expect(await stock()).toBe(1);
  });
  it("excludes expired reservations immediately, before scheduled cleanup", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    // Clock simulation changes the stored deadline only with the immutability trigger disabled in this isolated test database.
    await db.exec("ALTER TABLE inventory_reservations DISABLE TRIGGER inventory_reservation_history; UPDATE inventory_reservations SET expires_at=now()-interval '1 minute'; ALTER TABLE inventory_reservations ENABLE TRIGGER inventory_reservation_history;");
    await reserve("b", [{ productId: "last", qty: 1 }]);
    await db.query("SELECT selliboo_expire_inventory_reservations()");
    expect((await db.query<{ status: string }>("SELECT status FROM inventory_reservations WHERE order_id='a'")).rows[0]?.status).toBe("expired");
    await expect(finish("a", "confirmed")).rejects.toThrow("INVENTORY_RESERVATION_EXPIRED");
    expect(await stock()).toBe(1);
  });
  it("prevents catalog edits from removing stock held by checkout", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await expect(db.query("UPDATE tenant_catalog_products SET payload=jsonb_set(payload,'{stockCount}','0') WHERE product_id='last'")).rejects.toThrow("STOCK_BELOW_ACTIVE_RESERVATIONS");
    expect(await stock()).toBe(1);
  });
  it("confirms stock in the same transaction as payment status", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await db.query("INSERT INTO tenant_payment_transactions VALUES('pay',$1,'ref:a','confirmed',$2,now())", [merchant, JSON.stringify({ status: "confirmed", orderId: "a" })]);
    expect(await stock()).toBe(0);
  });
  it("does not consume stock on a partial payment", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await db.query("INSERT INTO tenant_payment_transactions VALUES('pay',$1,'ref:a','part-paid',$2,now())", [merchant, JSON.stringify({ status: "part-paid", orderId: "a" })]);
    expect(await stock()).toBe(1);
    expect((await db.query<{ status: string }>("SELECT status FROM inventory_reservations")).rows[0]?.status).toBe("held");
  });
  it("rejects stale catalog writes after stock has been sold", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await finish("a", "confirmed");
    await expect(db.query("UPDATE tenant_catalog_products SET payload=jsonb_set(payload,'{stockCount}','1') WHERE product_id='last'")).rejects.toThrow("STALE_INVENTORY_VERSION");
    expect(await stock()).toBe(0);
  });
  it("releases stock when a seller cancels an order", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await db.query("INSERT INTO orders VALUES('mirror',$1,1001,'cancelled')", [merchant]);
    expect((await db.query<{ status: string }>("SELECT status FROM inventory_reservations")).rows[0]?.status).toBe("cancelled");
  });
  it("cancels the intent and order atomically after provider initialization fails", async () => {
    await reserve("a", [{ productId: "last", qty: 1 }]);
    await db.query("INSERT INTO tenant_payment_transactions VALUES('pay',$1,'ref:a','awaiting',$2,now())", [merchant, JSON.stringify({ status: "awaiting", orderId: "a" })]);
    await db.query("SELECT selliboo_abort_checkout($1,'a')", [merchant]);
    expect((await db.query<{ status: string }>("SELECT status FROM tenant_payment_transactions")).rows[0]?.status).toBe("failed");
    expect((await db.query<{ status: string }>("SELECT status FROM storefront_pending_orders")).rows[0]?.status).toBe("cancelled");
    await reserve("b", [{ productId: "last", qty: 1 }]);
  });
  it("keeps historical paid orders without reservations unchanged", async () => {
    await db.query("INSERT INTO tenant_payment_transactions VALUES('historical',$1,'ref:historical','paid',$2,now())", [merchant, JSON.stringify({ status: "paid", orderId: "historical" })]);
    expect(await stock()).toBe(1);
    expect((await db.query("SELECT id FROM inventory_movements")).rows).toHaveLength(0);
  });
});