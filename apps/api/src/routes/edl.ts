import { Router } from "express";
import { emptyEDL } from "@reels/edl-schema";
import { asyncHandler } from "../middleware/async-handler.js";
import { getCurrentEDL } from "../repositories/edl.js";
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
      throw err;
    }
  }),
);
