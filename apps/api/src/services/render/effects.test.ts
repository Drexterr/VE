import type { Effect } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { buildEffectFilters, buildSpeedRampSegments, resolveLutFilter, totalRampedDurationSec } from "./effects.js";

describe("resolveLutFilter", () => {
  it("resolves a known preset id to its filter string", () => {
    expect(resolveLutFilter("bw")).toBe("hue=s=0");
  });

  it("falls back to the vivid default for an unrecognized preset id, rather than a silent no-op", () => {
    expect(resolveLutFilter("some-preset-that-does-not-exist")).toBe(resolveLutFilter("vivid"));
  });
});

// ADR-022: replaced averageSpeed's single flattened factor with real segment-level ramping.
describe("buildSpeedRampSegments", () => {
  it("returns a single speed-1 segment for an empty curve (no-op)", () => {
    expect(buildSpeedRampSegments([], 5)).toEqual([{ startSec: 0, endSec: 5, speed: 1 }]);
  });

  it("a curve spanning the whole clip produces one segment per breakpoint pair, not a flattened average", () => {
    const segments = buildSpeedRampSegments(
      [
        { time_sec: 0, speed: 0.5 },
        { time_sec: 2, speed: 2 },
        { time_sec: 4, speed: 0.5 },
      ],
      4,
    );
    expect(segments).toHaveLength(2);
    expect(segments[0]).toEqual({ startSec: 0, endSec: 2, speed: 1.25 }); // avg(0.5, 2)
    expect(segments[1]).toEqual({ startSec: 2, endSec: 4, speed: 1.25 }); // avg(2, 0.5)
  });

  it("extends the first point backward to 0 and the last point forward to clipDurationSec when the curve doesn't already cover the whole clip", () => {
    const segments = buildSpeedRampSegments([{ time_sec: 1, speed: 2 }], 3);
    expect(segments).toEqual([
      { startSec: 0, endSec: 1, speed: 2 },
      { startSec: 1, endSec: 3, speed: 2 },
    ]);
  });

  it("sorts an out-of-order curve before building segments", () => {
    const segments = buildSpeedRampSegments(
      [
        { time_sec: 2, speed: 2 },
        { time_sec: 0, speed: 1 },
      ],
      2,
    );
    expect(segments).toEqual([{ startSec: 0, endSec: 2, speed: 1.5 }]);
  });

  it("clamps segment speed to the supported 0.25..4 range", () => {
    const segments = buildSpeedRampSegments(
      [
        { time_sec: 0, speed: 0.01 },
        { time_sec: 1, speed: 0.01 },
      ],
      1,
    );
    expect(segments[0].speed).toBe(0.25);
  });
});

describe("totalRampedDurationSec", () => {
  it("equals the original duration when every segment plays at speed 1", () => {
    expect(totalRampedDurationSec([{ startSec: 0, endSec: 4, speed: 1 }])).toBe(4);
  });

  it("halves the duration for a whole-clip 2x speed-up", () => {
    expect(totalRampedDurationSec([{ startSec: 0, endSec: 4, speed: 2 }])).toBe(2);
  });

  it("sums per-segment output durations for a multi-segment ramp", () => {
    // [0,2) at 2x -> 1s output; [2,4) at 0.5x -> 4s output; total 5s from a 4s source clip.
    const total = totalRampedDurationSec([
      { startSec: 0, endSec: 2, speed: 2 },
      { startSec: 2, endSec: 4, speed: 0.5 },
    ]);
    expect(total).toBe(5);
  });
});

describe("buildEffectFilters", () => {
  it("returns the input label unchanged when there are no effects", () => {
    const { filters, outputLabel } = buildEffectFilters([], "v0", "v0", 5);
    expect(filters).toHaveLength(0);
    expect(outputLabel).toBe("v0");
  });

  it("chains multiple effects, each stage reading the previous stage's output label", () => {
    const effects: Effect[] = [{ type: "blur", amount: 0.5 }, { type: "vignette", amount: 0.3 }];
    const { filters, outputLabel } = buildEffectFilters(effects, "v0", "v0", 5);
    expect(filters).toHaveLength(2);
    expect(filters[0]).toContain("[v0]gblur");
    expect(filters[1]).toContain("vignette");
    expect(outputLabel).not.toBe("v0");
    expect(filters[1]).toContain(filters[0].match(/\[(v0_e0)\]$/)![1]); // stage 1 consumes stage 0's output label
  });

  it("builds a 3-way concat for freeze_frame, holding the frame for the requested duration", () => {
    const effects: Effect[] = [{ type: "freeze_frame", at_sec: 2, duration_sec: 1.5 }];
    const { filters, outputLabel } = buildEffectFilters(effects, "v0", "v0", 5);
    const combined = filters.join(";");
    expect(combined).toContain("concat=n=3:v=1:a=0");
    expect(combined).toContain("trim=duration=1.5");
    expect(outputLabel).toBe("v0_e0");
  });

  it("skips speed_ramp, split_screen, and drop_shadow — not applicable in this video-only chain", () => {
    const effects: Effect[] = [
      { type: "speed_ramp", curve: [{ time_sec: 0, speed: 2 }] },
      { type: "split_screen", layout: "pip" },
      { type: "drop_shadow" },
    ];
    const { filters, outputLabel } = buildEffectFilters(effects, "v0", "v0", 5);
    expect(filters).toHaveLength(0);
    expect(outputLabel).toBe("v0");
  });

  it("builds a duotone geq expression from the two configured hex colors", () => {
    const effects: Effect[] = [{ type: "duotone", color_a: "#000000", color_b: "#FFFFFF" }];
    const { filters } = buildEffectFilters(effects, "v0", "v0", 5);
    expect(filters[0]).toContain("geq=");
    expect(filters[0]).toContain("format=gray");
  });
});
