import { route, type RouteDef } from "../../http/router";
import { handleInternalSchedulerRun } from "./handlers";

export const schedulerInternalRoutes: readonly RouteDef[] = [
  route({
    method: ["GET", "POST"],
    path: "/api/internal/scheduler/run",
    guard: "signed",
    handler: ({ request }) => handleInternalSchedulerRun(request),
  }),
];
