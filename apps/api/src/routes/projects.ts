import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { getProject } from "../repositories/projects.js";
import { createProjectWithDefaultTimeline } from "../services/projects/create.js";

export const projectsRouter = Router();

projectsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const { user_id, name } = req.body ?? {};
    if (!user_id || !name) return res.status(400).json({ error: "user_id and name are required" });
    const project = await createProjectWithDefaultTimeline(user_id, name);
    res.status(201).json(project);
  }),
);

projectsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const project = await getProject(req.params.id);
    if (!project) return res.status(404).json({ error: "not found" });
    res.json(project);
  }),
);
