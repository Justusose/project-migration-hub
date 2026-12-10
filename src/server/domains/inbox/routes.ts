import { route, type RouteDef } from "../../http/router";
import { handleGetInboxMedia, handleGetInboxWorkspace, handleResolveSuggestedReply, handleSaveQuickReplies, handleSaveStaffTeam, handleSaveThreadMeta, handleSendWhatsApp, handleSuggestReply, handleUploadInboxMedia } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const inboxRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/inbox/workspace", guard: "user", handler: ({ request, params }) => handleGetInboxWorkspace(request) }),
    route({ method: "POST", path: "/api/inbox/thread-meta", guard: "user", handler: ({ request, params }) => handleSaveThreadMeta(request) }),
    route({ method: "POST", path: "/api/inbox/quick-replies", guard: "user", handler: ({ request, params }) => handleSaveQuickReplies(request) }),
    route({ method: "POST", path: "/api/inbox/team", guard: "user", handler: ({ request, params }) => handleSaveStaffTeam(request) }),
    route({ method: "POST", path: "/api/inbox/suggest-reply", guard: "user", handler: ({ request, params }) => handleSuggestReply(request) }),
    route({ method: "POST", path: "/api/inbox/suggest-reply/resolve", guard: "user", handler: ({ request, params }) => handleResolveSuggestedReply(request) }),
    route({ method: "POST", path: "/api/inbox/media", guard: "user", handler: ({ request, params }) => handleUploadInboxMedia(request) }),
    route({ method: "GET", path: /^\/api\/inbox\/media\/([^/]+)$/, guard: "user", handler: ({ request, params }) => handleGetInboxMedia(request, params[0]!) }),
    route({ method: "POST", path: "/api/whatsapp/send", guard: "user", handler: ({ request, params }) => handleSendWhatsApp(request) }),
  ],
];
