import { Worker } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../config/index.js";
import { pool } from "../db/pool.js";
import { getMedia } from "../repositories/media.js";
import { getRenderJob, markRenderJob } from "../repositories/render_jobs.js";
import { compileEDL } from "../services/render/compile.js";
import { runFFmpeg } from "../services/render/ffmpeg.js";
import { downloadToFile, uploadFile } from "../services/storage.js";

// ADR-007: an independent process from the API server, horizontally scalable by running more
// copies against the same `render` queue.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
connection.on("error", (err) => console.error("[redis:render-worker]", err.message));

const worker = new Worker(
  "render",
  async (job) => {
    const { render_job_id } = job.data as { render_job_id: string };
    const renderJob = await getRenderJob(render_job_id);
    if (!renderJob) throw new Error(`render job not found: ${render_job_id}`);

    await markRenderJob(render_job_id, { status: "processing" });

    try {
      const { rows } = await pool.query<{ edl: import("@reels/edl-schema").EDL }>(
        "SELECT edl FROM edl_versions WHERE id = $1",
        [renderJob.edl_version_id],
      );
      const edl = rows[0].edl;

      const tmpDir = mkdtempSync(join(tmpdir(), "reels-render-"));
      const mediaPathByClipMediaId = new Map<string, string>();

      const videoTrack = edl.tracks.find((t) => t.kind === "video");
      for (const clip of videoTrack?.clips ?? []) {
        if (!clip.media_id || mediaPathByClipMediaId.has(clip.media_id)) continue;
        const media = await getMedia(clip.media_id);
        if (!media) throw new Error(`media not found: ${clip.media_id}`);
        const localPath = join(tmpDir, `${media.id}`);
        await downloadToFile(media.storage_key, localPath);
        mediaPathByClipMediaId.set(clip.media_id, localPath);
      }

      const outputPath = join(tmpDir, "output.mp4");
      const compiled = compileEDL(edl, mediaPathByClipMediaId, outputPath, tmpDir);
      await runFFmpeg(compiled);

      const outputKey = `renders/${render_job_id}.mp4`;
      await uploadFile(outputKey, outputPath);

      await markRenderJob(render_job_id, { status: "completed", output_key: outputKey });
    } catch (err) {
      await markRenderJob(render_job_id, { status: "failed", error_msg: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },
  { connection },
);

worker.on("failed", (job, err) => {
  console.error(`render job ${job?.id} failed:`, err);
});

console.log("render worker started");
