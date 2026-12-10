import { route, type RouteDef } from "../../http/router";
import { handleConnectPaystackSubaccount, handleGenerateOrderPaymentLink, handleGetPaymentsWorkspace, handleGetPaystackBanks, handleIssuePaymentRefund, handlePaystackWebhook, handleReconcileMerchantSettlements, handleReconcilePaymentRefunds, handleSendPaymentNudgeOrReceipt, handleVerifyOrderPayment, handleVerifyPayment } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const paymentsRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/payments/workspace", guard: "user", handler: ({ request, params }) => handleGetPaymentsWorkspace(request) }),
    route({ method: "POST", path: "/api/payments/link", guard: "user", handler: ({ request, params }) => handleGenerateOrderPaymentLink(request) }),
    route({ method: "POST", path: "/api/payments/verify-order", guard: "user", handler: ({ request, params }) => handleVerifyOrderPayment(request) }),
    route({ method: "POST", path: "/api/payments/send-nudge", guard: "user", handler: ({ request, params }) => handleSendPaymentNudgeOrReceipt(request) }),
    route({ method: "GET", path: "/api/payments/banks", guard: "user", handler: ({ request, params }) => handleGetPaystackBanks(request) }),
    route({ method: "POST", path: "/api/payments/subaccount", guard: "user", handler: ({ request, params }) => handleConnectPaystackSubaccount(request) }),
    route({ method: "POST", path: "/api/payments/refund/reconcile", guard: "user", handler: ({ request, params }) => handleReconcilePaymentRefunds(request) }),
    route({ method: "POST", path: "/api/payments/refund", guard: "user", handler: ({ request, params }) => handleIssuePaymentRefund(request) }),
    route({ method: "POST", path: "/api/payments/settlements/reconcile", guard: "user", handler: ({ request, params }) => handleReconcileMerchantSettlements(request) }),
    route({ method: "GET", path: "/api/payments/verify", guard: "public", handler: ({ request, params }) => handleVerifyPayment(request) }),
  ],
  [
    route({ method: "POST", path: "/api/webhooks/paystack", guard: "signed", handler: ({ request, params }) => handlePaystackWebhook(request) }),
  ],
];
