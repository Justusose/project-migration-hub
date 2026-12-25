import { route, type RouteDef } from "../../http/router";
import {
  handleGenerateMfaRecoveryCodes,
  handleGetMfaStatus,
  handleMarkSecurityNotificationsRead,
  handleRecordSecurityEvent,
  handleRedeemMfaRecoveryCode,
  handleRevokeSessions,
} from "./handlers";

export const securityRoutes: readonly RouteDef[] = [
  route({
    method: "GET",
    path: "/api/security/mfa/status",
    guard: "user",
    handler: ({ request }) => handleGetMfaStatus(request),
  }),
  route({
    method: "POST",
    path: "/api/security/mfa/recovery-codes",
    guard: "user",
    handler: ({ request }) => handleGenerateMfaRecoveryCodes(request),
  }),
  route({
    method: "POST",
    path: "/api/security/mfa/recover",
    guard: "user",
    handler: ({ request }) => handleRedeemMfaRecoveryCode(request),
  }),
  route({
    method: "POST",
    path: "/api/security/sessions/revoke",
    guard: "user",
    handler: ({ request }) => handleRevokeSessions(request),
  }),
  route({
    method: "POST",
    path: "/api/security/notifications/read",
    guard: "user",
    handler: ({ request }) => handleMarkSecurityNotificationsRead(request),
  }),
  route({
    method: "POST",
    path: "/api/security/events",
    guard: "user",
    handler: ({ request }) => handleRecordSecurityEvent(request),
  }),
];
