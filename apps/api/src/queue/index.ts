import { Queue } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { config } from "../config/index.js";

// ADR-007: render jobs are queued, never run inline in a request handler. The agent loop itself
// is NOT queued (see ARCHITECTURE.md "Agent Tool-Calling Loop") — only ingest and render, which
// are long-running and non-interactive.
//
// `render` uses BullMQ because both producer (apps/api routes) and consumer
// (workers/render-worker.ts) are TypeScript. `ingest` crosses the TS/Python boundary
// (services/ml consumes it), so it deliberately uses a plain Redis list (LPUSH/BRPOP) instead —
// no BullMQ-compatible client exists on the Python side, and a plain list needs no protocol
// negotiation between languages. See services/ml/job_queue/consumer.py for the consumer half.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
const rawRedis = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

// ioredis emits 'error' on every connection hiccup; an EventEmitter with no 'error' listener
// throws on the next tick and crashes the process (Node's default behavior). A transient Redis
// blip must degrade the affected request, not take down the whole API.
connection.on("error", (err) => console.error("[redis:render-queue]", err.message));
rawRedis.on("error", (err) => console.error("[redis:ingest-queue]", err.message));

export const renderQueue = new Queue("render", { connection });

// Phase 4 / ADR-007's pattern: publish is TS-producer, TS-consumer (workers/publish-worker.ts),
// so BullMQ, same reasoning as `render`. It polls a Meta container's status (SRD §9's
// async publish model) rather than doing real render work, but it's still slow/non-interactive
// enough that it must never run inline in the request handler.
export const publishQueue = new Queue("publish", { connection });

export async function enqueuePublishJob(payload: { publish_job_id: string }): Promise<void> {
  await publishQueue.add("publish", payload);
}

export const INGEST_QUEUE_KEY = "reels:ingest:queue";

export async function enqueueIngestJob(payload: { media_id: string; storage_key: string }): Promise<void> {
  await rawRedis.lpush(INGEST_QUEUE_KEY, JSON.stringify(payload));
}

// FR-15 / ADR-009: AI cutout matting also crosses the TS/Python boundary (the ML sidecar owns
// the mediapipe segmentation model, per ADR-004), so it's a plain Redis list like `ingest`, not
// BullMQ.
export const CUTOUT_QUEUE_KEY = "reels:cutout:queue";

export async function enqueueCutoutJob(payload: {
  cutout_id: string;
  storage_key: string;
  in_point_sec: number;
  out_point_sec: number;
  background_source: "transparent" | "color" | "media";
  background_value?: string;
}): Promise<void> {
  await rawRedis.lpush(CUTOUT_QUEUE_KEY, JSON.stringify(payload));
}
