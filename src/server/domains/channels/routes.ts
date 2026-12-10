import { route, type RouteDef } from "../../http/router";
import { handleChannelReply, handleCheckChannelsHealth, handleGetChannelPermissions, handleGetChannels, handleGetInstagramInsights, handleInstagramOAuthStart, handleMetaOAuthStart, handleRefreshInstagramToken, handleTikTokOAuthStart } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const channelsRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/oauth/meta/start", guard: "public", handler: ({ request, params }) => handleMetaOAuthStart(request) }),
  ],
  [
    route({ method: "GET", path: "/api/oauth/instagram/start", guard: "public", handler: ({ request, params }) => handleInstagramOAuthStart(request) }),
  ],
  [
    route({ method: "GET", path: "/api/oauth/tiktok/start", guard: "public", handler: ({ request, params }) => handleTikTokOAuthStart(request) }),
  ],
  [
    route({ method: "GET", path: "/api/channels", guard: "user", handler: ({ request, params }) => handleGetChannels(request) }),
    route({ method: "GET", path: "/api/channels/permissions", guard: "user", handler: ({ request, params }) => handleGetChannelPermissions(request) }),
    route({ method: "POST", path: "/api/channels/health", guard: "user", handler: ({ request, params }) => handleCheckChannelsHealth(request) }),
    route({ method: "POST", path: "/api/channels/instagram/refresh", guard: "user", handler: ({ request, params }) => handleRefreshInstagramToken(request) }),
    route({ method: "GET", path: "/api/channels/instagram/insights", guard: "user", handler: ({ request, params }) => handleGetInstagramInsights(request) }),
    route({ method: "POST", path: "/api/channels/reply", guard: "user", handler: ({ request, params }) => handleChannelReply(request) }),
  ],
];
