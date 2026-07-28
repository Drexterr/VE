import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { publishQueue, renderQueue } from "../queue/index.js";

export const metricsRouter = Router();

// NFR-6 cost/perf pass: a render/publish worker's own concurrency (RENDER_WORKER_CONCURRENCY,
// ADR-007) only tunes throughput *within* a process — deciding how many worker *processes* to
// run at all needs a signal from outside the worker itself. This is that signal: point a
// horizontal autoscaler (k8s HPA custom metrics, a cron-based scaler, whatever the deploy target
// uses) at queue depth here rather than guessing a fixed replica count.
metricsRouter.get(
  "/internal/metrics/queues",
  asyncHandler(async (_req, res) => {
    const [render, publish] = await Promise.all([renderQueue.getJobCounts(), publishQueue.getJobCounts()]);
    res.json({ render, publish });
  }),
);
