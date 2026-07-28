import type { Effect } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import { averageSpeed, buildEffectFilters, resolveLutFilter } from "./effects.js";

describe("resolveLutFilter", () => {
  it("resolves a known preset id to its filter string", () => {
    expect(resolveLutFilter("bw")).toBe("hue=s=0");
  });

  it("falls back to the vivid default for an unrecognized preset id, rather than a silent no-op", () => {
    expect(resolveLutFilter("some-preset-that-does-not-exist")).toBe(resolveLutFilter("vivid"));
  });
});

describe("averageSpeed", () => {
  it("returns 1 (no-op) for an empty curve", () => {
    expect(averageSpeed([])).toBe(1);
  });

  it("averages a multi-point curve", () => {
    expect(averageSpeed([{ time_sec: 0, speed: 0.5 }, { time_sec: 1, speed: 1.5 }])).toBe(1);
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
