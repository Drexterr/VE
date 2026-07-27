import { describe, expect, it } from "vitest";
import {
  clampNonNegative,
  clipDurationSec,
  computeMove,
  computeTrimLeft,
  computeTrimRight,
  pixelsToSeconds,
  secondsToPixels,
} from "./geometry.js";

describe("secondsToPixels / pixelsToSeconds", () => {
  it("round-trips", () => {
    expect(pixelsToSeconds(secondsToPixels(3.5, 40), 40)).toBeCloseTo(3.5, 5);
  });
});

describe("clipDurationSec", () => {
  it("is out minus in", () => {
    expect(clipDurationSec({ in_point_sec: 2, out_point_sec: 5 })).toBe(3);
  });
});

describe("clampNonNegative", () => {
  it("floors at 0", () => {
    expect(clampNonNegative(-5)).toBe(0);
    expect(clampNonNegative(5)).toBe(5);
  });
});

describe("computeMove", () => {
  it("shifts start time by the dragged distance", () => {
    expect(computeMove(2, 40, 40).new_start_time_sec).toBeCloseTo(3, 5); // +40px at 40px/s = +1s
  });

  it("never goes negative even if dragged far left", () => {
    expect(computeMove(1, -1000, 40).new_start_time_sec).toBe(0);
  });
});

describe("computeTrimLeft", () => {
  it("moves in_point right when dragging the left handle right", () => {
    const result = computeTrimLeft(0, 5, 40, 40); // +1s
    expect(result.new_in).toBeCloseTo(1, 5);
    expect(result.new_out).toBe(5);
  });

  it("never lets in_point cross out_point (min clip duration enforced)", () => {
    const result = computeTrimLeft(0, 5, 10000, 40); // absurdly far right
    expect(result.new_in).toBeLessThan(result.new_out);
  });
});

describe("computeTrimRight", () => {
  it("moves out_point left when dragging the right handle left", () => {
    const result = computeTrimRight(0, 5, -40, 40); // -1s
    expect(result.new_out).toBeCloseTo(4, 5);
    expect(result.new_in).toBe(0);
  });

  it("never lets out_point cross in_point (min clip duration enforced)", () => {
    const result = computeTrimRight(0, 5, -10000, 40);
    expect(result.new_out).toBeGreaterThan(result.new_in);
  });
});
