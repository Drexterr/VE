import type { ProjectRow } from "../repositories/projects.js";

// requireAuth (middleware/require-auth.ts) sets req.userId from a verified JWT.
// requireProjectOwner (middleware/require-project-owner.ts) additionally sets req.project once
// ownership is confirmed, so downstream handlers don't need a second DB round-trip.
declare global {
  namespace Express {
    interface Request {
      userId?: string;
      project?: ProjectRow;
    }
  }
}

export {};
