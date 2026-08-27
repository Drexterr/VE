import { pool } from "../../db/pool.js";
import type { RenderJobRow } from "../../repositories/render_jobs.js";
import { resetForRetry } from "../../repositories/render_jobs.js";
import { renderQueue } from "../../queue/index.js";
import { debitCredits, InsufficientCreditsError, PREVIEW_RENDER_COST_CREDITS, RENDER_COST_CREDITS } from "../credits.js";
import { RENDER_JOB_QUEUE_OPTS } from "./queue-options.js";

export { InsufficientCreditsError };

export class NotRetryableError extends Error {}

/**
 * `POST /renders/:id/retry` (ADR-024): a failed render already refunded its credits when the
 * worker exhausted its automatic BullMQ attempts (see services/render/lifecycle.ts) — this is a
 * fresh, separately-paid attempt at the exact same edl_version_id that failed, not a free redo.
 * Reusing the same render_jobs row (rather than inserting a new one) keeps a single id/history
 * for the whole attempt sequence, and lets the frontend keep polling the URL it already has.
 *
 * Same debit-then-enqueue transaction shape as createRenderJobWithCredits, for the same reason
 * (ADR-008): a debit must never happen for a retry that doesn't actually get queued, and a job
 * must never be re-queued without its debit already committed.
 */
export async function retryRenderJobWithCredits(renderJobId: string, userId: string): Promise<RenderJobRow> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const job = await resetForRetry(client, renderJobId);
    if (!job) {
      throw new NotRetryableError(`render job ${renderJobId} is not in a failed state — nothing to retry`);
    }

    const isPreview =
      typeof job.export_settings === "object" &&
      job.export_settings !== null &&
      (job.export_settings as { preview?: boolean }).preview === true;
    const cost = isPreview ? PREVIEW_RENDER_COST_CREDITS : RENDER_COST_CREDITS;

    await debitCredits(client, userId, cost, "render", job.id);
    await client.query("COMMIT");

    await renderQueue.add("render", { render_job_id: job.id }, RENDER_JOB_QUEUE_OPTS);
    return job;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
