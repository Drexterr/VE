import type { Keyframe } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { buildKeyframeExpr, interpolateKeyframes } from "./keyframes.js";

function kf(property: Keyframe["property"], time_sec: number, value: number, easing: Keyframe["easing"] = "linear"): Keyframe {
  return { property, time_sec, value, easing };
}

describe("interpolateKeyframes", () => {
  it("returns undefined when no keyframe touches the property", () => {
    expect(interpolateKeyframes([kf("scale", 0, 1)], "opacity", 1)).toBeUndefined();
  });

  it("clamps to the first keyframe's value before it, and the last keyframe's value after it", () => {
    const keyframes = [kf("opacity", 1, 0.2), kf("opacity", 3, 0.8)];
    expect(interpolateKeyframes(keyframes, "opacity", 0)).toBe(0.2);
    expect(interpolateKeyframes(keyframes, "opacity", 10)).toBe(0.8);
  });

  it("interpolates linearly at the midpoint between two keyframes", () => {
    const keyframes = [kf("position_x", 0, 0), kf("position_x", 2, 100)];
    expect(interpolateKeyframes(keyframes, "position_x", 1)).toBe(50);
  });

  it("applies ease_in (slow start) so progress at the midpoint is behind the linear value", () => {
    const keyframes = [kf("scale", 0, 0, "ease_in"), kf("scale", 2, 1, "ease_in")];
    const mid = interpolateKeyframes(keyframes, "scale", 1)!;
    expect(mid).toBeCloseTo(0.25, 5); // u=0.5 -> u^2=0.25
    expect(mid).toBeLessThan(0.5);
  });

  it("applies ease_out (slow finish) so progress at the midpoint is ahead of the linear value", () => {
    const keyframes = [kf("scale", 0, 0, "ease_out"), kf("scale", 2, 1, "ease_out")];
    const mid = interpolateKeyframes(keyframes, "scale", 1)!;
    expect(mid).toBeCloseTo(0.75, 5); // 1-(1-0.5)^2 = 0.75
    expect(mid).toBeGreaterThan(0.5);
  });

  it("applies ease_in_out symmetrically, matching linear exactly at the midpoint", () => {
    const keyframes = [kf("scale", 0, 0, "ease_in_out"), kf("scale", 2, 1, "ease_in_out")];
    expect(interpolateKeyframes(keyframes, "scale", 1)).toBeCloseTo(0.5, 5);
  });

  it("selects the correct segment across three or more keyframes on the same property", () => {
    const keyframes = [kf("rotation", 0, 0), kf("rotation", 1, 90), kf("rotation", 2, 0)];
    expect(interpolateKeyframes(keyframes, "rotation", 0.5)).toBe(45);
    expect(interpolateKeyframes(keyframes, "rotation", 1.5)).toBe(45);
  });
});

describe("buildKeyframeExpr", () => {
  it("returns the default value verbatim when the property has no keyframes", () => {
    expect(buildKeyframeExpr([], "opacity", 1)).toBe("1");
  });

  it("returns a constant when only one keyframe touches the property", () => {
    expect(buildKeyframeExpr([kf("scale", 5, 2)], "scale", 1)).toBe("2");
  });

  it("builds a nested if() expression bracketing every segment boundary", () => {
    const expr = buildKeyframeExpr([kf("opacity", 0, 0), kf("opacity", 2, 1)], "opacity", 1);
    expect(expr).toContain("if(lt(t,0)");
    expect(expr).toContain("if(lt(t,2)");
    expect(expr).toContain("t-0");
  });

  it("embeds the correct easing function for a non-linear segment", () => {
    const expr = buildKeyframeExpr([kf("scale", 0, 0, "ease_in"), kf("scale", 1, 1, "ease_in")], "scale", 1);
    expect(expr).toContain("pow(");
  });
});
