import { describe, expect, it } from "vitest";
import {
  applyOperation,
  emptyEDL,
  EDLSchema,
  InvalidOperationError,
  OperationSchema,
  type Clip,
} from "./index.js";

const baseClip: Clip = {
  id: "clip-1",
  media_id: "media-1",
  in_point_sec: 0,
  out_point_sec: 5,
  start_time_sec: 0,
  effects: [],
  keyframes: [],
};

function edlWithTrack() {
  const edl = emptyEDL();
  edl.tracks.push({ id: "track-1", kind: "video", clips: [] });
  return edl;
}

// Priority 1 (TESTING.md): EDL integrity is data-loss-critical.
describe("EDL schema validation", () => {
  it("rejects malformed operations before they can be applied", () => {
    const result = OperationSchema.safeParse({ tool: "trim_clip", clip_id: "x" }); // missing new_in/new_out
    expect(result.success).toBe(false);
  });

  it("rejects a clip where out_point precedes in_point", () => {
    const result = EDLSchema.safeParse({
      version: 0,
      tracks: [{ id: "t1", kind: "video", clips: [{ ...baseClip, in_point_sec: 5, out_point_sec: 1 }] }],
      export: { aspect_ratio: "9:16" },
    });
    expect(result.success).toBe(false);
  });
});

describe("applyOperation", () => {
  it("every accepted operation produces a new version, never mutates the input", () => {
    const edl = edlWithTrack();
    const next = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    expect(next.version).toBe(edl.version + 1);
    expect(edl.tracks[0].clips).toHaveLength(0); // input untouched
    expect(next.tracks[0].clips).toHaveLength(1);
  });

  it("trim_clip updates only the targeted clip's in/out points", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, { tool: "trim_clip", clip_id: "clip-1", new_in: 1, new_out: 3 });
    expect(edl.tracks[0].clips[0].in_point_sec).toBe(1);
    expect(edl.tracks[0].clips[0].out_point_sec).toBe(3);
  });

  it("throws InvalidOperationError instead of silently no-op'ing on an unknown clip", () => {
    const edl = edlWithTrack();
    expect(() => applyOperation(edl, { tool: "trim_clip", clip_id: "missing", new_in: 0, new_out: 1 })).toThrow(
      InvalidOperationError,
    );
  });

  it("apply_ai_background_removal and apply_chroma_key are independent, non-overwriting settings", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, {
      tool: "apply_chroma_key",
      clip_id: "clip-1",
      settings: { key_color: "#00ff00", tolerance: 0.3, edge_feather: 0.1, spill_suppression: 0.2 },
    });
    edl = applyOperation(edl, {
      tool: "apply_ai_background_removal",
      clip_id: "clip-1",
      settings: { background_source: "transparent" },
    });
    const clip = edl.tracks[0].clips[0];
    expect(clip.chroma_key).toBeDefined();
    expect(clip.ai_cutout).toBeDefined(); // ADR-009: caller is responsible for the separate credit debit
  });

  it("keyframes accumulate rather than overwrite each other", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, { tool: "add_keyframe", clip_id: "clip-1", keyframe: { property: "scale", time_sec: 0, value: 1, easing: "linear" } });
    edl = applyOperation(edl, { tool: "add_keyframe", clip_id: "clip-1", keyframe: { property: "scale", time_sec: 1, value: 1.5, easing: "ease_out" } });
    expect(edl.tracks[0].clips[0].keyframes).toHaveLength(2);
  });

  it("move_clip updates start_time_sec without touching in/out trim points", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, { tool: "move_clip", clip_id: "clip-1", new_start_time_sec: 7.5 });
    const clip = edl.tracks[0].clips[0];
    expect(clip.start_time_sec).toBe(7.5);
    expect(clip.in_point_sec).toBe(baseClip.in_point_sec);
    expect(clip.out_point_sec).toBe(baseClip.out_point_sec);
  });

  it("apply_effect pushes any effect variant onto the clip's effects array", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, { tool: "apply_effect", clip_id: "clip-1", effect: { type: "blur", amount: 0.4 } });
    edl = applyOperation(edl, { tool: "apply_effect", clip_id: "clip-1", effect: { type: "vignette", amount: 0.6 } });
    expect(edl.tracks[0].clips[0].effects).toEqual([
      { type: "blur", amount: 0.4 },
      { type: "vignette", amount: 0.6 },
    ]);
  });

  it("add_audio_track pushes a clip carrying a volume_envelope onto the target track", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "audio-1", kind: "audio", clips: [] });
    const next = applyOperation(edl, {
      tool: "add_audio_track",
      track_id: "audio-1",
      clip: {
        ...baseClip,
        id: "audio-clip-1",
        volume_envelope: [
          { time_sec: 0, volume: 1 },
          { time_sec: 5, volume: 0 },
        ],
      },
    });
    expect(next.tracks[0].clips[0].volume_envelope).toHaveLength(2);
  });

  // ADR-018: multi-track compositing — a second "video" track can't exist without add_track,
  // and a clip can't move onto it without move_clip_to_track.
  it("add_track appends a new empty track of the given kind", () => {
    const edl = edlWithTrack();
    const next = applyOperation(edl, { tool: "add_track", track_id: "overlay-1", kind: "video" });
    expect(next.tracks).toHaveLength(2);
    expect(next.tracks[1]).toEqual({ id: "overlay-1", kind: "video", clips: [] });
  });

  it("add_track rejects a duplicate track id", () => {
    const edl = edlWithTrack();
    expect(() => applyOperation(edl, { tool: "add_track", track_id: "track-1", kind: "video" })).toThrow(InvalidOperationError);
  });

  it("move_clip_to_track relocates the clip and leaves its timing/trim untouched", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    edl = applyOperation(edl, { tool: "add_track", track_id: "overlay-1", kind: "video" });
    edl = applyOperation(edl, { tool: "move_clip_to_track", clip_id: "clip-1", track_id: "overlay-1" });

    expect(edl.tracks[0].clips).toHaveLength(0); // gone from the original track
    expect(edl.tracks[1].clips).toHaveLength(1);
    const moved = edl.tracks[1].clips[0];
    expect(moved.start_time_sec).toBe(baseClip.start_time_sec);
    expect(moved.in_point_sec).toBe(baseClip.in_point_sec);
    expect(moved.out_point_sec).toBe(baseClip.out_point_sec);
  });

  it("move_clip_to_track rejects an unknown target track", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip });
    expect(() => applyOperation(edl, { tool: "move_clip_to_track", clip_id: "clip-1", track_id: "no-such-track" })).toThrow(
      InvalidOperationError,
    );
  });

  // Manual-editing essentials: a caption/text clip could be added but never edited afterward.
  it("update_clip_text changes an existing text overlay's content, keeping its style_preset", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, {
      tool: "add_text_overlay",
      track_id: "track-1",
      clip: { ...baseClip, id: "caption-1", media_id: null, text: { text: "helo world", style_preset: "bold_pop_on" } },
    });
    edl = applyOperation(edl, { tool: "update_clip_text", clip_id: "caption-1", text: "hello world" });

    const updated = edl.tracks[0].clips[0];
    expect(updated.text).toEqual({ text: "hello world", style_preset: "bold_pop_on" });
  });

  it("update_clip_text rejects a clip that has no text overlay to update", () => {
    let edl = edlWithTrack();
    edl = applyOperation(edl, { tool: "add_clip_to_timeline", track_id: "track-1", clip: baseClip }); // a video clip, no .text
    expect(() => applyOperation(edl, { tool: "update_clip_text", clip_id: "clip-1", text: "x" })).toThrow(InvalidOperationError);
  });
});
