import { Router } from "express";
import { asyncHandler } from "../middleware/async-handler.js";
import { requireAuth } from "../middleware/require-auth.js";
import { createMedia, getMedia, listMediaForProject, type MediaRow } from "../repositories/media.js";
import { getMediaAnalysis } from "../repositories/media_analysis.js";
import { getProject } from "../repositories/projects.js";
import { presignDownload, presignUpload } from "../services/storage.js";
import { enqueueIngestJob } from "../queue/index.js";

export const mediaRouter = Router();

// P0 preview/proxy pipeline: proxy_key/thumbnail_key are raw storage keys (the bucket is
// private — see storage.ts's own comment on why clients never get a raw key), so the client
// needs presigned URLs the same way render downloads already work (renders.ts's download_url).
async function withPreviewUrls(media: MediaRow) {
  const [proxy_url, thumbnail_url] = await Promise.all([
    media.proxy_key ? presignDownload(media.proxy_key) : Promise.resolve(null),
    media.thumbnail_key ? presignDownload(media.thumbnail_key) : Promise.resolve(null),
  ]);
  return { ...media, proxy_url, thumbnail_url };
}

mediaRouter.use(requireAuth);

// None of these routes carry :projectId as a URL param (project_id comes from the body or a
// query string instead), so requireProjectOwner (built for the :projectId-in-path shape) can't
// be mounted directly — this small helper does the same 404-then-403 check inline.
async function assertOwnsProject(projectId: unknown, userId: string, res: import("express").Response): Promise<boolean> {
  if (typeof projectId !== "string" || !projectId) {
    res.status(400).json({ error: "project_id is required" });
    return false;
  }
  const project = await getProject(projectId);
  if (!project) {
    res.status(404).json({ error: "project not found" });
    return false;
  }
  if (project.user_id !== userId) {
    res.status(403).json({ error: "forbidden" });
    return false;
  }
  return true;
}

// FR-1/FR-2: media upload is presign -> direct-to-storage PUT -> POST /media -> ingest job.
mediaRouter.post(
  "/presign",
  asyncHandler(async (req, res) => {
    const { project_id, filename } = req.body ?? {};
    if (!filename) return res.status(400).json({ error: "filename is required" });
    // Previously ungated — anyone could presign a PUT into any project's storage prefix
    // (ADR-017). Ownership is checked before a signed upload URL is ever handed out.
    if (!(await assertOwnsProject(project_id, req.userId!, res))) return;
    const { uploadUrl, key } = await presignUpload(project_id, filename);
    res.json({ upload_url: uploadUrl, media_key: key });
  }),
);

mediaRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const { project_id, media_key, duration_sec } = req.body ?? {};
    if (!media_key) return res.status(400).json({ error: "media_key is required" });
    if (!(await assertOwnsProject(project_id, req.userId!, res))) return;
    const media = await createMedia(project_id, media_key, duration_sec);
    await enqueueIngestJob({ media_id: media.id, storage_key: media.storage_key });
    res.status(201).json(media);
  }),
);

mediaRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const media = await getMedia(req.params.id);
    if (!media) return res.status(404).json({ error: "not found" });
    // media has no user_id of its own — ownership is transitive through its project.
    if (!(await assertOwnsProject(media.project_id, req.userId!, res))) return;
    res.json(await withPreviewUrls(media));
  }),
);

mediaRouter.get(
  "/:id/analysis",
  asyncHandler(async (req, res) => {
    const media = await getMedia(req.params.id);
    if (!media) return res.status(404).json({ error: "not found" });
    if (!(await assertOwnsProject(media.project_id, req.userId!, res))) return;
    const analysis = await getMediaAnalysis(req.params.id);
    if (!analysis) return res.status(404).json({ error: "analysis not found or still processing" });
    res.json(analysis);
  }),
);

mediaRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const projectId = req.query.project_id;
    if (typeof projectId !== "string") return res.status(400).json({ error: "project_id query param is required" });
    if (!(await assertOwnsProject(projectId, req.userId!, res))) return;
    const media = await listMediaForProject(projectId);
    res.json(await Promise.all(media.map(withPreviewUrls)));
  }),
);
