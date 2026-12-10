import { route, type RouteDef } from "../../http/router";
import { handleGenerateSection } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const aiRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "POST", path: "/api/ai/generate-section", guard: "user", handler: ({ request, params }) => handleGenerateSection(request) }),
  ],
];
