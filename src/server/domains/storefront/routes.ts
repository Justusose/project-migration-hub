import { route, type RouteDef } from "../../http/router";
import { handleAckPending, handleGetMine, handleGetStorefrontAnalytics, handlePublicCaptureAbandonedBag, handlePublicCreateOrder, handlePublicGetStorefront, handlePublicInquiry, handlePublicStorefrontLogo, handlePublicSubmitReview, handlePublicTrackEvent, handlePublicTrackOrder, handlePublicValidateCoupon, handleSyncStorefront, handleUpdateAbandonedBagStatus } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const storefrontRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/storefront/mine", guard: "user", handler: ({ request, params }) => handleGetMine(request) }),
    route({ method: "POST", path: "/api/storefront/sync", guard: "user", handler: ({ request, params }) => handleSyncStorefront(request) }),
    route({ method: "POST", path: "/api/storefront/ack-pending", guard: "user", handler: ({ request, params }) => handleAckPending(request) }),
    route({ method: "GET", path: "/api/storefront/analytics", guard: "user", handler: ({ request, params }) => handleGetStorefrontAnalytics(request) }),
    route({ method: "POST", path: "/api/storefront/abandoned-bag/status", guard: "user", handler: ({ request, params }) => handleUpdateAbandonedBagStatus(request) }),
  ],
  [
    route({ method: ["GET", "HEAD"], path: /^\/api\/storefront\/([^/]+)\/logo$/, guard: "public", handler: ({ request, params, method }) => handlePublicStorefrontLogo(params[0]!, method) }),
    route({ method: "GET", path: /^\/api\/storefront\/([^/]+)$/, guard: "public", handler: ({ request, params }) => handlePublicGetStorefront(params[0]!, request) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/order$/, guard: "public", handler: ({ request, params }) => handlePublicCreateOrder(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/inquiry$/, guard: "public", handler: ({ request, params }) => handlePublicInquiry(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/validate-coupon$/, guard: "public", handler: ({ request, params }) => handlePublicValidateCoupon(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/track-order$/, guard: "public", handler: ({ request, params }) => handlePublicTrackOrder(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/abandoned-bag$/, guard: "public", handler: ({ request, params }) => handlePublicCaptureAbandonedBag(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/reviews$/, guard: "public", handler: ({ request, params }) => handlePublicSubmitReview(request, params[0]!) }),
    route({ method: "POST", path: /^\/api\/storefront\/([^/]+)\/track-event$/, guard: "public", handler: ({ request, params }) => handlePublicTrackEvent(request, params[0]!) }),
  ],
];
