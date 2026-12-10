import { route, type RouteDef } from "../../http/router";
import { handleCreateOrderPipeline, handleGetOrdersWorkspace, handleUpdateOrderPipeline } from "./handlers";

/** Route groups in gateway order; each group is dispatched at its original position. */
export const ordersRoutes: readonly (readonly RouteDef[])[] = [
  [
    route({ method: "GET", path: "/api/orders/workspace", guard: "user", handler: ({ request, params }) => handleGetOrdersWorkspace(request) }),
    route({ method: "POST", path: "/api/orders/create", guard: "user", handler: ({ request, params }) => handleCreateOrderPipeline(request) }),
    route({ method: "PUT", path: "/api/orders/pipeline", guard: "user", handler: ({ request, params }) => handleUpdateOrderPipeline(request) }),
  ],
];
