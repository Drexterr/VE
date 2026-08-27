import type { Clip, EDL } from "@reels/edl-schema";

/**
 * Every clip whose source media needs to be downloaded locally before compileEDL can reference
 * it — every "video" track's clips (ADR-018: not just the base track; an overlay layer's clips
 * need this exactly like the base track's do, or compileEDL throws "no local media path
 * resolved" for them) plus every "audio" track's clips (add_audio_track, Phase 2 mixing/ducking).
 * Pulled out as a pure function, not inlined in the worker, so it's unit-testable without a real
 * Redis/BullMQ/Postgres stack (render-worker.ts itself has none of those as a fast test target).
 */
export function clipsNeedingMediaDownload(edl: EDL): Clip[] {
  const videoTracks = edl.tracks.filter((t) => t.kind === "video");
  const audioTracks = edl.tracks.filter((t) => t.kind === "audio");
  return [...videoTracks.flatMap((t) => t.clips), ...audioTracks.flatMap((t) => t.clips)];
}

/** Every clip (on any video track, ADR-018) with `apply_ai_background_removal` settings set. */
export function clipsWithAiCutout(edl: EDL): Clip[] {
  return edl.tracks
    .filter((t) => t.kind === "video")
    .flatMap((t) => t.clips)
    .filter((c) => c.ai_cutout);
}

/**
 * Every clip (on any video track) with `track_subject` settings set — ADR-021: these need their
 * source media's pixel dimensions probed and their project's face-track data fetched before
 * compileEDL can resolve subject_track into pan/zoom keyframes, same "resolve external I/O
 * before the pure compiler runs" pattern as clipsWithAiCutout's matte resolution.
 */
export function clipsWithSubjectTrack(edl: EDL): Clip[] {
  return edl.tracks
    .filter((t) => t.kind === "video")
    .flatMap((t) => t.clips)
    .filter((c) => c.subject_track);
}
