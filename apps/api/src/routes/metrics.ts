import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireInternalService } from "../middleware/require-internal-service.js";
import { publishQueue, renderQueue } from "../queue/index.js";

export const metricsRouter = Router();

// NFR-6 cost/perf pass: a render/publish worker's own concurrency (RENDER_WORKER_CONCURRENCY,
// ADR-007) only tunes throughput *within* a process — deciding how many worker *processes* to
// run at all needs a signal from outside the worker itself. This is that signal: point a
// horizontal autoscaler (k8s HPA custom metrics, a cron-based scaler, whatever the deploy target
// uses) at queue depth here rather than guessing a fixed replica count.
//
// requireInternalService applied per-route rather than at the app.use() mount call — this
// router is mounted at "/" (app.ts), shared with rendersRouter/publishRouter; scoping the check
// to this route's own exact path is what keeps it from ever being able to shadow those siblings,
// the same class of bug analysisRouter had (see its comment).
metricsRouter.get(
  "/internal/metrics/queues",
  requireInternalService,
  asyncHandler(async (_req, res) => {
    const [render, publish] = await Promise.all([renderQueue.getJobCounts(), publishQueue.getJobCounts()]);
    res.json({ render, publish });
  }),
);
