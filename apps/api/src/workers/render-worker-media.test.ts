import { emptyEDL, type Clip } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { clipsNeedingMediaDownload, clipsWithAiCutout, clipsWithSubjectTrack } from "./render-worker-media.js";

const baseClip: Clip = {
  id: "base",
  media_id: "media-base",
  in_point_sec: 0,
  out_point_sec: 2,
  start_time_sec: 0,
  effects: [],
  keyframes: [],
};

// ADR-018 regression coverage: before this fix, render-worker.ts only ever downloaded media for
// the *first* video track's clips (`edl.tracks.find(...)`, not `.filter(...)`) — an overlay
// video track's clips would reach compileEDL with no local media path resolved at all, failing
// every real render that used a second video track even though compile.ts itself supported it.
describe("clipsNeedingMediaDownload", () => {
  it("includes clips from every video track, not just the first", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    edl.tracks.push({ id: "video-2", kind: "video", clips: [{ ...baseClip, id: "overlay", media_id: "media-overlay" }] });

    const clips = clipsNeedingMediaDownload(edl);
    expect(clips.map((c) => c.id).sort()).toEqual(["base", "overlay"]);
  });

  it("includes audio-track clips alongside video-track clips", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    edl.tracks.push({ id: "audio-1", kind: "audio", clips: [{ ...baseClip, id: "music", media_id: "media-music" }] });

    const clips = clipsNeedingMediaDownload(edl);
    expect(clips.map((c) => c.id).sort()).toEqual(["base", "music"]);
  });

  it("excludes caption/text-track clips (no source media to download)", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    edl.tracks.push({
      id: "caption-1",
      kind: "caption",
      clips: [{ ...baseClip, id: "cap1", media_id: null, text: { text: "hi", style_preset: "bold_pop_on" } }],
    });

    const clips = clipsNeedingMediaDownload(edl);
    expect(clips.map((c) => c.id)).toEqual(["base"]);
  });
});

describe("clipsWithAiCutout", () => {
  it("finds ai_cutout clips on an overlay video track, not just the base track", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    edl.tracks.push({
      id: "video-2",
      kind: "video",
      clips: [{ ...baseClip, id: "overlay", ai_cutout: { background_source: "transparent" } }],
    });

    const clips = clipsWithAiCutout(edl);
    expect(clips.map((c) => c.id)).toEqual(["overlay"]);
  });

  it("returns nothing when no clip has ai_cutout settings", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    expect(clipsWithAiCutout(edl)).toEqual([]);
  });
});

// ADR-021: track_subject needs its source media's dimensions probed and face-track data fetched
// before compileEDL can render it — same resolve-before-compile pattern as clipsWithAiCutout.
describe("clipsWithSubjectTrack", () => {
  it("finds subject_track clips on an overlay video track, not just the base track", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    edl.tracks.push({
      id: "video-2",
      kind: "video",
      clips: [{ ...baseClip, id: "overlay", subject_track: { track_id: "face-0", target_type: "face" } }],
    });

    const clips = clipsWithSubjectTrack(edl);
    expect(clips.map((c) => c.id)).toEqual(["overlay"]);
  });

  it("returns nothing when no clip has subject_track settings", () => {
    const edl = emptyEDL();
    edl.tracks.push({ id: "video-1", kind: "video", clips: [baseClip] });
    expect(clipsWithSubjectTrack(edl)).toEqual([]);
  });
});
