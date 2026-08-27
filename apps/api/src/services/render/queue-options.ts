import type { JobsOptions } from "bullmq";

// ADR-024: automatic retries only cover transient infra blips (a Redis reconnect, an S3
// timeout, ffmpeg's spawn racing a container cold-start) — this is deliberately safe to do
// without any user involvement because credits are debited once at job-creation time
// (create-job.ts), never inside the worker, so BullMQ silently re-running the same processor
// for the same render_job_id can never double-charge. 3 attempts, exponential backoff starting
// at 5s, capped by BullMQ's default max delay — enough to ride out a blip without turning a
// real, persistent failure (bad EDL, missing media) into a multi-minute retry loop before the
// user sees anything.
export const RENDER_JOB_QUEUE_OPTS: JobsOptions = {
  attempts: 3,
  backoff: { type: "exponential", delay: 5000 },
};
