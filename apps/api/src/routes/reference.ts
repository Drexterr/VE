import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { listReferenceProfilesForProject } from "../repositories/reference_profiles.js";
import { analyzeReferenceUrl, ReferenceAnalysisError } from "../services/reference/analyze.js";

export const referenceRouter = Router();

// Per-route, not a router-wide `.use()` — see edl.ts's comment on why (this router shares the
// "/projects" mount prefix with edlRouter/agentRouter/aiCutoutRouter).
const ownerGate = [requireAuth, requireProjectOwner("projectId")] as const;

// Phase 3: synchronous, like the agent loop (ARCHITECTURE.md's reasoning — the user pasted a
// link and is waiting to see what happens), not queued — a reference clip's analysis
// (scene+beat detection only, no ASR) is short-form by definition and fast.
referenceRouter.post(
  "/:projectId/reference-profiles",
  ...ownerGate,
  asyncHandler(async (req, res) => {
    const { url } = req.body ?? {};
    if (typeof url !== "string" || !url) return res.status(400).json({ error: "url is required" });

    try {
      const profile = await analyzeReferenceUrl({ projectId: req.params.projectId, sourceUrl: url });
      res.status(201).json(profile);
    } catch (err) {
      if (err instanceof ReferenceAnalysisError) return res.status(422).json({ error: err.message });
      throw err;
    }
  }),
);

referenceRouter.get(
  "/:projectId/reference-profiles",
  ...ownerGate,
  asyncHandler(async (req, res) => {
    res.json(await listReferenceProfilesForProject(req.params.projectId));
  }),
);
