import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { OperationSchema } from "@reels/edl-schema";
import { z, type AnyZodObject, type ZodRawShape } from "zod";
import type { ApiClient } from "../client.js";
import type { McpSession } from "../session.js";

/**
 * Every mutating MCP tool's validation shape is generated directly from `OperationSchema` — the
 * same discriminated union `performOperation` validates every operation against, agent, manual,
 * or MCP (ADR-001/010) — rather than hand-written per tool. This mirrors apps/api's
 * `services/agent/tools.ts` (`AGENT_TOOLS`) exactly, just adapted to the shape the MCP SDK's
 * `server.tool()` wants (a raw `{field: ZodType}` object, not a JSON-Schema document): a new
 * operation variant, or a changed field on an existing one, shows up here automatically. The
 * first version of this file hand-duplicated all 17 schemas and had already drifted from the
 * real ones (`apply_effect`'s description omitted the real `split_screen`/`lut` variants) —
 * exactly the class of bug generating from the source of truth makes structurally impossible.
 */

const REASONING_SCHEMA = z
  .string()
  .min(1, "Reasoning is required")
  .describe("Explanation of why this edit is being made (REQUIRED for the audit trail per ADR-005)");

const PROJECT_ID_SCHEMA = z
  .string()
  .optional()
  .describe("Project ID to edit. Defaults to the active project if omitted.");

// Human-readable guidance text — kept separate from the validation shape above on purpose. This
// is descriptive copy for whichever model is calling the tool, not something correctness depends
// on; a slightly different wording from apps/api's own TOOL_DESCRIPTIONS for the same operation
// (a different downstream audience — an MCP client vs. Claude's native tool-calling) is fine.
// The validation *shape* is what must never drift, and that part is generated above.
const TOOL_DESCRIPTIONS: Record<string, string> = {
  add_clip_to_timeline: "Add a new clip from a source media file to a track at a given timeline position.",
  trim_clip: "Change an existing clip's in/out points (trim from either end).",
  remove_clip: "Remove a clip from the timeline entirely.",
  move_clip: "Reposition an existing clip to a new start time on its track without altering trim points.",
  add_transition: "Add a transition (e.g. crossfade, wipe, cut) to a clip's in or out edge.",
  add_text_overlay: "Add a styled text/title overlay clip to a text or caption track.",
  update_clip_text: "Change an existing text/caption clip's displayed wording without modifying its timing or styling preset.",
  add_audio_track: "Add a music or voiceover clip to an audio track with optional volume envelope ducking.",
  apply_color_grade: "Apply a named color grading preset to a specific clip or to the whole timeline (pass clip_id: null for global).",
  apply_chroma_key: "Apply traditional green/blue-screen keying with tolerance and edge feathering.",
  apply_ai_background_removal: "Apply AI segmentation background removal to footage without green screen (separately credited async feature).",
  apply_speed_ramp: "Apply a variable-speed ramp curve across a clip (e.g. slow-mo into punchy fast cut).",
  apply_effect: "Add a visual effect to a clip: freeze_frame, blur, vignette, split_screen, drop_shadow, lut, or duotone.",
  add_keyframe: "Add an animation keyframe (position_x, position_y, scale, rotation, opacity) to a clip.",
  track_subject: "Lock a clip's pan/zoom to follow a detected face track from media analysis (ADR-021).",
  add_track: "Create a new timeline track (e.g. a second 'video' track for picture-in-picture overlay layers per ADR-018).",
  move_clip_to_track: "Move an existing clip onto a different track without changing its timing or trim (e.g. to create an overlay layer).",
};

export function registerMutationTools(server: McpServer, client: ApiClient, session: McpSession): void {
  for (const schemaOption of OperationSchema.options) {
    // Same widening OperationSchema.options.map already relies on in apps/api's tools.ts: every
    // member is a ZodObject with a literal "tool" field, so this is a widening, not an unsafe
    // cast — TS just can't unify .omit()'s per-member overloads across a discriminated union.
    const schema = schemaOption as unknown as AnyZodObject;
    const toolName = (schema.shape.tool as { value: string }).value;
    const operationShape = schema.omit({ tool: true }).shape as ZodRawShape;

    const paramsShape: ZodRawShape = {
      project_id: PROJECT_ID_SCHEMA,
      reasoning: REASONING_SCHEMA,
      ...operationShape,
    };

    server.tool(
      toolName,
      `${TOOL_DESCRIPTIONS[toolName] ?? `EDL operation: ${toolName}`} (Reasoning required)`,
      paramsShape,
      async (args: Record<string, unknown>) => {
        try {
          const { project_id, reasoning, ...operationArgs } = args;
          const resolvedId = session.resolveProjectId(typeof project_id === "string" ? project_id : undefined);
          const result = await client.patchEdl(resolvedId, { tool: toolName, ...operationArgs }, String(reasoning));
          return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: `${toolName} failed: ${err instanceof Error ? err.message : String(err)}` }],
          };
        }
      },
    );
  }
}
