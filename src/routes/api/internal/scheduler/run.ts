import { createFileRoute } from "@tanstack/react-router";
import { handleInternalSchedulerRun } from "@/server/domains/scheduler/handlers";

// Vercel serverless function max duration (seconds) — kept above the 40s runner time budget.
export const maxDuration = 60;

export const Route = createFileRoute("/api/internal/scheduler/run")({
  server: {
    handlers: {
      GET: ({ request }) => handleInternalSchedulerRun(request),
      POST: ({ request }) => handleInternalSchedulerRun(request),
    },
  },
});
