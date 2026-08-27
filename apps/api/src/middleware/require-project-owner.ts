import type { RequestHandler } from "express";
import { asyncHandler } from "./async-handler.js";
import { getProject } from "../repositories/projects.js";

/**
 * Loads the project named by `req.params[paramName]` and 403s unless it belongs to req.userId
 * (set by requireAuth, which must run first). 404s if the project doesn't exist at all — same
 * response either way an attacker probing for valid project ids would want to distinguish, kept
 * distinct here (404 vs 403) because both are already exposed elsewhere via legitimate 404s on
 * this API; the ownership boundary is the 403, not id-existence secrecy.
 *
 * On success, attaches the loaded row as req.project so handlers don't need a second fetch.
 */
export function requireProjectOwner(paramName = "projectId"): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    const project = await getProject(req.params[paramName]);
    if (!project) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    if (project.user_id !== req.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    req.project = project;
    next();
  });
}
