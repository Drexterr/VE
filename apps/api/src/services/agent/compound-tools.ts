import { getCurrentEDL } from "../../repositories/edl.js";
import { getMediaAnalysis } from "../../repositories/media_analysis.js";
import { buildCaptionClips, type Word } from "../captions/build.js";
import { performOperation, type PerformOperationResult } from "../edl/mutate.js";
import type { AgentTool } from "./tools.js";

/**
 * Some agent capabilities can't be pure EDL operations (ADR-001's applyOperation is
 * deliberately DB-free) because they need to read analyzed footage data — a transcript, a beat
 * grid — that only exists in Postgres. These "compound" tools are hand-defined (not
 * auto-generated like tools.ts's AGENT_TOOLS, per ADR-014) and, when called, expand into a
 * sequence of ordinary primitive operations, each applied through the same performOperation
 * path as everything else (ADR-010) — so the *result* is indistinguishable from a human (or a
 * primitive-tool agent call) having done the same thing by hand, one clip at a time.
 */

export const COMPOUND_AGENT_TOOLS: AgentTool[] = [
  {
    name: "add_caption_track",
    description:
      "Auto-generate a styled caption track from a source clip's transcript (word-level, grouped into pop-on caption cards). Requires the clip's media to have been ingested and transcribed already.",
    input_schema: {
      type: "object",
      properties: {
        track_id: { type: "string", description: "The caption track to add generated caption clips to." },
        media_id: { type: "string", description: "The source media whose transcript to caption." },
        style_preset: { type: "string", description: "Caption style, e.g. 'bold_pop_on' or 'karaoke'." },
      },
      required: ["track_id", "media_id", "style_preset"],
    },
  },
  {
    name: "sync_cuts_to_beat",
    description:
      "Snap every clip currently on a track to the nearest detected beat of a source audio's tempo. Requires the audio media to have been ingested and beat-detected already.",
    input_schema: {
      type: "object",
      properties: {
        track_id: { type: "string", description: "The track whose clips should be repositioned onto the beat grid." },
        media_id: { type: "string", description: "The source audio media whose detected beat grid to sync to." },
      },
      required: ["track_id", "media_id"],
    },
  },
];

export class CompoundToolError extends Error {}

/** Finds the closest beat time to a given position — pure, so it's cheap to test exhaustively. */
export function snapToNearestBeat(timeSec: number, beatTimesSec: number[]): number {
  if (beatTimesSec.length === 0) return timeSec;
  return beatTimesSec.reduce((closest, beat) =>
    Math.abs(beat - timeSec) < Math.abs(closest - timeSec) ? beat : closest,
  );
}

async function expandAddCaptionTrack(
  projectId: string,
  input: { track_id: string; media_id: string; style_preset: string },
  reasoning: string | undefined,
  actor: "agent" | "mcp" = "agent",
): Promise<PerformOperationResult[]> {
  const analysis = await getMediaAnalysis(input.media_id);
  const words = (analysis?.transcript as Word[] | null) ?? [];
  if (words.length === 0) {
    throw new CompoundToolError(`media ${input.media_id} has no transcript to caption`);
  }

  const clips = buildCaptionClips(words, { stylePreset: input.style_preset });
  const results: PerformOperationResult[] = [];
  for (const clip of clips) {
    results.push(
      await performOperation({
        projectId,
        actor,
        rawOperation: { tool: "add_text_overlay", track_id: input.track_id, clip },
        reasoning,
      }),
    );
  }
  return results;
}

async function expandSyncCutsToBeat(
  projectId: string,
  input: { track_id: string; media_id: string },
  reasoning: string | undefined,
  actor: "agent" | "mcp" = "agent",
): Promise<PerformOperationResult[]> {
  const analysis = await getMediaAnalysis(input.media_id);
  const beats = (analysis?.beats as { beat_times_sec: number[] } | null)?.beat_times_sec ?? [];
  if (beats.length === 0) {
    throw new CompoundToolError(`media ${input.media_id} has no detected beat grid`);
  }

  const current = await getCurrentEDL(projectId);
  const track = current?.edl.tracks.find((t) => t.id === input.track_id);
  if (!track) throw new CompoundToolError(`track not found: ${input.track_id}`);

  const results: PerformOperationResult[] = [];
  for (const clip of track.clips) {
    const snapped = snapToNearestBeat(clip.start_time_sec, beats);
    if (snapped === clip.start_time_sec) continue; // already on-beat, no-op
    results.push(
      await performOperation({
        projectId,
        actor,
        rawOperation: { tool: "move_clip", clip_id: clip.id, new_start_time_sec: snapped },
        reasoning,
      }),
    );
  }
  return results;
}

export function isCompoundTool(toolName: string): boolean {
  return COMPOUND_AGENT_TOOLS.some((t) => t.name === toolName);
}

/** Dispatches a compound tool call to its expansion, returning every primitive operation it produced. */
export async function expandCompoundTool(
  projectId: string,
  toolName: string,
  input: unknown,
  reasoning: string | undefined,
  actor: "agent" | "mcp" = "agent",
): Promise<PerformOperationResult[]> {
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;

  if (toolName === "add_caption_track") {
    if (typeof args.track_id !== "string" || typeof args.media_id !== "string" || typeof args.style_preset !== "string") {
      throw new CompoundToolError("add_caption_track requires track_id, media_id, style_preset");
    }
    return expandAddCaptionTrack(
      projectId,
      { track_id: args.track_id, media_id: args.media_id, style_preset: args.style_preset },
      reasoning,
      actor,
    );
  }

  if (toolName === "sync_cuts_to_beat") {
    if (typeof args.track_id !== "string" || typeof args.media_id !== "string") {
      throw new CompoundToolError("sync_cuts_to_beat requires track_id, media_id");
    }
    return expandSyncCutsToBeat(projectId, { track_id: args.track_id, media_id: args.media_id }, reasoning, actor);
  }

  throw new CompoundToolError(`unknown compound tool: ${toolName}`);
}
