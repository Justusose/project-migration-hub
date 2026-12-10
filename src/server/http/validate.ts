import type { z } from "zod";

export type Parsed<T> = { ok: true; data: T } | { ok: false; response: Response };

const bad = (error: string) =>
  new Response(JSON.stringify({ error, code: "INVALID_INPUT" }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });

/** Reads a JSON body and validates it; one standard 400 shape for every new domain route. */
export async function parseJson<S extends z.ZodTypeAny>(request: Request, schema: S): Promise<Parsed<z.infer<S>>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: bad("Invalid JSON payload.") };
  }
  const r = schema.safeParse(body);
  if (!r.success) return { ok: false, response: bad(r.error.issues[0]?.message ?? "Invalid input.") };
  return { ok: true, data: r.data };
}
