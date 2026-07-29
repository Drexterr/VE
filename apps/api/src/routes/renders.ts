import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { getProject } from "../repositories/projects.js";
import { getRenderJob } from "../repositories/render_jobs.js";
import { createRenderJobWithCredits, InsufficientCreditsError, NoEDLError } from "../services/render/create-job.js";
import { buildDownloadFilename } from "../services/render/download-filename.js";
import { presignDownload } from "../services/storage.js";

export const rendersRouter = Router();

rendersRouter.post(
  "/projects/:projectId/renders",
  asyncHandler(async (req, res) => {
    const project = await getProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: "project not found" });

    try {
      const job = await createRenderJobWithCredits({
        projectId: req.params.projectId,
        userId: project.user_id,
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
  asyncHandler(async (req, res) => {
    const job = await getRenderJob(req.params.id);
    if (!job) return res.status(404).json({ error: "not found" });

    let download_url: string | null = null;
    if (job.status === "completed" && job.output_key) {
      // Export polish: a friendly filename needs the project's name, which the render job
      // itself doesn't carry — the project row is the only place it lives.
      const project = await getProject(job.project_id);
      const filename = project ? buildDownloadFilename(project.name, job) : undefined;
      download_url = await presignDownload(job.output_key, filename);
    }
    // NFR-1 observability: total wall-clock time from job creation to terminal status, so
    // latency against the "low single-digit minutes" budget is visible without grepping logs.
    const duration_ms =
      job.status === "completed" || job.status === "failed"
        ? new Date(job.updated_at).getTime() - new Date(job.created_at).getTime()
        : null;
    res.json({ ...job, download_url, duration_ms });
  }),
);
