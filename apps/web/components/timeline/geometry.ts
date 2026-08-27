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

export type TrimLeftResult = { new_in: number; new_out: number; new_start_time_sec: number };

/**
 * Trimming the left edge changes which part of the *source* plays (`in_point_sec`) — but a
 * clip's position on the timeline (`start_time_sec`) is a completely separate field
 * (applyOperation never touches it for trim_clip). Without shifting start_time_sec by the same
 * delta, the clip's rendered END would silently move too (duration shrinks, start stays put),
 * even though the user only dragged the LEFT handle — a real, confirmed mismatch between what
 * the live drag preview showed (left edge moves, right edge anchored) and what committing the
 * trim actually rendered (left edge snaps back, right edge moves) before this fix. Standard NLE
 * "plain trim" semantics: the edge you didn't drag stays anchored on the timeline.
 */
export function computeTrimLeft(
  originalIn: number,
  originalOut: number,
  originalStartSec: number,
  deltaPx: number,
  pxPerSec: number,
): TrimLeftResult {
  const proposed = originalIn + pixelsToSeconds(deltaPx, pxPerSec);
  const new_in = clampNonNegative(Math.min(proposed, originalOut - MIN_CLIP_DURATION_SEC));
  const new_start_time_sec = clampNonNegative(originalStartSec + (new_in - originalIn));
  return { new_in, new_out: originalOut, new_start_time_sec };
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

/**
 * Manual-editing essentials: snapping. Returns the candidate closest to `value` within
 * `thresholdSec`, or `null` if none qualify — the caller decides what to do with a miss (keep
 * the raw, unsnapped value). A plain "nearest within threshold" search rather than anything
 * fancier: the candidate set per drag is small (a handful of clip edges + the playhead), so
 * there's no performance reason to index it, and a simple linear scan is easy to reason about.
 */
export function findSnapTarget(value: number, candidates: number[], thresholdSec: number): number | null {
  let best: number | null = null;
  let bestDist = thresholdSec;
  for (const c of candidates) {
    const dist = Math.abs(c - value);
    if (dist <= bestDist) {
      best = c;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Ripple trim: shifts every clip on the SAME track that starts at or after `boundarySec` by
 * `deltaSec`, closing (or opening) the gap a trim just introduced instead of leaving it — the
 * defining difference from a plain trim, which only ever touches the one clip being dragged.
 * Pure clip-id -> new-start-time map; the caller applies it as one `move_clip` per entry (same
 * "several ordinary operations, not a special batched one" pattern this project already uses
 * for split — ADR-005 logs one row per tool call either way).
 */
export function computeRippleShifts(
  clipsOnTrack: Array<{ id: string; start_time_sec: number }>,
  excludeClipId: string,
  boundarySec: number,
  deltaSec: number,
): Array<{ id: string; new_start_time_sec: number }> {
  if (deltaSec === 0) return [];
  return clipsOnTrack
    .filter((c) => c.id !== excludeClipId && c.start_time_sec >= boundarySec - 1e-6)
    .map((c) => ({ id: c.id, new_start_time_sec: clampNonNegative(c.start_time_sec + deltaSec) }));
}

/**
 * P0 preview/proxy pipeline: `waveform_peaks` (apps/api's media_analysis.ts) is one peak per
 * bucket across a media item's *full* duration — a clip on the timeline only shows a trimmed
 * slice of that (`[in_point_sec, out_point_sec)`), so the bars rendered for a clip need the
 * corresponding slice of the array, resampled to a fixed bar count regardless of the source
 * clip's trim length or the timeline's current zoom (matching how the ruler itself doesn't
 * redraw every peak-file sample either).
 */
export function sliceWaveformPeaks(
  peaks: number[],
  mediaDurationSec: number,
  inPointSec: number,
  outPointSec: number,
  barCount: number,
): number[] {
  if (peaks.length === 0 || mediaDurationSec <= 0 || barCount <= 0) return [];
  const startIdx = Math.max(0, Math.floor((inPointSec / mediaDurationSec) * peaks.length));
  const endIdx = Math.min(peaks.length, Math.ceil((outPointSec / mediaDurationSec) * peaks.length));
  const slice = peaks.slice(startIdx, Math.max(startIdx + 1, endIdx));
  if (slice.length === 0) return [];

  const bars: number[] = [];
  for (let i = 0; i < barCount; i++) {
    const from = Math.floor((i / barCount) * slice.length);
    const to = Math.max(from + 1, Math.floor(((i + 1) / barCount) * slice.length));
    const bucket = slice.slice(from, to);
    bars.push(bucket.length > 0 ? Math.max(...bucket) : 0);
  }
  return bars;
}
