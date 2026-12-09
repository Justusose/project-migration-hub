export interface InventoryLine {
  productId: string;
  variantId?: string | undefined;
  qty: number;
}

export function aggregateInventoryLines(lines: InventoryLine[]): InventoryLine[] {
  const totals = new Map<string, InventoryLine>();
  for (const line of lines) {
    if (!Number.isSafeInteger(line.qty) || line.qty <= 0) {
      throw new Error("Invalid inventory quantity.");
    }
    const key = JSON.stringify([line.productId, line.variantId || ""]);
    const existing = totals.get(key);
    const qty = (existing?.qty || 0) + line.qty;
    if (!Number.isSafeInteger(qty)) throw new Error("Invalid inventory quantity.");
    totals.set(key, { ...line, qty });
  }
  return [...totals.values()].sort((a, b) =>
    JSON.stringify([a.productId, a.variantId || ""]).localeCompare(
      JSON.stringify([b.productId, b.variantId || ""]),
    ),
  );
}

export function resolveCheckoutDeliveryFee(
  method: string,
  areaId: string | undefined,
  areas: Array<{ id: string; zone: string; fee: number }>,
): number {
  if (method === "pickup") return 0;
  const area = areas.find((a) => a.id === areaId || a.zone === areaId);
  if (!area || !Number.isFinite(area.fee) || area.fee < 0) {
    throw new Error("Please select a supported delivery area.");
  }
  return Math.round(area.fee);
}