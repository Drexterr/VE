import { Router } from "express";
import { createMedia, getMedia, listMediaForProject } from "../repositories/media.js";
import { presignUpload } from "../services/storage.js";
import { enqueueIngestJob } from "../queue/index.js";

export const mediaRouter = Router();

// FR-1/FR-2: media upload is presign -> direct-to-storage PUT -> POST /media -> ingest job.
mediaRouter.post("/presign", async (req, res) => {
  const { project_id, filename } = req.body ?? {};
  if (!project_id || !filename) return res.status(400).json({ error: "project_id and filename are required" });
  const { uploadUrl, key } = await presignUpload(project_id, filename);
  res.json({ upload_url: uploadUrl, media_key: key });
});

mediaRouter.post("/", async (req, res) => {
  const { project_id, media_key, duration_sec } = req.body ?? {};
  if (!project_id || !media_key) return res.status(400).json({ error: "project_id and media_key are required" });
  const media = await createMedia(project_id, media_key, duration_sec);
  await enqueueIngestJob({ media_id: media.id, storage_key: media.storage_key });
  res.status(201).json(media);
});

mediaRouter.get("/:id", async (req, res) => {
  const media = await getMedia(req.params.id);
  if (!media) return res.status(404).json({ error: "not found" });
  res.json(media);
});

mediaRouter.get("/", async (req, res) => {
  const projectId = req.query.project_id;
  if (typeof projectId !== "string") return res.status(400).json({ error: "project_id query param is required" });
  res.json(await listMediaForProject(projectId));
});
