import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireInternalService } from "../middleware/require-internal-service.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { getLatestCutoutForClip, markCutoutFailed, markCutoutReady } from "../repositories/ai_cutouts.js";
import { AiCutoutRequestError, InsufficientCreditsError, requestAiCutout } from "../services/ai-cutout/request.js";

export const aiCutoutRouter = Router();

// Per-route, not a router-wide `.use()` — see edl.ts's comment on why (this router shares the
// "/projects" mount prefix with edlRouter/agentRouter/referenceRouter).
const ownerGate = [requireAuth, requireProjectOwner("projectId")] as const;

// FR-15: requests AI background removal for one clip — separate from the generic EDL PATCH
// path because this operation has paid, async side effects (ADR-008/009) a plain performOperation
// call doesn't have.
aiCutoutRouter.post(
  "/:projectId/clips/:clipId/ai-cutout",
  ...ownerGate,
  asyncHandler(async (req, res) => {
    try {
      // Same fix as edl.ts's PATCH route: `actor` must come from how the caller authenticated,
      // never a request body field — a JWT-authenticated user could otherwise set actor="agent"
      // and have it recorded as such in the audit trail. The in-house agent never calls this
      // HTTP route (loop.ts calls requestAiCutout directly, in-process, with "agent" hardcoded),
      // so a "user" or "mcp" derivation covers every legitimate caller of this route.
      const result = await requestAiCutout({
        projectId: req.params.projectId,
        clipId: req.params.clipId,
        settings: req.body?.settings ?? {},
        actor: req.authMethod === "pat" ? "mcp" : "user",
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
  ...ownerGate,
  asyncHandler(async (req, res) => {
    res.json(await getLatestCutoutForClip(req.params.clipId));
  }),
);

// Callback target for the ML sidecar's cutout consumer — mirrors routes/analysis.ts's ingest
// callback pattern (services/ml/job_queue/cutout_consumer.py).
export const cutoutCallbackRouter = Router();

// Per-route, not router-wide — mounted at its own "/internal/cutouts" prefix today (nothing
// else shares it, unlike "/media"), but scoping it here rather than at the app.use() mount call
// means it stays correct even if that ever changes. See analysisRouter's comment for the
// concrete bug this pattern avoids.
cutoutCallbackRouter.post(
  "/:cutoutId/ready",
  requireInternalService,
  asyncHandler(async (req, res) => {
    const { matte_key } = req.body ?? {};
    await markCutoutReady(req.params.cutoutId, matte_key);
    res.status(204).end();
  }),
);

cutoutCallbackRouter.post(
  "/:cutoutId/failed",
  requireInternalService,
  asyncHandler(async (req, res) => {
    const { error_msg } = req.body ?? {};
    await markCutoutFailed(req.params.cutoutId, error_msg ?? "unknown cutout failure");
    res.status(204).end();
  }),
);
