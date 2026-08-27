import { pool } from "../../db/pool.js";
import { getProject } from "../../repositories/projects.js";
import { claimForRefund } from "../../repositories/render_jobs.js";
import { PREVIEW_RENDER_COST_CREDITS, RENDER_COST_CREDITS, refundCredits } from "../credits.js";

/**
 * The worker's only path to a terminal, credit-refunded state — cancellation and a
 * final-attempt failure both end up here (ADR-024). `claimForRefund`'s `refunded_at IS NULL`
 * guard makes this safe to call more than once for the same job (a stalled-job BullMQ re-run
 * hitting a cancellation checkpoint twice, for instance): the second call finds the row already
 * claimed and skips the refund entirely rather than crediting the user twice.
 *
 * Refund amount is recomputed from the job's own `export_settings.preview` flag rather than
 * threaded through as a parameter — the job row is the only source of truth for what was
 * actually charged, and re-deriving it here means a caller can't accidentally refund the wrong
 * amount by passing a stale cost.
 */
export async function finalizeRenderJob(renderJobId: string, status: "cancelled" | "failed", errorMsg: string | null): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const job = await claimForRefund(client, renderJobId, status, errorMsg);
    if (job) {
      // Read outside `client`'s transaction deliberately — a plain lookup, not part of the
      // write set, so it doesn't need the same connection or any row lock.
      const project = await getProject(job.project_id);
      if (project) {
        const isPreview =
          typeof job.export_settings === "object" &&
          job.export_settings !== null &&
          (job.export_settings as { preview?: boolean }).preview === true;
        const cost = isPreview ? PREVIEW_RENDER_COST_CREDITS : RENDER_COST_CREDITS;
        await refundCredits(client, project.user_id, cost, job.id);
      }
      // project === null (deleted mid-render) means no user to refund — refunded_at is still
      // set, deliberately: re-running finalize for this job should not retry the refund forever
      // against a project that no longer exists.
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
