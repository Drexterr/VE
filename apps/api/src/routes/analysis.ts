import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireInternalService } from "../middleware/require-internal-service.js";
import { markMediaFailed, saveMediaAnalysis } from "../repositories/media_analysis.js";

export const analysisRouter = Router();

// requireInternalService applied per-route, not router-wide — this router shares the "/media"
// mount prefix with mediaRouter (app.ts). A blanket `.use()` here (or passed as an app.use()
// middleware arg at the mount call) would run for *every* request under "/media/*", including
// ones meant for mediaRouter, and reject them with 401 before mediaRouter's own (different)
// requireAuth ever got a chance to run — this is exactly the bug that was live here until it
// was caught by app.test.ts's route-wiring smoke tests (ADR-017). Scoping the check to each
// route's own path pattern means it only fires for requests that actually match this router's
// two-segment routes.

// Callback target for the ML sidecar (services/ml) — see ARCHITECTURE.md ingest flow.
analysisRouter.post(
  "/:mediaId/analysis",
  requireInternalService,
  asyncHandler(async (req, res) => {
    const { transcript, scenes, tags, beats, faces, duration_sec, proxy_key, thumbnail_key, waveform_peaks } = req.body ?? {};
    await saveMediaAnalysis({
      media_id: req.params.mediaId,
      transcript,
      scenes,
      tags,
      beats,
      faces,
      duration_sec,
      proxy_key,
      thumbnail_key,
      waveform_peaks,
    });
    res.status(204).end();
  }),
);

analysisRouter.post(
  "/:mediaId/failed",
  requireInternalService,
  asyncHandler(async (req, res) => {
    const { error_msg } = req.body ?? {};
    await markMediaFailed(req.params.mediaId, error_msg ?? "unknown ingest failure");
    res.status(204).end();
  }),
);
