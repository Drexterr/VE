import { OperationSchema } from "@reels/edl-schema";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { AnyZodObject } from "zod";

/**
 * The agent's tool set is generated directly from @reels/edl-schema's OperationSchema — the
 * same discriminated union apps/api/src/services/edl/mutate.ts validates every operation
 * against, agent or manual (ADR-010). One source of truth: a new field on a Clip, or a new
 * operation variant, shows up here automatically instead of needing a hand-maintained parallel
 * JSON Schema that can drift out of sync with what performOperation actually accepts.
 */

// SRD §7's tool descriptions, keyed by operation name — zod-to-json-schema has no way to know
// what to say about a field beyond its shape, so descriptions live here instead.
const TOOL_DESCRIPTIONS: Record<string, string> = {
  add_clip_to_timeline: "Add a new clip from a source media file to a track at a given timeline position.",
  trim_clip: "Change an existing clip's in/out points (trim from either end).",
  remove_clip: "Remove a clip from the timeline entirely.",
  move_clip: "Reposition an existing clip to a new start time on its track, without changing its trim (in/out) points.",
  add_transition: "Add a transition (e.g. crossfade, cut, wipe) to a clip's in or out edge.",
  add_text_overlay: "Add a text/title overlay clip to a text or caption track.",
  add_audio_track: "Add a music/audio clip to an audio track, with an optional volume envelope (e.g. for ducking under dialogue).",
  apply_color_grade: "Apply a named color grade preset to a clip, or to the whole project if clip_id is null.",
  apply_chroma_key: "Apply traditional green/blue-screen keying to a clip, with tolerance and edge feathering.",
  apply_ai_background_removal:
    "Apply AI-based background removal (segmentation) to a clip that has no literal green screen. This is a separately-costed operation from apply_chroma_key — only use it when the user's footage genuinely has no keyable background.",
  apply_speed_ramp: "Apply a variable-speed ramp to a clip (e.g. slow-mo into a fast punch-in).",
  apply_effect:
    "Add a visual effect to a clip: freeze_frame (hold a moment), blur, vignette, split_screen, drop_shadow (text/caption clips only), or duotone (two-color grade). For a color grade preset by name, use apply_color_grade instead; for chroma key, use apply_chroma_key.",
  add_keyframe: "Add a single animation keyframe (position/scale/rotation/opacity) to a clip at a given time.",
  track_subject: "Lock a clip's zoom/crop target to a previously detected face or object track so it follows the subject.",
  add_track:
    "Create a new empty track. A second 'video' track is how to build picture-in-picture or a layered overlay: clips on it are composited on top of the base video track at their own timing, positioned/scaled via keyframes.",
  move_clip_to_track:
    "Move an existing clip onto a different track without changing its timing or trim. Use this to send a clip to a new 'video' track (from add_track) to make it an overlay layer instead of part of the main sequence.",
  update_clip_text: "Change an existing text/caption clip's displayed text without touching its timing, position, or style. Use add_text_overlay to create a new one instead.",
};

export type AgentTool = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

export const AGENT_TOOLS: AgentTool[] = OperationSchema.options.map((schemaOption) => {
  // TS can't unify .omit()'s per-member overloads across a discriminated union; every option
  // is a ZodObject with a literal "tool" field, so this is a widening, not an unsafe cast.
  const schema = schemaOption as unknown as AnyZodObject;
  const toolName = (schema.shape.tool as { value: string }).value;
  const inputSchemaShape = schema.omit({ tool: true });
  return {
    name: toolName,
    description: TOOL_DESCRIPTIONS[toolName] ?? `EDL operation: ${toolName}`,
    input_schema: zodToJsonSchema(inputSchemaShape, { $refStrategy: "none", target: "openApi3" }) as Record<
      string,
      unknown
    >,
  };
});

/** Reconstructs a raw Operation candidate from a tool-call name + its input, for OperationSchema validation. */
export function toRawOperation(toolName: string, input: unknown): unknown {
  return { tool: toolName, ...(typeof input === "object" && input !== null ? input : {}) };
}
