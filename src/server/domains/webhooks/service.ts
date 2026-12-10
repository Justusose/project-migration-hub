// Webhook business rules with no I/O.
/** Queue drain batch size: 1..200, default 100. */
export function drainLimit(raw: string | null): number {
  const n = Number(raw ?? "100");
  return Number.isFinite(n) ? Math.max(1, Math.min(200, Math.floor(n))) : 100;
}
