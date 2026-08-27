import type { Keyframe, SubjectTrackRef } from "@reels/edl-schema";

// Mirrors services/ml/pipelines/faces.py's FaceTrack/Frame JSON shape (media_analysis.faces) —
// no shared type package for ML-analysis data (unlike the EDL schema, this is one-way: ML
// sidecar produces it, apps/api only ever reads it back).
export type FaceFrame = { time_sec: number; bbox: [number, number, number, number] }; // x,y,w,h normalized 0..1
export type FaceTrack = { track_id: string; frames: FaceFrame[] };

export class SubjectTrackError extends Error {}

// FR-13 / ADR-021: a modest, fixed punch-in — enough to visibly frame/follow the subject without
// risking the crop losing them if a bbox estimate drifts slightly from one sampled frame to the
// next. Not adaptive to face size (zooming more when the face is small/far) — that's a real
// possible improvement, but a fixed zoom is simpler to reason about and verify correctness of,
// and "the subject stays roughly centered and reasonably prominent" already delivers the actual
// product ask (FR-13: "follow the subject") without needing per-frame adaptive sizing logic.
export const SUBJECT_TRACK_ZOOM = 1.3;

function clamp(value: number, boundA: number, boundB: number): number {
  const lo = Math.min(boundA, boundB);
  const hi = Math.max(boundA, boundB);
  return Math.min(hi, Math.max(lo, value));
}

/**
 * Converts a face track's per-frame normalized bbox centers, within a clip's trimmed source
 * range, into position_x/position_y/scale Keyframes that pan+zoom the clip to keep the subject
 * centered on the canvas at SUBJECT_TRACK_ZOOM — reusing compile.ts's existing keyframe-driven
 * transform pipeline (compositeOntoBackground) rather than a new ffmpeg filter path, the same
 * "reuse the mechanism, don't invent a second one" choice ADR-018 made for overlay-track
 * compositing.
 *
 * Throws if the referenced track doesn't exist or has no detections within the clip's trimmed
 * range — same "fail loudly, don't silently render something other than what was asked" posture
 * as apply_ai_background_removal's missing-matte case (compile.ts's renderClipCore).
 */
export function synthesizeSubjectTrackKeyframes(params: {
  ref: SubjectTrackRef;
  faceTracks: FaceTrack[];
  clipInPointSec: number;
  clipOutPointSec: number;
  canvasWidth: number;
  canvasHeight: number;
  sourceWidth: number;
  sourceHeight: number;
}): Keyframe[] {
  const track = params.faceTracks.find((t) => t.track_id === params.ref.track_id);
  if (!track) {
    throw new SubjectTrackError(`track_subject references an unknown track: ${params.ref.track_id}`);
  }

  const framesInRange = track.frames
    .filter((f) => f.time_sec >= params.clipInPointSec && f.time_sec < params.clipOutPointSec)
    .sort((a, b) => a.time_sec - b.time_sec);
  if (framesInRange.length === 0) {
    throw new SubjectTrackError(
      `track_subject's track ${params.ref.track_id} has no detections within this clip's trimmed range ` +
        `[${params.clipInPointSec}, ${params.clipOutPointSec}) — the subject isn't visible during any part of what this clip shows`,
    );
  }

  const { canvasWidth: W, canvasHeight: H, sourceWidth: iw, sourceHeight: ih } = params;
  // Mirrors compositeOntoBackground's own scale expression exactly: aspect-fit the source into
  // the canvas, then apply the zoom multiplier on top.
  const fitScale = Math.min(W / iw, H / ih);
  const scaledW = iw * fitScale * SUBJECT_TRACK_ZOOM;
  const scaledH = ih * fitScale * SUBJECT_TRACK_ZOOM;
  // Keeps the zoomed clip's edges from panning past the canvas bounds in the common case
  // (source aspect ratio not wildly different from the 9:16 canvas). For an extreme aspect
  // mismatch (e.g. a very wide landscape source), SUBJECT_TRACK_ZOOM alone may not fully cover
  // the canvas in one axis even centered — the same letterboxing-at-the-edges limit any
  // scale-keyframed clip already has (compositeOntoBackground's non-subject-track path), not a
  // new gap this introduces.
  const xBoundA = W - scaledW;
  const yBoundA = H - scaledH;

  const positionXKeyframes: Keyframe[] = [];
  const positionYKeyframes: Keyframe[] = [];
  for (const frame of framesInRange) {
    const [x, y, w, h] = frame.bbox;
    const centerXNorm = x + w / 2;
    const centerYNorm = y + h / 2;
    const rawX = W / 2 - centerXNorm * scaledW;
    const rawY = H / 2 - centerYNorm * scaledH;
    const localTimeSec = frame.time_sec - params.clipInPointSec;
    positionXKeyframes.push({ property: "position_x", time_sec: localTimeSec, value: clamp(rawX, xBoundA, 0), easing: "linear" });
    positionYKeyframes.push({ property: "position_y", time_sec: localTimeSec, value: clamp(rawY, yBoundA, 0), easing: "linear" });
  }

  return [
    ...positionXKeyframes,
    ...positionYKeyframes,
    // A single keyframe at t=0 makes buildKeyframeExpr's single-value branch return a plain
    // constant — SUBJECT_TRACK_ZOOM throughout the clip, not animated.
    { property: "scale", time_sec: 0, value: SUBJECT_TRACK_ZOOM, easing: "linear" },
  ];
}
