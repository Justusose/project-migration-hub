import { z } from "zod";

export const RecoverMfaSchema = z.object({
  password: z.string().min(1),
  recoveryCode: z.string().min(1),
  unenrollLostFactors: z.boolean().optional(),
});

export const RevokeSessionsSchema = z.object({
  scope: z.enum(["global", "others"]).default("others"),
  reason: z.string().max(240).optional(),
});

export const MarkNotificationsReadSchema = z.object({
  notificationIds: z.array(z.string().min(1)).max(100).optional(),
});

export const SecurityEventSchema = z.object({
  kind: z.enum(["mfa_enabled", "mfa_disabled", "password_changed"]),
});
