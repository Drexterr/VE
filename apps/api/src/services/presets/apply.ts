import { randomUUID } from "node:crypto";
import type { Clip } from "@reels/edl-schema";
import { getMediaAnalysis } from "../../repositories/media_analysis.js";
import { listMediaForProject } from "../../repositories/media.js";
import { getPreset } from "../../repositories/presets.js";
import { buildCaptionClips, type Word } from "../captions/build.js";
import { performOperation } from "../edl/mutate.js";
import { remapWordsToTimeline, selectHighlights, type Scene } from "../highlights/select.js";
import { DEFAULT_CAPTION_TRACK_ID, DEFAULT_VIDEO_TRACK_ID } from "../projects/create.js";

export class PresetNotFoundError extends Error {}
export class NoReadyMediaError extends Error {}

/**
 * Deterministic preset application (FR-6, no agent loop involved — Phase 1 adds that). Builds
 * an EDL from a preset's config + the project's media_analysis via the same primitive tool
 * calls the agent will use later (ADR-010): each selected scene becomes its own
 * `add_clip_to_timeline` call, each caption card its own `add_text_overlay` call — so preset
 * application is fully visible in edl_operations (ADR-005), not one opaque blob.
 *
 * Phase 0 simplification: operates on the project's first ready media item only. Building a
 * highlight reel that draws from *multiple* source clips requires deciding how to sequence and
 * balance them against each other — that's a real editorial judgment call, deliberately left to
 * the Phase 1 agent rather than guessed at here. See ROADMAP.md.
 */
export async function applyPreset(params: { projectId: string; presetId: string }): Promise<{ edlVersionId: string }> {
  const preset = await getPreset(params.presetId);
  if (!preset) throw new PresetNotFoundError(`preset not found: ${params.presetId}`);

  const media = (await listMediaForProject(params.projectId)).find((m) => m.status === "ready");
  if (!media) throw new NoReadyMediaError("project has no ready media to apply a preset to");

  const analysis = await getMediaAnalysis(media.id);
  const scenes = (analysis?.scenes as Scene[] | null) ?? [];
  const words = (analysis?.transcript as Word[] | null) ?? [];

  const targetDuration = preset.config.target_duration_sec;
  const highlightScenes: Scene[] =
    scenes.length > 0
      ? selectHighlights(scenes, words, targetDuration)
      : [{ start_sec: 0, end_sec: Math.min(media.duration_sec ?? targetDuration, targetDuration) }];

  // ADR-006 pays off here: a "transition_pack" preset is itself just data (a transition type +
  // duration), referenced by id from the pacing preset's own config — composing two presets is a
  // config lookup, not new code per combination.
  const transitionPackPresetId = preset.config.transition_pack_preset_id as string | undefined;
  const transitionPack = transitionPackPresetId ? await getPreset(transitionPackPresetId) : null;

  let lastVersionId = "";
  let cumulativeStart = 0;
  for (const [index, scene] of highlightScenes.entries()) {
    const clip: Clip = {
      id: randomUUID(),
      media_id: media.id,
      in_point_sec: scene.start_sec,
      out_point_sec: scene.end_sec,
      start_time_sec: cumulativeStart,
      effects: [],
      keyframes: [],
      // The transition renders between this clip and the one before it (compile.ts's
      // buildTransitionChain reads transitions.in), so the first clip never gets one.
      transitions:
        transitionPack && index > 0
          ? { in: { type: transitionPack.config.type as string, duration_sec: transitionPack.config.duration_sec as number } }
          : undefined,
    };
    const result = await performOperation({
      projectId: params.projectId,
      actor: "user",
      rawOperation: { tool: "add_clip_to_timeline", track_id: DEFAULT_VIDEO_TRACK_ID, clip },
      reasoning: `preset "${preset.name}": highlight scene [${scene.start_sec}s, ${scene.end_sec}s) selected for speech density${
        transitionPack && index > 0 ? `, "${transitionPack.name}" transition in` : ""
      }`,
    });
    lastVersionId = result.edlVersionId;
    cumulativeStart += scene.end_sec - scene.start_sec;
  }

  const remappedWords = remapWordsToTimeline(words, highlightScenes);
  const captionClips = buildCaptionClips(remappedWords, { stylePreset: preset.config.caption_style_preset });
  for (const clip of captionClips) {
    const result = await performOperation({
      projectId: params.projectId,
      actor: "user",
      rawOperation: { tool: "add_text_overlay", track_id: DEFAULT_CAPTION_TRACK_ID, clip },
      reasoning: `preset "${preset.name}": auto-caption from transcript`,
    });
    lastVersionId = result.edlVersionId;
  }

  return { edlVersionId: lastVersionId };
}
