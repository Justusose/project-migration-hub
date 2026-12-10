// Platform business rules with no I/O.
export const MIN_APPEAL_LENGTH = 10;

/** Returns the trimmed appeal message, or an error when it is too short. */
export function parseAppealMessage(body: unknown): { message: string } | { error: string } {
  const raw =
    body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message.trim()
      : "";
  if (raw.length < MIN_APPEAL_LENGTH) {
    return { error: "Please write at least 10 characters explaining your appeal." };
  }
  return { message: raw };
}
