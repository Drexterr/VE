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
// negotiation between languages. See services/ml/queue/consumer.py for the consumer half.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
const rawRedis = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

export const renderQueue = new Queue("render", { connection });

export const INGEST_QUEUE_KEY = "reels:ingest:queue";

export async function enqueueIngestJob(payload: { media_id: string; storage_key: string }): Promise<void> {
  await rawRedis.lpush(INGEST_QUEUE_KEY, JSON.stringify(payload));
}
