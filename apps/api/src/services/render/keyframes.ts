import type { Keyframe } from "@reels/edl-schema";

/**
 * FR-12: keyframed position/scale/rotation/opacity. Two representations of the same piecewise
 * -eased interpolation: a pure numeric one (easy to unit test, and usable by any future non
 * -ffmpeg consumer) and an ffmpeg time-expression string builder the render compiler wires
 * directly into a filtergraph, so the animation happens inside ffmpeg's own per-frame `t` clock
 * instead of being precomputed frame-by-frame in Node and baked into a giant expression table.
 *
 * The easing on a segment is taken from the *incoming* (later) keyframe of that segment — i.e.
 * "ease_in" on keyframe B describes how the B-1 -> B transition eases in as it approaches B.
 */

function easingProgress(easing: Keyframe["easing"], u: number): number {
  switch (easing) {
    case "ease_in":
      return u * u;
    case "ease_out":
      return 1 - (1 - u) * (1 - u);
    case "ease_in_out":
      return 3 * u * u - 2 * u * u * u;
    case "linear":
    default:
      return u;
  }
}

function sortedForProperty(keyframes: Keyframe[], property: Keyframe["property"]): Keyframe[] {
  return keyframes.filter((k) => k.property === property).sort((a, b) => a.time_sec - b.time_sec);
}

/** Pure numeric interpolation: the value of `property` at `atSec`, or undefined if no keyframe sets it. */
export function interpolateKeyframes(
  keyframes: Keyframe[],
  property: Keyframe["property"],
  atSec: number,
): number | undefined {
  const sorted = sortedForProperty(keyframes, property);
  if (sorted.length === 0) return undefined;
  if (atSec <= sorted[0].time_sec) return sorted[0].value;
  if (atSec >= sorted[sorted.length - 1].time_sec) return sorted[sorted.length - 1].value;

  for (let i = 0; i < sorted.length - 1; i++) {
    const k1 = sorted[i];
    const k2 = sorted[i + 1];
    if (atSec >= k1.time_sec && atSec <= k2.time_sec) {
      if (k2.time_sec === k1.time_sec) return k2.value;
      const u = (atSec - k1.time_sec) / (k2.time_sec - k1.time_sec);
      return k1.value + (k2.value - k1.value) * easingProgress(k2.easing, u);
    }
  }
  /* c8 ignore next */
  return sorted[sorted.length - 1].value; // unreachable given the bounds checks above
}

function easingExprFor(easing: Keyframe["easing"], u: string): string {
  switch (easing) {
    case "ease_in":
      return `pow(${u},2)`;
    case "ease_out":
      return `(1-pow(1-(${u}),2))`;
    case "ease_in_out":
      return `(3*pow(${u},2)-2*pow(${u},3))`;
    case "linear":
    default:
      return u;
  }
}

/**
 * Builds an ffmpeg expression (in terms of `t`, seconds since the enclosing filter's local
 * PTS-STARTPTS zero) implementing the same piecewise-eased interpolation as
 * `interpolateKeyframes`. `defaultValue` is used verbatim when no keyframe touches this property
 * — that's the "this clip isn't animated on this axis" case.
 */
export function buildKeyframeExpr(keyframes: Keyframe[], property: Keyframe["property"], defaultValue: number): string {
  const sorted = sortedForProperty(keyframes, property);
  if (sorted.length === 0) return String(defaultValue);
  if (sorted.length === 1) return String(sorted[0].value);

  let expr = String(sorted[sorted.length - 1].value);
  for (let i = sorted.length - 2; i >= 0; i--) {
    const k1 = sorted[i];
    const k2 = sorted[i + 1];
    const u = `((t-${k1.time_sec})/${k2.time_sec - k1.time_sec})`;
    const eased = easingExprFor(k2.easing, u);
    const segment = `(${k1.value}+(${k2.value - k1.value})*(${eased}))`;
    expr = `if(lt(t,${k2.time_sec}),${segment},${expr})`;
  }
  expr = `if(lt(t,${sorted[0].time_sec}),${sorted[0].value},${expr})`;
  return expr;
}
