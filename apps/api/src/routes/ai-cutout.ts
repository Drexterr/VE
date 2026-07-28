import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { getLatestCutoutForClip, markCutoutFailed, markCutoutReady } from "../repositories/ai_cutouts.js";
import { AiCutoutRequestError, InsufficientCreditsError, requestAiCutout } from "../services/ai-cutout/request.js";

export const aiCutoutRouter = Router();

// FR-15: requests AI background removal for one clip — separate from the generic EDL PATCH
// path because this operation has paid, async side effects (ADR-008/009) a plain performOperation
// call doesn't have.
aiCutoutRouter.post(
  "/:projectId/clips/:clipId/ai-cutout",
  asyncHandler(async (req, res) => {
    try {
      const result = await requestAiCutout({
        projectId: req.params.projectId,
        clipId: req.params.clipId,
        settings: req.body?.settings ?? {},
        actor: req.body?.actor === "agent" ? "agent" : "user",
      });
      res.status(202).json(result);
    } catch (err) {
      if (err instanceof InsufficientCreditsError) return res.status(402).json({ error: err.message });
      if (err instanceof AiCutoutRequestError) return res.status(400).json({ error: err.message });
      throw err;
    }
  }),
);

aiCutoutRouter.get(
  "/:projectId/clips/:clipId/ai-cutout",
  asyncHandler(async (req, res) => {
    res.json(await getLatestCutoutForClip(req.params.clipId));
  }),
);

// Callback target for the ML sidecar's cutout consumer — mirrors routes/analysis.ts's ingest
// callback pattern (services/ml/job_queue/cutout_consumer.py).
export const cutoutCallbackRouter = Router();

cutoutCallbackRouter.post(
  "/:cutoutId/ready",
  asyncHandler(async (req, res) => {
    const { matte_key } = req.body ?? {};
    await markCutoutReady(req.params.cutoutId, matte_key);
    res.status(204).end();
  }),
);

cutoutCallbackRouter.post(
  "/:cutoutId/failed",
  asyncHandler(async (req, res) => {
    const { error_msg } = req.body ?? {};
    await markCutoutFailed(req.params.cutoutId, error_msg ?? "unknown cutout failure");
    res.status(204).end();
  }),
);
