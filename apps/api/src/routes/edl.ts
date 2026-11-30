import { Router } from "express";
import { emptyEDL } from "@reels/edl-schema";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireProjectOwner } from "../middleware/require-project-owner.js";
import { getCurrentEDL } from "../repositories/edl.js";
import { AiCutoutRequestError, InsufficientCreditsError, requestAiCutout } from "../services/ai-cutout/request.js";
import { getHistory, revertToVersion, VersionNotFoundError } from "../services/edl/history.js";
import { InvalidOperationInputError, performOperation } from "../services/edl/mutate.js";

export const edlRouter = Router();

// Applied per-route, not as edlRouter.use("/:projectId", ...) — this router shares the
// "/projects" app-level mount prefix with agentRouter/aiCutoutRouter/referenceRouter (app.ts).
// A router-level `.use(path, ...)` prefix-matches broadly (e.g. "/:projectId" matches
// "/xyz/edits" too, not just this router's own "/xyz/edl" routes) and would redundantly run
// this router's ownership check for requests actually headed to those sibling routers before
// falling through — harmless here (same auth mechanism, same end result) but needless double
// DB lookups per request, and the pattern that *did* cause a real bug for media/analysis
// (ADR-017) when the sibling router used a different auth mechanism. Per-route is unambiguous.
const ownerGate = [requireAuth, requireProjectOwner("projectId")] as const;

edlRouter.get(
  "/:projectId/edl",
  ...ownerGate,
  asyncHandler(async (req, res) => {
    const current = await getCurrentEDL(req.params.projectId);
    res.json(current?.edl ?? emptyEDL());
  }),
);

// Manual edits from the timeline UI. Uses the exact same mutation path as agent edits
// (DECISIONS.md ADR-010) — there is no separate "human" code path.
edlRouter.patch(
  "/:projectId/edl",
  ...ownerGate,
  asyncHandler(async (req, res) => {
    try {
      const { operation, reasoning } = req.body ?? {};
      // `actor` is derived from HOW the caller authenticated, never from the request body — a
      // body field is caller-supplied and any authenticated user could set it to "agent" to
      // forge the audit trail (found live: a plain JWT session sending `actor: "agent"` was
      // accepted and recorded as such before this fix). The in-house agent never reaches this
      // route at all — it calls performOperation directly with "agent" hardcoded server-side
      // (loop.ts) — so every request that DOES reach this route is either a PAT-authenticated
      // MCP client or a JWT-authenticated human, and those are the only two attributions this
      // route can ever legitimately produce.
      const actor: "user" | "mcp" = req.authMethod === "pat" ? "mcp" : "user";

      if (actor === "mcp" && (!reasoning || typeof reasoning !== "string" || !reasoning.trim())) {
        return res.status(400).json({ error: "reasoning is required for MCP mutations" });
      }

      // ADR-009: this one tool has paid, async side effects a plain performOperation call
      // doesn't — routed through the same requestAiCutout wrapper the agent loop uses, so manual
      // and agent edits stay on the identical path for this tool too (ADR-010's spirit).
      if (operation?.tool === "apply_ai_background_removal") {
        const result = await requestAiCutout({
          projectId: req.params.projectId,
          clipId: operation.clip_id,
          settings: operation.settings,
          actor,
          reasoning,
        });
        return res.status(202).json(result);
      }

      const result = await performOperation({
        projectId: req.params.projectId,
        actor,
        rawOperation: operation,
        reasoning,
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
  ...ownerGate,
  asyncHandler(async (req, res) => {
    res.json(await getHistory(req.params.projectId));
  }),
);

edlRouter.post(
  "/:projectId/edl/revert",
  ...ownerGate,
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
