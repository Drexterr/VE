import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pool } from "../db/pool.js";
import { getLatestCutoutForClip } from "../repositories/ai_cutouts.js";
import { getMedia } from "../repositories/media.js";
import { getMediaAnalysis } from "../repositories/media_analysis.js";
import { getRenderJob, isCancelRequested, markRenderJob, updateRenderProgress } from "../repositories/render_jobs.js";
import { finalizeRenderJob } from "../services/render/lifecycle.js";
import { compileEDL } from "../services/render/compile.js";
import { probeDimensions, probeDurationSec } from "../services/render/ffprobe.js";
import { runFFmpeg } from "../services/render/ffmpeg.js";
import type { FaceTrack } from "../services/render/subject-track.js";
import { downloadToFile, uploadFile } from "../services/storage.js";
import { isFinalAttempt } from "./attempt-policy.js";
import { clipsNeedingMediaDownload, clipsWithAiCutout, clipsWithSubjectTrack } from "./render-worker-media.js";

// NFR-1: "low single-digit minutes" for a 30-60s Reel. 5 minutes is a deliberately generous
// first cut of that budget — tighten once real footage/render volume gives a better number.
const NFR1_LATENCY_BUDGET_MS = 5 * 60 * 1000;

// ADR-024: how often the worker polls render_jobs.cancel_requested while ffmpeg is running —
// the one step long enough that "check once at the top" would leave cancellation feeling broken
// for a multi-minute encode.
const CANCEL_POLL_INTERVAL_MS = 2000;

/**
 * The narrow slice of a BullMQ Job this processor actually needs — deliberately structural
 * (not `import type { Job } from "bullmq"`) so scripts/verify-render-lifecycle.ts can drive the
 * exact same code path with a fabricated job object, no real Redis/BullMQ Worker required to
 * exercise cancellation/retry/refund end-to-end. A real bullmq.Job satisfies this shape too.
 */
export type RenderJobLike = {
  data: { render_job_id: string };
  attemptsMade: number;
  opts: { attempts?: number };
};

/**
 * A single stage-based progress model, not true byte/frame-level ffmpeg progress — deliberately
 * scoped down (see DECISIONS.md ADR-024's "Not done" section): parsing ffmpeg's own `-progress`
 * output against total duration across every filter-graph shape compile.ts can produce is a
 * bigger, riskier lift than a UI progress bar needs to justify right now. These are coarse but
 * real — each one is written the moment that stage of work actually starts.
 */
async function reportStage(renderJobId: string, stage: string, progress: number): Promise<void> {
  await updateRenderProgress(renderJobId, stage, progress);
}

/**
 * Pulled out of render-worker.ts (same reasoning as render-worker-media.ts's extraction) so the
 * actual render logic — including all of ADR-024's cancellation checkpoints and terminal-attempt
 * handling — can run and be tested without a live BullMQ Worker/Redis consumer loop around it.
 */
export async function processRenderJob(job: RenderJobLike): Promise<void> {
  const { render_job_id } = job.data;
  const startedAt = Date.now();
  const renderJob = await getRenderJob(render_job_id);
  if (!renderJob) throw new Error(`render job not found: ${render_job_id}`);

  // Cancelled while still queued, never picked up by a worker until now — finalize immediately
  // without doing a single byte of work.
  if (renderJob.cancel_requested) {
    await finalizeRenderJob(render_job_id, "cancelled", null);
    return;
  }

  await markRenderJob(render_job_id, { status: "processing" });

  try {
    if (await isCancelRequested(render_job_id)) {
      await finalizeRenderJob(render_job_id, "cancelled", null);
      return;
    }

    const { rows } = await pool.query<{ edl: import("@reels/edl-schema").EDL }>(
      "SELECT edl FROM edl_versions WHERE id = $1",
      [renderJob.edl_version_id],
    );
    const edl = rows[0].edl;

    const tmpDir = mkdtempSync(join(tmpdir(), "reels-render-"));
    const mediaPathByClipMediaId = new Map<string, string>();

    for (const clip of clipsNeedingMediaDownload(edl)) {
      if (!clip.media_id || mediaPathByClipMediaId.has(clip.media_id)) continue;
      const media = await getMedia(clip.media_id);
      if (!media) throw new Error(`media not found: ${clip.media_id}`);
      const localPath = join(tmpDir, `${media.id}`);
      await downloadToFile(media.storage_key, localPath);
      mediaPathByClipMediaId.set(clip.media_id, localPath);
    }
    await reportStage(render_job_id, "downloading_media", 15);

    if (await isCancelRequested(render_job_id)) {
      await finalizeRenderJob(render_job_id, "cancelled", null);
      return;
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
    for (const clip of clipsWithAiCutout(edl)) {
      const cutout = await getLatestCutoutForClip(clip.id);
      if (cutout?.status === "ready" && cutout.matte_key) {
        const localMattePath = join(tmpDir, `matte-${clip.id}.webm`);
        await downloadToFile(cutout.matte_key, localMattePath);
        mattePathByClipId.set(clip.id, localMattePath);
      }
    }

    // FR-13 / ADR-021: track_subject needs the source media's real pixel dimensions (to compute
    // pixel-accurate pan/zoom keyframes from the face track's normalized bboxes) and the
    // project's face-track data — resolved here, before the pure compileEDL call, same
    // "external I/O happens in the worker, not the compiler" pattern the matte resolution above
    // already follows.
    const mediaDimensionsByMediaId = new Map<string, { width: number; height: number }>();
    const facesByMediaId = new Map<string, FaceTrack[]>();
    for (const clip of clipsWithSubjectTrack(edl)) {
      if (!clip.media_id) continue;
      if (!mediaDimensionsByMediaId.has(clip.media_id)) {
        const path = mediaPathByClipMediaId.get(clip.media_id);
        if (path) mediaDimensionsByMediaId.set(clip.media_id, await probeDimensions(path));
      }
      if (!facesByMediaId.has(clip.media_id)) {
        const analysis = await getMediaAnalysis(clip.media_id);
        facesByMediaId.set(clip.media_id, (analysis?.faces as FaceTrack[] | null) ?? []);
      }
    }
    await reportStage(render_job_id, "preparing", 35);

    if (await isCancelRequested(render_job_id)) {
      await finalizeRenderJob(render_job_id, "cancelled", null);
      return;
    }

    const outputPath = join(tmpDir, "output.mp4");
    const compiled = compileEDL(
      edl,
      mediaPathByClipMediaId,
      outputPath,
      tmpDir,
      isPreview ? "preview" : "final",
      mattePathByClipId,
      mediaDimensionsByMediaId,
      facesByMediaId,
    );
    await reportStage(render_job_id, "encoding", 45);

    // The one step long enough to need in-flight cancellation rather than a checkpoint at its
    // edges: an abort mid-encode kills the real ffmpeg child process (ffmpeg.ts's `signal`), not
    // just "stop checking after this point."
    let cancelledDuringEncode = false;
    const abortController = new AbortController();
    const cancelPoll = setInterval(() => {
      isCancelRequested(render_job_id)
        .then((cancelled) => {
          if (cancelled) {
            cancelledDuringEncode = true;
            abortController.abort();
          }
        })
        .catch(() => {}); // a transient DB blip here just means one missed poll, not a crash
    }, CANCEL_POLL_INTERVAL_MS);
    try {
      await runFFmpeg(compiled, abortController.signal);
    } catch (err) {
      if (!cancelledDuringEncode) throw err; // a genuine ffmpeg failure — let the outer catch handle retry/terminal logic
    } finally {
      clearInterval(cancelPoll);
    }
    if (cancelledDuringEncode) {
      await finalizeRenderJob(render_job_id, "cancelled", null);
      return;
    }

    await reportStage(render_job_id, "uploading", 90);

    // SRD §9: publishing needs the output's actual playback duration to validate against Reels
    // limits — probed from the real encoded file, not estimated from the EDL, since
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
      progress: 100,
    });

    const elapsedMs = Date.now() - startedAt;
    const withinBudget = elapsedMs <= NFR1_LATENCY_BUDGET_MS;
    console.log(
      `[render-worker] ${render_job_id} completed in ${elapsedMs}ms (${isPreview ? "preview" : "final"})${
        withinBudget ? "" : " — EXCEEDED NFR-1 budget"
      }`,
    );
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    // ADR-024: credits were debited once, at job-creation time — not per attempt — so letting
    // BullMQ silently retry a non-final attempt can never double-charge. Only the LAST attempt
    // writes a terminal `failed` status and refunds; every earlier attempt just re-throws so
    // BullMQ's own backoff schedules the next try, and the job stays showing "processing" to the
    // user in the meantime (an honest reflection of "still being worked on," not stuck).
    if (!isFinalAttempt(job.attemptsMade, job.opts.attempts)) {
      console.warn(`[render-worker] ${render_job_id} attempt ${job.attemptsMade} failed, will retry:`, errorMsg);
      throw err;
    }
    await finalizeRenderJob(render_job_id, "failed", errorMsg);
    throw err;
  }
}
