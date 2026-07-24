import { Router } from "express";
import { listPresets } from "../repositories/presets.js";
import { applyPreset, NoReadyMediaError, PresetNotFoundError } from "../services/presets/apply.js";

export const presetsRouter = Router();

presetsRouter.get("/", async (_req, res) => {
  res.json(await listPresets());
});

presetsRouter.post("/:presetId/apply", async (req, res) => {
  const { project_id } = req.body ?? {};
  if (!project_id) return res.status(400).json({ error: "project_id is required" });

  try {
    const result = await applyPreset({ projectId: project_id, presetId: req.params.presetId });
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof PresetNotFoundError) return res.status(404).json({ error: err.message });
    if (err instanceof NoReadyMediaError) return res.status(409).json({ error: err.message });
    throw err;
  }
});
