import { pool } from "../../db/pool.js";
import { toJsonb } from "../../db/json.js";
import { getCurrentEDL } from "../../repositories/edl.js";
import type { RenderJobRow } from "../../repositories/render_jobs.js";
import { renderQueue } from "../../queue/index.js";
import { debitCredits, InsufficientCreditsError, PREVIEW_RENDER_COST_CREDITS, RENDER_COST_CREDITS } from "../credits.js";
import { RENDER_JOB_QUEUE_OPTS } from "./queue-options.js";

export { InsufficientCreditsError };

export class NoEDLError extends Error {}

/**
 * Creates a render_jobs row and debits credits in one transaction (ADR-007 + ADR-008): a render
 * must never be queued without a corresponding, already-verified credit debit, and a debit must
 * never happen for a render that doesn't end up created. The job is only enqueued to `render`
 * after the transaction commits, so a rolled-back (e.g. insufficient credits) attempt never
 * reaches a worker.
 */
export async function createRenderJobWithCredits(params: {
  projectId: string;
  userId: string;
  exportSettings: unknown;
}): Promise<RenderJobRow> {
  const current = await getCurrentEDL(params.projectId);
  if (!current) throw new NoEDLError("project has no EDL yet — nothing to render");

  const isPreview =
    typeof params.exportSettings === "object" &&
    params.exportSettings !== null &&
    (params.exportSettings as { preview?: boolean }).preview === true;
  const cost = isPreview ? PREVIEW_RENDER_COST_CREDITS : RENDER_COST_CREDITS;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<RenderJobRow>(
      `INSERT INTO render_jobs (project_id, edl_version_id, export_settings)
       VALUES ($1, $2, $3)
       RETURNING id, project_id, edl_version_id, status, export_settings, output_key, error_msg, created_at, updated_at`,
      [params.projectId, current.id, toJsonb(params.exportSettings)],
    );
    const job = rows[0];
    await debitCredits(client, params.userId, cost, "render", job.id);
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
