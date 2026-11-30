import type { ProjectRow } from "../repositories/projects.js";

// requireAuth (middleware/require-auth.ts) sets req.userId from a verified JWT or PAT, and
// req.authMethod to which one it was — the ONLY trustworthy signal for deriving an EDL
// mutation's `actor` (edl.ts, ai-cutout/request.ts): a request body field is caller-supplied and
// must never be trusted for attribution (found live — see DECISIONS.md ADR-027's addendum).
// requireProjectOwner (middleware/require-project-owner.ts) additionally sets req.project once
// ownership is confirmed, so downstream handlers don't need a second DB round-trip.
declare global {
  namespace Express {
    interface Request {
      userId?: string;
      authMethod?: "jwt" | "pat";
      project?: ProjectRow;
    }
  }
}

export {};
