import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { InsufficientCreditsError, runAgentEdit } from "../services/agent/loop.js";

export const agentRouter = Router();

agentRouter.post(
  "/:projectId/edits",
  // Per-route, not a router-wide `.use()` — see edl.ts's comment on why (this router shares
  // the "/projects" mount prefix with edlRouter/aiCutoutRouter/referenceRouter).
  requireAuth,
  requireProjectOwner("projectId"),
  asyncHandler(async (req, res) => {
    const { prompt, reference_profile_id } = req.body ?? {};
    if (!prompt || typeof prompt !== "string") return res.status(400).json({ error: "prompt is required" });

    try {
      const result = await runAgentEdit({
        projectId: req.params.projectId,
        userId: req.project!.user_id,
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
