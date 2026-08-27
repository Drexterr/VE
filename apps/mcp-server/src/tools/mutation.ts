import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AICutoutSettingsSchema,
  ChromaKeySettingsSchema,
  ClipSchema,
  EffectSchema,
  KeyframeSchema,
  SubjectTrackRefSchema,
  TrackSchema,
  TransitionSchema,
} from "@reels/edl-schema";
import { z } from "zod";
import type { ApiClient } from "../client.js";
import type { McpSession } from "../session.js";

const REASONING_SCHEMA = z
  .string()
  .min(1, "Reasoning is required")
  .describe("Explanation of why this edit is being made (REQUIRED for design audit trail per ADR-005)");

const PROJECT_ID_SCHEMA = z
  .string()
  .optional()
  .describe("Project ID to edit. Defaults to active project if omitted.");

export function registerMutationTools(
  server: McpServer,
  client: ApiClient,
  session: McpSession,
): void {
  // 1. add_clip_to_timeline
  server.tool(
    "add_clip_to_timeline",
    "Add a new clip from a source media file to a track at a given timeline position. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      track_id: z.string().describe("Target track ID"),
      clip: ClipSchema.describe("Clip payload with id, media_id, in_point_sec, out_point_sec, start_time_sec"),
    },
    async ({ project_id, reasoning, track_id, clip }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_clip_to_timeline", track_id, clip },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_clip_to_timeline failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 2. trim_clip
  server.tool(
    "trim_clip",
    "Change an existing clip's in/out points (trim from either end). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("The ID of the clip to trim"),
      new_in: z.number().nonnegative().describe("New source in-point in seconds"),
      new_out: z.number().positive().describe("New source out-point in seconds (must be > new_in)"),
    },
    async ({ project_id, reasoning, clip_id, new_in, new_out }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "trim_clip", clip_id, new_in, new_out },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `trim_clip failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 3. remove_clip
  server.tool(
    "remove_clip",
    "Remove a clip from the timeline entirely. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("The ID of the clip to remove"),
    },
    async ({ project_id, reasoning, clip_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "remove_clip", clip_id },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `remove_clip failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 4. move_clip
  server.tool(
    "move_clip",
    "Reposition an existing clip to a new start time on its track without altering trim points. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("The ID of the clip to move"),
      new_start_time_sec: z.number().nonnegative().describe("New timeline position in seconds"),
    },
    async ({ project_id, reasoning, clip_id, new_start_time_sec }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "move_clip", clip_id, new_start_time_sec },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `move_clip failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 5. add_transition
  server.tool(
    "add_transition",
    "Add a transition (e.g. crossfade, wipe, cut) to a clip's in or out edge. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Clip ID"),
      edge: z.enum(["in", "out"]).describe("Edge to apply the transition to"),
      transition: TransitionSchema.describe("Transition type and duration in seconds"),
    },
    async ({ project_id, reasoning, clip_id, edge, transition }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_transition", clip_id, edge, transition },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_transition failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 6. add_text_overlay
  server.tool(
    "add_text_overlay",
    "Add a styled text/title overlay clip to a text or caption track. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      track_id: z.string().describe("Target text/caption track ID"),
      clip: ClipSchema.describe("Text clip definition including text settings and timing"),
    },
    async ({ project_id, reasoning, track_id, clip }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_text_overlay", track_id, clip },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_text_overlay failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 7. update_clip_text
  server.tool(
    "update_clip_text",
    "Change an existing text/caption clip's displayed wording without modifying its timing or styling preset. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("The ID of the text clip to modify"),
      text: z.string().describe("The updated text string"),
    },
    async ({ project_id, reasoning, clip_id, text }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "update_clip_text", clip_id, text },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `update_clip_text failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 8. add_audio_track
  server.tool(
    "add_audio_track",
    "Add a music or voiceover clip to an audio track with optional volume envelope ducking. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      track_id: z.string().describe("Target audio track ID"),
      clip: ClipSchema.describe("Audio clip definition"),
    },
    async ({ project_id, reasoning, track_id, clip }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_audio_track", track_id, clip },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_audio_track failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 9. apply_color_grade
  server.tool(
    "apply_color_grade",
    "Apply a named color grading preset to a specific clip or to the whole timeline (pass clip_id: null for global). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().nullable().describe("Target clip ID, or null for project-wide global grade"),
      preset_id: z.string().describe("Preset ID from list_presets"),
    },
    async ({ project_id, reasoning, clip_id, preset_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "apply_color_grade", clip_id, preset_id },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `apply_color_grade failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 10. apply_chroma_key
  server.tool(
    "apply_chroma_key",
    "Apply traditional green/blue-screen keying with tolerance and edge feathering. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      settings: ChromaKeySettingsSchema.describe("Chroma key parameters"),
    },
    async ({ project_id, reasoning, clip_id, settings }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "apply_chroma_key", clip_id, settings },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `apply_chroma_key failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 11. apply_ai_background_removal
  server.tool(
    "apply_ai_background_removal",
    "Apply AI segmentation background removal to footage without green screen (separately credited async feature). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      settings: AICutoutSettingsSchema.describe("AI cutout parameters"),
    },
    async ({ project_id, reasoning, clip_id, settings }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "apply_ai_background_removal", clip_id, settings },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `apply_ai_background_removal failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 12. apply_speed_ramp
  server.tool(
    "apply_speed_ramp",
    "Apply a variable-speed ramp curve across a clip (e.g. slow-mo into punchy fast cut). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      curve: z.array(z.object({ time_sec: z.number(), speed: z.number().positive() })).describe("List of (time_sec, speed) breakpoints"),
    },
    async ({ project_id, reasoning, clip_id, curve }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "apply_speed_ramp", clip_id, curve },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `apply_speed_ramp failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 13. apply_effect
  server.tool(
    "apply_effect",
    "Add a visual effect to a clip: freeze_frame, blur, vignette, drop_shadow, or duotone. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      effect: EffectSchema.describe("The effect object to append"),
    },
    async ({ project_id, reasoning, clip_id, effect }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "apply_effect", clip_id, effect },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `apply_effect failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 14. add_keyframe
  server.tool(
    "add_keyframe",
    "Add an animation keyframe (position_x, position_y, scale, rotation, opacity) to a clip. (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      keyframe: KeyframeSchema.describe("Keyframe definition"),
    },
    async ({ project_id, reasoning, clip_id, keyframe }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_keyframe", clip_id, keyframe },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_keyframe failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 15. track_subject
  server.tool(
    "track_subject",
    "Lock a clip's pan/zoom to follow a detected face track from media analysis (ADR-021). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      ref: SubjectTrackRefSchema.describe("Subject track reference"),
    },
    async ({ project_id, reasoning, clip_id, ref }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "track_subject", clip_id, ref },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `track_subject failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 16. add_track
  server.tool(
    "add_track",
    "Create a new timeline track (e.g. a second 'video' track for picture-in-picture overlay layers per ADR-018). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      track_id: z.string().describe("Unique track ID"),
      kind: TrackSchema.shape.kind.describe("Track kind: 'video' | 'audio' | 'text' | 'caption'"),
    },
    async ({ project_id, reasoning, track_id, kind }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "add_track", track_id, kind },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `add_track failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );

  // 17. move_clip_to_track
  server.tool(
    "move_clip_to_track",
    "Move an existing clip onto a different track without changing its timing or trim (e.g. to create an overlay layer). (Reasoning required)",
    {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      clip_id: z.string().describe("Target clip ID"),
      track_id: z.string().describe("Target track ID"),
    },
    async ({ project_id, reasoning, clip_id, track_id }) => {
      try {
        const resolvedId = session.resolveProjectId(project_id);
        const result = await client.patchEdl(
          resolvedId,
          { tool: "move_clip_to_track", clip_id, track_id },
          reasoning,
        );
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: `move_clip_to_track failed: ${err instanceof Error ? err.message : String(err)}` }] };
      }
    },
  );
}
