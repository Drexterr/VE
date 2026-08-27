import { z } from "zod";

/**
 * The EDL (Edit Decision List) is the single source of truth for a project's timeline.
 * See ARCHITECTURE.md "The EDL" and DECISIONS.md ADR-001 / ADR-010: every mutation, agent
 * or manual, goes through the Operation union below and is applied by `applyOperation`.
 */

export const EasingSchema = z.enum(["linear", "ease_in", "ease_out", "ease_in_out"]);
export type Easing = z.infer<typeof EasingSchema>;

export const KeyframeSchema = z.object({
  property: z.enum(["position_x", "position_y", "scale", "rotation", "opacity"]),
  time_sec: z.number().nonnegative(),
  value: z.number(),
  easing: EasingSchema.default("linear"),
});
export type Keyframe = z.infer<typeof KeyframeSchema>;

export const EffectSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("speed_ramp"), curve: z.array(z.object({ time_sec: z.number(), speed: z.number().positive() })) }),
  z.object({ type: z.literal("freeze_frame"), at_sec: z.number(), duration_sec: z.number().positive() }),
  z.object({ type: z.literal("lut"), preset_id: z.string() }),
  z.object({ type: z.literal("blur"), amount: z.number().min(0).max(1) }),
  z.object({ type: z.literal("vignette"), amount: z.number().min(0).max(1) }),
  z.object({ type: z.literal("split_screen"), layout: z.enum(["side_by_side", "pip"]) }),
  z.object({ type: z.literal("drop_shadow") }),
  z.object({ type: z.literal("duotone"), color_a: z.string(), color_b: z.string() }),
]);
export type Effect = z.infer<typeof EffectSchema>;

export const ChromaKeySettingsSchema = z.object({
  key_color: z.string(),
  tolerance: z.number().min(0).max(1),
  edge_feather: z.number().min(0).max(1),
  spill_suppression: z.number().min(0).max(1),
});
export type ChromaKeySettings = z.infer<typeof ChromaKeySettingsSchema>;

// FR-15 / ADR-009: separately credited, never a silent fallback from chroma key.
export const AICutoutSettingsSchema = z.object({
  background_source: z.enum(["transparent", "color", "media"]),
  background_value: z.string().optional(),
});
export type AICutoutSettings = z.infer<typeof AICutoutSettingsSchema>;

// FR-13: locks a zoom/crop target to a detected face/object across frames.
export const SubjectTrackRefSchema = z.object({
  track_id: z.string(), // references a face/object track_id from media_analysis.faces
  target_type: z.enum(["face", "object"]),
});
export type SubjectTrackRef = z.infer<typeof SubjectTrackRefSchema>;

export const TextOverlaySettingsSchema = z.object({
  text: z.string(),
  style_preset: z.string(),
});
export type TextOverlaySettings = z.infer<typeof TextOverlaySettingsSchema>;

export const TransitionSchema = z.object({
  type: z.string(),
  duration_sec: z.number().positive(),
});
export type Transition = z.infer<typeof TransitionSchema>;

// SRD §7's add_audio_track(audio_id, start_time, volume_envelope) — points define volume over
// time; the render compiler interpolates between them (same interpolation contract as Keyframe).
export const VolumeEnvelopePointSchema = z.object({
  time_sec: z.number().nonnegative(),
  volume: z.number().min(0).max(1),
});
export type VolumeEnvelopePoint = z.infer<typeof VolumeEnvelopePointSchema>;

export const ClipSchema = z.object({
  id: z.string(),
  media_id: z.string().nullable(),
  in_point_sec: z.number().nonnegative(),
  out_point_sec: z.number().positive(),
  start_time_sec: z.number().nonnegative(),
  effects: z.array(EffectSchema).default([]),
  transitions: z.object({ in: TransitionSchema.optional(), out: TransitionSchema.optional() }).optional(),
  keyframes: z.array(KeyframeSchema).default([]),
  subject_track: SubjectTrackRefSchema.optional(),
  chroma_key: ChromaKeySettingsSchema.optional(),
  ai_cutout: AICutoutSettingsSchema.optional(),
  text: TextOverlaySettingsSchema.optional(),
  volume_envelope: z.array(VolumeEnvelopePointSchema).optional(),
}).refine((c) => c.out_point_sec > c.in_point_sec, {
  message: "out_point_sec must be greater than in_point_sec",
});
export type Clip = z.infer<typeof ClipSchema>;

export const TrackSchema = z.object({
  id: z.string(),
  kind: z.enum(["video", "audio", "text", "caption"]),
  clips: z.array(ClipSchema).default([]),
});
export type Track = z.infer<typeof TrackSchema>;

// Multi-track compositing (DECISIONS.md ADR-018): array order among a project's "video" tracks
// IS z-order — the first video track is the base layer (rendered as before: sequential
// concat + transitions), every video track after it is a time-positioned overlay layer
// (picture-in-picture, split-screen halves, cutaways) composited on top at its clips'
// start_time_sec, using the same keyframe-driven position/scale/rotation/opacity a single
// canvas-composited clip already supports. This is not encoded as a numeric field on Track —
// the array position already IS the ordering, and a numeric z_index would just be a second,
// possibly-inconsistent way to say the same thing.

export const EDLSchema = z.object({
  version: z.number().int().nonnegative(),
  tracks: z.array(TrackSchema).default([]),
  export: z.object({
    aspect_ratio: z.literal("9:16").default("9:16"),
    duration_hint_sec: z.number().positive().optional(),
  }),
});
export type EDL = z.infer<typeof EDLSchema>;

export function emptyEDL(): EDL {
  return { version: 0, tracks: [], export: { aspect_ratio: "9:16" } };
}

/**
 * The tool set an agent (or the manual timeline UI, per ADR-010) may call. Every operation here
 * corresponds 1:1 to a tool in ai-video-editor-SRD.md §7.
 */
export const OperationSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("add_clip_to_timeline"), track_id: z.string(), clip: ClipSchema }),
  z.object({ tool: z.literal("trim_clip"), clip_id: z.string(), new_in: z.number(), new_out: z.number() }),
  z.object({ tool: z.literal("remove_clip"), clip_id: z.string() }),
  z.object({ tool: z.literal("move_clip"), clip_id: z.string(), new_start_time_sec: z.number().nonnegative() }),
  z.object({ tool: z.literal("add_transition"), clip_id: z.string(), edge: z.enum(["in", "out"]), transition: TransitionSchema }),
  z.object({ tool: z.literal("add_text_overlay"), track_id: z.string(), clip: ClipSchema }),
  z.object({ tool: z.literal("add_audio_track"), track_id: z.string(), clip: ClipSchema }),
  z.object({ tool: z.literal("apply_color_grade"), clip_id: z.string().nullable(), preset_id: z.string() }),
  z.object({ tool: z.literal("apply_chroma_key"), clip_id: z.string(), settings: ChromaKeySettingsSchema }),
  z.object({ tool: z.literal("apply_ai_background_removal"), clip_id: z.string(), settings: AICutoutSettingsSchema }),
  z.object({ tool: z.literal("apply_speed_ramp"), clip_id: z.string(), curve: z.array(z.object({ time_sec: z.number(), speed: z.number().positive() })) }),
  // Phase 2 (ROADMAP.md "full effect stack"): freeze_frame/blur/vignette/split_screen/
  // drop_shadow/duotone all render (apps/api/src/services/render/effects.ts) but, unlike lut
  // (apply_color_grade) and speed_ramp (apply_speed_ramp above), had no Operation that could add
  // them to a clip at all — the compiler support was unreachable through any validated tool call
  // (ADR-001). This is the generic add-any-effect operation that closes that gap.
  z.object({ tool: z.literal("apply_effect"), clip_id: z.string(), effect: EffectSchema }),
  z.object({ tool: z.literal("add_keyframe"), clip_id: z.string(), keyframe: KeyframeSchema }),
  z.object({ tool: z.literal("track_subject"), clip_id: z.string(), ref: SubjectTrackRefSchema }),
  // ADR-018: without a way to create a new track, a second "video" track (needed for
  // picture-in-picture / layered overlays) can never exist — add_clip_to_timeline requires an
  // already-existing track_id and throws otherwise. track_id is caller-supplied (matching every
  // other id in this schema, e.g. Clip.id) rather than server-generated, so the agent/UI can
  // reference the track it just created in the same turn without a round-trip.
  z.object({ tool: z.literal("add_track"), track_id: z.string(), kind: TrackSchema.shape.kind }),
  // Moves an existing clip onto a different track (e.g. "send this clip to its own overlay
  // layer for a picture-in-picture effect") without changing its timing/trim/effects — a second,
  // narrower primitive alongside move_clip (which repositions *within* a track) rather than
  // overloading move_clip with an optional track_id, matching this schema's existing pattern of
  // one operation per distinct kind of change (e.g. trim_clip vs move_clip are already separate).
  z.object({ tool: z.literal("move_clip_to_track"), clip_id: z.string(), track_id: z.string() }),
  // Manual-editing essentials (ROADMAP.md): a caption/text clip could be ADDED
  // (add_text_overlay) but never EDITED afterward — fixing a typo or rewording a caption meant
  // remove_clip + add_text_overlay, discarding the clip's id and re-authoring its timing by
  // hand. Narrow on purpose (text content only, not timing/style) — editing when/how long a
  // caption shows is already trim_clip/move_clip's job; this is specifically "the words are
  // wrong, fix the words."
  z.object({ tool: z.literal("update_clip_text"), clip_id: z.string(), text: z.string() }),
]);
export type Operation = z.infer<typeof OperationSchema>;

export class InvalidOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidOperationError";
  }
}

function findClip(edl: EDL, clipId: string): { track: Track; clip: Clip } {
  for (const track of edl.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  throw new InvalidOperationError(`clip not found: ${clipId}`);
}

/**
 * Pure function: (EDL, Operation) -> new EDL. Never mutates its input. Callers (agent loop,
 * manual-edit handler) are responsible for validating the operation against OperationSchema
 * *before* calling this — see DECISIONS.md ADR-001.
 */
export function applyOperation(edl: EDL, op: Operation): EDL {
  const next: EDL = structuredClone(edl);

  switch (op.tool) {
    case "add_clip_to_timeline": {
      const track = next.tracks.find((t) => t.id === op.track_id);
      if (!track) throw new InvalidOperationError(`track not found: ${op.track_id}`);
      track.clips.push(op.clip);
      break;
    }
    case "add_text_overlay": {
      const track = next.tracks.find((t) => t.id === op.track_id);
      if (!track) throw new InvalidOperationError(`track not found: ${op.track_id}`);
      track.clips.push(op.clip);
      break;
    }
    case "trim_clip": {
      const { clip } = findClip(next, op.clip_id);
      if (op.new_out <= op.new_in) throw new InvalidOperationError("new_out must be greater than new_in");
      clip.in_point_sec = op.new_in;
      clip.out_point_sec = op.new_out;
      break;
    }
    case "remove_clip": {
      for (const track of next.tracks) {
        track.clips = track.clips.filter((c) => c.id !== op.clip_id);
      }
      break;
    }
    case "move_clip": {
      const { clip } = findClip(next, op.clip_id);
      clip.start_time_sec = op.new_start_time_sec;
      break;
    }
    case "add_audio_track": {
      const track = next.tracks.find((t) => t.id === op.track_id);
      if (!track) throw new InvalidOperationError(`track not found: ${op.track_id}`);
      track.clips.push(op.clip);
      break;
    }
    case "add_transition": {
      const { clip } = findClip(next, op.clip_id);
      clip.transitions = { ...clip.transitions, [op.edge]: op.transition };
      break;
    }
    case "apply_color_grade": {
      if (op.clip_id === null) break; // global grade — applied at render time, not per-clip
      const { clip } = findClip(next, op.clip_id);
      clip.effects.push({ type: "lut", preset_id: op.preset_id });
      break;
    }
    case "apply_chroma_key": {
      const { clip } = findClip(next, op.clip_id);
      clip.chroma_key = op.settings;
      break;
    }
    case "apply_ai_background_removal": {
      const { clip } = findClip(next, op.clip_id);
      clip.ai_cutout = op.settings; // ADR-009: caller must debit credits_ledger separately
      break;
    }
    case "apply_speed_ramp": {
      const { clip } = findClip(next, op.clip_id);
      clip.effects.push({ type: "speed_ramp", curve: op.curve });
      break;
    }
    case "apply_effect": {
      const { clip } = findClip(next, op.clip_id);
      clip.effects.push(op.effect);
      break;
    }
    case "add_keyframe": {
      const { clip } = findClip(next, op.clip_id);
      clip.keyframes.push(op.keyframe);
      break;
    }
    case "track_subject": {
      const { clip } = findClip(next, op.clip_id);
      clip.subject_track = op.ref;
      break;
    }
    case "add_track": {
      if (next.tracks.some((t) => t.id === op.track_id)) {
        throw new InvalidOperationError(`track id already exists: ${op.track_id}`);
      }
      next.tracks.push({ id: op.track_id, kind: op.kind, clips: [] });
      break;
    }
    case "move_clip_to_track": {
      const targetTrack = next.tracks.find((t) => t.id === op.track_id);
      if (!targetTrack) throw new InvalidOperationError(`track not found: ${op.track_id}`);
      const { track: sourceTrack, clip } = findClip(next, op.clip_id);
      if (sourceTrack.id === targetTrack.id) break;
      sourceTrack.clips = sourceTrack.clips.filter((c) => c.id !== op.clip_id);
      targetTrack.clips.push(clip);
      break;
    }
    case "update_clip_text": {
      const { clip } = findClip(next, op.clip_id);
      if (!clip.text) {
        throw new InvalidOperationError(`clip ${op.clip_id} has no text overlay to update — use add_text_overlay to create one`);
      }
      clip.text = { ...clip.text, text: op.text };
      break;
    }
  }

  next.version = edl.version + 1;
  return next;
}
