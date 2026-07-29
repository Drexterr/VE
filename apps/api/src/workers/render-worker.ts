import { Worker } from "bullmq";
import { Redis as IORedis } from "ioredis";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../config/index.js";
import { pool } from "../db/pool.js";
import { getLatestCutoutForClip } from "../repositories/ai_cutouts.js";
import { getMedia } from "../repositories/media.js";
import { getRenderJob, markRenderJob } from "../repositories/render_jobs.js";
import { compileEDL } from "../services/render/compile.js";
import { probeDurationSec } from "../services/render/ffprobe.js";
import { runFFmpeg } from "../services/render/ffmpeg.js";
import { downloadToFile, uploadFile } from "../services/storage.js";

// ADR-007: an independent process from the API server, horizontally scalable by running more
// copies against the same `render` queue.
const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
connection.on("error", (err) => console.error("[redis:render-worker]", err.message));

// NFR-1: "low single-digit minutes" for a 30-60s Reel. 5 minutes is a deliberately generous
// first cut of that budget — tighten once real footage/render volume gives a better number.
const NFR1_LATENCY_BUDGET_MS = 5 * 60 * 1000;

const worker = new Worker(
  "render",
  async (job) => {
    const { render_job_id } = job.data as { render_job_id: string };
    const startedAt = Date.now();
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

      // Video track clips AND additional audio tracks (add_audio_track, Phase 2 mixing/ducking)
      // both need their source media downloaded locally before compileEDL can reference them.
      const videoTrack = edl.tracks.find((t) => t.kind === "video");
      const audioTracks = edl.tracks.filter((t) => t.kind === "audio");
      const clipsNeedingMedia = [...(videoTrack?.clips ?? []), ...audioTracks.flatMap((t) => t.clips)];
      for (const clip of clipsNeedingMedia) {
        if (!clip.media_id || mediaPathByClipMediaId.has(clip.media_id)) continue;
        const media = await getMedia(clip.media_id);
        if (!media) throw new Error(`media not found: ${clip.media_id}`);
        const localPath = join(tmpDir, `${media.id}`);
        await downloadToFile(media.storage_key, localPath);
        mediaPathByClipMediaId.set(clip.media_id, localPath);
      }

      const isPreview =
        typeof renderJob.export_settings === "object" &&
        renderJob.export_settings !== null &&
        (renderJob.export_settings as { preview?: boolean }).preview === true;

      // FR-15: any clip with apply_ai_background_removal settings needs its completed matte
      // (services/ml/pipelines/matte.py's output, ADR-009) downloaded locally too — render fails
      // loudly (compileEDL throws) rather than silently rendering the un-matted original if the
      // matte isn't ready yet.
      const mattePathByClipId = new Map<string, string>();
      for (const clip of videoTrack?.clips ?? []) {
        if (!clip.ai_cutout) continue;
        const cutout = await getLatestCutoutForClip(clip.id);
        if (cutout?.status === "ready" && cutout.matte_key) {
          const localMattePath = join(tmpDir, `matte-${clip.id}.webm`);
          await downloadToFile(cutout.matte_key, localMattePath);
          mattePathByClipId.set(clip.id, localMattePath);
        }
      }

      const outputPath = join(tmpDir, "output.mp4");
      const compiled = compileEDL(
        edl,
        mediaPathByClipMediaId,
        outputPath,
        tmpDir,
        isPreview ? "preview" : "final",
        mattePathByClipId,
      );
      await runFFmpeg(compiled);

      // SRD §9: publishing needs the output's actual playback duration to validate against
      // Reels limits — probed from the real encoded file, not estimated from the EDL, since
      // transitions/speed ramps/freeze frames can all change total duration from a naive sum.
      const durationSec = await probeDurationSec(outputPath);
      // Export polish: the other half of "what am I about to download" — a real byte count off
      // the actual file, not an estimate.
      const fileSizeBytes = statSync(outputPath).size;

      const outputKey = `renders/${render_job_id}.mp4`;
      await uploadFile(outputKey, outputPath);

      await markRenderJob(render_job_id, {
        status: "completed",
        output_key: outputKey,
        duration_sec: durationSec,
        file_size_bytes: fileSizeBytes,
      });

      const elapsedMs = Date.now() - startedAt;
      const withinBudget = elapsedMs <= NFR1_LATENCY_BUDGET_MS;
      console.log(
        `[render-worker] ${render_job_id} completed in ${elapsedMs}ms (${isPreview ? "preview" : "final"})${
          withinBudget ? "" : " — EXCEEDED NFR-1 budget"
        }`,
      );
    } catch (err) {
      await markRenderJob(render_job_id, { status: "failed", error_msg: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },
  { connection, concurrency: config.renderWorkerConcurrency },
);

worker.on("failed", (job, err) => {
  console.error(`render job ${job?.id} failed:`, err);
});

console.log(`render worker started (concurrency=${config.renderWorkerConcurrency})`);
