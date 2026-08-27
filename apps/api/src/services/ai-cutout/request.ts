import { AICutoutSettingsSchema, type AICutoutSettings } from "@reels/edl-schema";
import { pool } from "../../db/pool.js";
import { type AiCutoutRow, createPendingCutout } from "../../repositories/ai_cutouts.js";
import { getCurrentEDL } from "../../repositories/edl.js";
import { getMedia } from "../../repositories/media.js";
import { getProject } from "../../repositories/projects.js";
import { enqueueCutoutJob } from "../../queue/index.js";
import { AI_CUTOUT_COST_CREDITS, debitCredits, InsufficientCreditsError } from "../credits.js";
import { performOperation, type PerformOperationResult } from "../edl/mutate.js";

export { InsufficientCreditsError };
export class AiCutoutRequestError extends Error {}

/**
 * FR-15 / ADR-009: unlike apply_chroma_key (a cheap synchronous filter, generic performOperation
 * handles it directly), AI background removal is a paid, async, ML-backed operation — it needs
 * its own request path so the credit debit and job enqueue actually happen (previously nothing
 * did: the apply_ai_background_removal *operation* existed and validated fine, but nothing ever
 * charged for it or ran the matting). The EDL mutation itself still goes through the same
 * performOperation path as every other edit (ADR-010) — this wraps it, it doesn't replace it.
 */
export async function requestAiCutout(params: {
  projectId: string;
  clipId: string;
  settings: unknown;
  reasoning?: string;
  actor: "agent" | "user" | "mcp";
}): Promise<{ edl: PerformOperationResult["edl"]; edlVersionId: string; cutout: AiCutoutRow }> {
  const parsedSettings = AICutoutSettingsSchema.safeParse(params.settings);
  if (!parsedSettings.success) throw new AiCutoutRequestError(parsedSettings.error.message);
  const settings: AICutoutSettings = parsedSettings.data;

  const project = await getProject(params.projectId);
  if (!project) throw new AiCutoutRequestError(`project not found: ${params.projectId}`);

  const current = await getCurrentEDL(params.projectId);
  const clip = current?.edl.tracks.flatMap((t) => t.clips).find((c) => c.id === params.clipId);
  if (!clip) throw new AiCutoutRequestError(`clip not found: ${params.clipId}`);
  if (!clip.media_id) throw new AiCutoutRequestError(`clip ${params.clipId} has no source media to matte`);

  const media = await getMedia(clip.media_id);
  if (!media) throw new AiCutoutRequestError(`media not found: ${clip.media_id}`);

  // Credit check/debit and the pending cutout row commit atomically (ADR-008): a cutout must
  // never be queued without a verified debit, and a debit must never happen for a cutout that
  // doesn't end up requested. Mirrors services/render/create-job.ts's identical pattern.
  const client = await pool.connect();
  let cutout: AiCutoutRow;
  try {
    await client.query("BEGIN");
    await debitCredits(client, project.user_id, AI_CUTOUT_COST_CREDITS, "ai_cutout");
    cutout = await createPendingCutout(client, { projectId: params.projectId, clipId: params.clipId, mediaId: media.id });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const applied = await performOperation({
    projectId: params.projectId,
    actor: params.actor,
    rawOperation: { tool: "apply_ai_background_removal", clip_id: params.clipId, settings },
    reasoning: params.reasoning,
  });

  await enqueueCutoutJob({
    cutout_id: cutout.id,
    storage_key: media.storage_key,
    in_point_sec: clip.in_point_sec,
    out_point_sec: clip.out_point_sec,
    background_source: settings.background_source,
    background_value: settings.background_value,
  });

  return { edl: applied.edl, edlVersionId: applied.edlVersionId, cutout };
}
