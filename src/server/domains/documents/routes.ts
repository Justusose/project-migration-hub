import { route, type RouteDef } from "../../http/router";
import { handleGetPublicDocument, handleGetPublicDocumentLogo, handleManageDocumentLinks } from "./handlers";

/** Invoices & receipts: merchant link management + customer-facing shared documents. */
export const documentRoutes: readonly RouteDef[] = [
  route({ method: "POST", path: "/api/documents/links", guard: "user", handler: ({ request }) => handleManageDocumentLinks(request) }),
  route({ method: "GET", path: /^\/api\/documents\/([^/]+)\/logo$/, guard: "public", handler: ({ request, params }) => handleGetPublicDocumentLogo(request, params[0]!) }),
  route({ method: "GET", path: /^\/api\/documents\/([^/]+)$/, guard: "public", handler: ({ request, params }) => handleGetPublicDocument(request, params[0]!) }),
];
