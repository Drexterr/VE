import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { getProject } from "../repositories/projects.js";
import { getRenderJob, requestCancel } from "../repositories/render_jobs.js";
import { createRenderJobWithCredits, InsufficientCreditsError, NoEDLError } from "../services/render/create-job.js";
import { NotRetryableError, retryRenderJobWithCredits } from "../services/render/retry-job.js";
import { buildDownloadFilename } from "../services/render/download-filename.js";
import { presignDownload } from "../services/storage.js";

/**
 * A render job has no :projectId in its own path (`/renders/:id`, `/renders/:id/cancel`,
 * `/renders/:id/retry`) — its ownership is transitive through the project it belongs to, so it's
 * checked inline here instead of via requireProjectOwner (ADR-017), same pattern GET
 * /renders/:id already established. Returns the project row on success so callers that also
 * need project.user_id (retry's credit debit) don't have to fetch it twice.
 */
async function requireOwnedRenderJob(renderJobId: string, userId: string) {
  const job = await getRenderJob(renderJobId);
  if (!job) return null;
  const project = await getProject(job.project_id);
  if (!project || project.user_id !== userId) return null;
  return { job, project };
}

export const rendersRouter = Router();

rendersRouter.post(
  "/projects/:projectId/renders",
  requireAuth,
  requireProjectOwner("projectId"),
  asyncHandler(async (req, res) => {
    try {
      const job = await createRenderJobWithCredits({
        projectId: req.params.projectId,
        userId: req.project!.user_id,
        exportSettings: req.body?.export_settings ?? {},
      });
      res.status(201).json({ ...job, download_url: null });
    } catch (err) {
      if (err instanceof InsufficientCreditsError) return res.status(402).json({ error: err.message });
      if (err instanceof NoEDLError) return res.status(409).json({ error: err.message });
      throw err;
    }
  }),
);

rendersRouter.get(
  "/renders/:id",
  requireAuth,
  asyncHandler(async (req, res) => {
    // Previously returned any render job's status/download URL to any caller who
    // guessed/enumerated an id — requireOwnedRenderJob is what closes that (ADR-017).
    const owned = await requireOwnedRenderJob(req.params.id, req.userId!);
    if (!owned) return res.status(404).json({ error: "not found" });
    const { job, project } = owned;

    let download_url: string | null = null;
    if (job.status === "completed" && job.output_key) {
      // Export polish: a friendly filename needs the project's name, which the render job
      // itself doesn't carry — the project row is the only place it lives.
      const filename = buildDownloadFilename(project.name, job);
      download_url = await presignDownload(job.output_key, filename);
    }
    // NFR-1 observability: total wall-clock time from job creation to terminal status, so
    // latency against the "low single-digit minutes" budget is visible without grepping logs.
    // `cancelled` counts as terminal here too (ADR-024) — it has a real, fixed duration_ms the
    // same way completed/failed do, unlike queued/processing which are still open-ended.
    const duration_ms =
      job.status === "completed" || job.status === "failed" || job.status === "cancelled"
        ? new Date(job.updated_at).getTime() - new Date(job.created_at).getTime()
        : null;
    res.json({ ...job, download_url, duration_ms });
  }),
);

rendersRouter.post(
  "/renders/:id/cancel",
  requireAuth,
  asyncHandler(async (req, res) => {
    const owned = await requireOwnedRenderJob(req.params.id, req.userId!);
    if (!owned) return res.status(404).json({ error: "not found" });

    // requestCancel's own WHERE clause (status IN ('queued','processing')) is the actual guard
    // — this only distinguishes "already terminal, can't cancel" (409) from "job doesn't exist
    // at all" (already handled by requireOwnedRenderJob above returning 404) for the response.
    const updated = await requestCancel(req.params.id);
    if (!updated) {
      return res.status(409).json({ error: `render job ${req.params.id} is not cancellable (status: ${owned.job.status})` });
    }
    // 202, not 200: the flag is raised, but the worker hasn't necessarily finalized the
    // cancellation yet (ADR-024) — the client keeps polling GET /renders/:id for the real
    // terminal status.
    res.status(202).json(updated);
  }),
);

rendersRouter.post(
  "/renders/:id/retry",
  requireAuth,
  asyncHandler(async (req, res) => {
    const owned = await requireOwnedRenderJob(req.params.id, req.userId!);
    if (!owned) return res.status(404).json({ error: "not found" });

    try {
      const job = await retryRenderJobWithCredits(req.params.id, req.userId!);
      res.status(201).json({ ...job, download_url: null });
    } catch (err) {
      if (err instanceof InsufficientCreditsError) return res.status(402).json({ error: err.message });
      if (err instanceof NotRetryableError) return res.status(409).json({ error: err.message });
      throw err;
    }
  }),
);
