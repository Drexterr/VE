import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { listProjects } from "../repositories/projects.js";
import { createProjectWithDefaultTimeline } from "../services/projects/create.js";

export const projectsRouter = Router();

// requireAuth is applied per-route (not as a router-wide projectsRouter.use(requireAuth))
// deliberately: this router is mounted at the same "/projects" prefix as edlRouter, agentRouter,
// aiCutoutRouter, and referenceRouter (see app.ts), and a router-wide `.use()` with no path runs
// for *every* request that reaches this router instance before route matching — including ones
// meant for those other routers, which would fall through into this router first since it's
// mounted earliest. Scoping requireAuth to each route here avoids relying on that fallthrough
// behavior being harmless (see app.ts's comment on the media/analysis routes for a case where
// the equivalent pattern genuinely broke something).
projectsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const { name } = req.body ?? {};
    if (!name) return res.status(400).json({ error: "name is required" });
    // The owning user is the authenticated caller, never a client-supplied user_id (ADR-017) —
    // previously this trusted req.body.user_id outright, so any caller could create a project
    // "owned" by an arbitrary other user id.
    const project = await createProjectWithDefaultTimeline(req.userId!, name);
    res.status(201).json(project);
  }),
);

projectsRouter.get(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const projects = await listProjects(req.userId!);
    res.json(projects);
  }),
);

projectsRouter.get(
  "/:id",
  requireAuth,
  requireProjectOwner("id"),
  asyncHandler(async (req, res) => {
    res.json(req.project);
  }),
);
