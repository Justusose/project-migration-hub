import { route, type RouteDef } from "../../http/router";
import { handleWebhookDrain, handleTikTokWebhookGet, handleTikTokWebhookPost } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const webhooksRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/webhooks/tiktok", guard: "signed", handler: ({ request, params }) => handleTikTokWebhookGet(request) }),
    route({ method: "POST", path: "/api/webhooks/tiktok", guard: "signed", handler: ({ request, params }) => handleTikTokWebhookPost(request) }),
  ],
  [
    route({ method: ["GET", "POST"], path: "/api/internal/webhooks/drain", guard: "signed", handler: ({ request }) => handleWebhookDrain(request) }),
  ],
];
