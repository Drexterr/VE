import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { getProject } from "../repositories/projects.js";
import { InsufficientCreditsError, runAgentEdit } from "../services/agent/loop.js";

export const agentRouter = Router();

agentRouter.post(
  "/:projectId/edits",
  asyncHandler(async (req, res) => {
    const project = await getProject(req.params.projectId);
    if (!project) return res.status(404).json({ error: "project not found" });

    const { prompt, reference_profile_id } = req.body ?? {};
    if (!prompt || typeof prompt !== "string") return res.status(400).json({ error: "prompt is required" });

    try {
      const result = await runAgentEdit({
        projectId: req.params.projectId,
        userId: project.user_id,
        prompt,
        referenceProfileId: typeof reference_profile_id === "string" ? reference_profile_id : undefined,
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof InsufficientCreditsError) return res.status(402).json({ error: err.message });
      throw err;
    }
  }),
);
