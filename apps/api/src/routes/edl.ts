import { Router } from "express";
import { emptyEDL } from "@reels/edl-schema";
import { asyncHandler } from "../middleware/async-handler.js";
import { getCurrentEDL } from "../repositories/edl.js";
import { AiCutoutRequestError, InsufficientCreditsError, requestAiCutout } from "../services/ai-cutout/request.js";
import { getHistory, revertToVersion, VersionNotFoundError } from "../services/edl/history.js";
import { InvalidOperationInputError, performOperation } from "../services/edl/mutate.js";

export const edlRouter = Router();

edlRouter.get(
  "/:projectId/edl",
  asyncHandler(async (req, res) => {
    const current = await getCurrentEDL(req.params.projectId);
    res.json(current?.edl ?? emptyEDL());
  }),
);

// Manual edits from the timeline UI. Uses the exact same mutation path as agent edits
// (DECISIONS.md ADR-010) — there is no separate "human" code path.
edlRouter.patch(
  "/:projectId/edl",
  asyncHandler(async (req, res) => {
    try {
      const { operation } = req.body ?? {};

      // ADR-009: this one tool has paid, async side effects a plain performOperation call
      // doesn't — routed through the same requestAiCutout wrapper the agent loop uses, so manual
      // and agent edits stay on the identical path for this tool too (ADR-010's spirit).
      if (operation?.tool === "apply_ai_background_removal") {
        const result = await requestAiCutout({
          projectId: req.params.projectId,
          clipId: operation.clip_id,
          settings: operation.settings,
          actor: "user",
        });
        return res.status(202).json(result);
      }

      const result = await performOperation({
        projectId: req.params.projectId,
        actor: "user",
        rawOperation: operation,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof InvalidOperationInputError) {
        return res.status(400).json({ error: "invalid operation", details: err.message });
      }
      if (err instanceof InsufficientCreditsError) return res.status(402).json({ error: err.message });
      if (err instanceof AiCutoutRequestError) return res.status(400).json({ error: err.message });
      throw err;
    }
  }),
);

// FR-10: undo/redo. History lists every immutable version; revert just repoints
// current_edl_version_id (ARCHITECTURE.md's "The EDL") — no new mutation is created.
edlRouter.get(
  "/:projectId/edl/history",
  asyncHandler(async (req, res) => {
    res.json(await getHistory(req.params.projectId));
  }),
);

edlRouter.post(
  "/:projectId/edl/revert",
  asyncHandler(async (req, res) => {
    const { edl_version_id } = req.body ?? {};
    if (!edl_version_id) return res.status(400).json({ error: "edl_version_id is required" });

    try {
      const edl = await revertToVersion(req.params.projectId, edl_version_id);
      res.json({ edl });
    } catch (err) {
      if (err instanceof VersionNotFoundError) return res.status(404).json({ error: err.message });
      throw err;
    }
  }),
);
