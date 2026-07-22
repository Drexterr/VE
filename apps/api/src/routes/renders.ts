import { Router } from "express";
import { getCurrentEDL } from "../repositories/edl.js";
import { createRenderJob, getRenderJob } from "../repositories/render_jobs.js";
import { renderQueue } from "../queue/index.js";

export const rendersRouter = Router();

rendersRouter.post("/:projectId/renders", async (req, res) => {
  const current = await getCurrentEDL(req.params.projectId);
  if (!current) return res.status(409).json({ error: "project has no EDL yet — nothing to render" });

  const job = await createRenderJob(req.params.projectId, current.id, req.body?.export_settings ?? {});
  await renderQueue.add("render", { render_job_id: job.id });
  res.status(201).json(job);
});

rendersRouter.get("/renders/:id", async (req, res) => {
  const job = await getRenderJob(req.params.id);
  if (!job) return res.status(404).json({ error: "not found" });
  res.json(job);
});
