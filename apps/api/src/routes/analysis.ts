import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { markMediaFailed, saveMediaAnalysis } from "../repositories/media_analysis.js";

export const analysisRouter = Router();

// Callback target for the ML sidecar (services/ml) — see ARCHITECTURE.md ingest flow.
analysisRouter.post(
  "/:mediaId/analysis",
  asyncHandler(async (req, res) => {
    const { transcript, scenes, tags, beats, faces, duration_sec } = req.body ?? {};
    await saveMediaAnalysis({ media_id: req.params.mediaId, transcript, scenes, tags, beats, faces, duration_sec });
    res.status(204).end();
  }),
);

analysisRouter.post(
  "/:mediaId/failed",
  asyncHandler(async (req, res) => {
    const { error_msg } = req.body ?? {};
    await markMediaFailed(req.params.mediaId, error_msg ?? "unknown ingest failure");
    res.status(204).end();
  }),
);
