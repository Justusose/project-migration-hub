/** Structured JSON logs with request correlation and redaction. */
const SENSITIVE_KEY = /token|secret|password|authorization|cookie|api[_-]?key|signature/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE = /\+?\d[\d\s-]{8,}\d/g;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[…]";
  if (typeof value === "string") return value.replace(EMAIL, "[email]").replace(PHONE, "[phone]").slice(0, 500);
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  return value;
}

const ID_RE = /^[A-Za-z0-9._-]{8,80}$/;
export function requestIdFor(request: Request): string {
  const incoming = request.headers.get("x-request-id");
  return incoming && ID_RE.test(incoming) ? incoming : crypto.randomUUID();
}

export function logEvent(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...(redact(fields) as object) });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** Attach the correlation id to a response (cloning when headers are immutable). */
export function withRequestId(res: Response, id: string): Response {
  try {
    res.headers.set("x-request-id", id);
    return res;
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set("x-request-id", id);
    return copy;
  }
}
