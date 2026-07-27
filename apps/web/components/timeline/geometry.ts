import type { Clip } from "@reels/edl-schema";

// Pure timeline math, kept separate from the interactive component so it's cheap to test without
// touching the DOM — drag/resize handlers are thin wrappers around these.

export function secondsToPixels(seconds: number, pxPerSec: number): number {
  return seconds * pxPerSec;
}

export function pixelsToSeconds(pixels: number, pxPerSec: number): number {
  return pixels / pxPerSec;
}

export function clipDurationSec(clip: Pick<Clip, "in_point_sec" | "out_point_sec">): number {
  return clip.out_point_sec - clip.in_point_sec;
}

/** Timeline positions/durations are never negative and trims never invert in/out. */
export function clampNonNegative(value: number): number {
  return Math.max(0, value);
}

export type MoveResult = { new_start_time_sec: number };

export function computeMove(originalStartSec: number, deltaPx: number, pxPerSec: number): MoveResult {
  return { new_start_time_sec: clampNonNegative(originalStartSec + pixelsToSeconds(deltaPx, pxPerSec)) };
}

export type TrimResult = { new_in: number; new_out: number };

const MIN_CLIP_DURATION_SEC = 0.1;

export function computeTrimLeft(
  originalIn: number,
  originalOut: number,
  deltaPx: number,
  pxPerSec: number,
): TrimResult {
  const proposed = originalIn + pixelsToSeconds(deltaPx, pxPerSec);
  const new_in = clampNonNegative(Math.min(proposed, originalOut - MIN_CLIP_DURATION_SEC));
  return { new_in, new_out: originalOut };
}

export function computeTrimRight(
  originalIn: number,
  originalOut: number,
  deltaPx: number,
  pxPerSec: number,
): TrimResult {
  const proposed = originalOut + pixelsToSeconds(deltaPx, pxPerSec);
  const new_out = Math.max(proposed, originalIn + MIN_CLIP_DURATION_SEC);
  return { new_in: originalIn, new_out };
}
