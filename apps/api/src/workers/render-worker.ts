import { Worker } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { config } from "../config/index.js";
import { processRenderJob } from "./process-render-job.js";

// ADR-007: an independent process from the API server, horizontally scalable by running more
// copies against the same `render` queue.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
connection.on("error", (err) => console.error("[redis:render-worker]", err.message));

// The actual render logic lives in process-render-job.ts (ADR-024's extraction, same reasoning
// as render-worker-media.ts) — this file is just the BullMQ wiring around it.
const worker = new Worker("render", processRenderJob, { connection, concurrency: config.renderWorkerConcurrency });

worker.on("failed", (job, err) => {
  console.error(`render job ${job?.id} failed:`, err);
});

console.log(`render worker started (concurrency=${config.renderWorkerConcurrency})`);
