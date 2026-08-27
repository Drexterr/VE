import { describe, expect, it } from "vitest";
import {
  clampNonNegative,
  clipDurationSec,
  computeMove,
  computeRippleShifts,
  computeTrimLeft,
  computeTrimRight,
  findSnapTarget,
  pixelsToSeconds,
  secondsToPixels,
  sliceWaveformPeaks,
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
    const result = computeTrimLeft(0, 5, 10, 40, 40); // +1s
    expect(result.new_in).toBeCloseTo(1, 5);
    expect(result.new_out).toBe(5);
  });

  it("never lets in_point cross out_point (min clip duration enforced)", () => {
    const result = computeTrimLeft(0, 5, 10, 10000, 40); // absurdly far right
    expect(result.new_in).toBeLessThan(result.new_out);
  });

  // The real bug this fix closes: start_time_sec has to move by the exact same delta as
  // in_point_sec, or the clip's END silently shifts too even though only the left handle moved.
  it("shifts start_time_sec by the same delta as in_point_sec, keeping the clip's END anchored", () => {
    const result = computeTrimLeft(0, 5, 10, 40, 40); // originalStartSec=10, +1s drag
    expect(result.new_start_time_sec).toBeCloseTo(11, 5); // 10 + 1
    // end = start + (out - in) = 11 + (5 - 1) = 15, same as the untrimmed end (10 + (5-0) = 15)
    expect(result.new_start_time_sec + (result.new_out - result.new_in)).toBeCloseTo(15, 5);
  });

  it("shifts start_time_sec backward (extending in_point earlier) symmetrically", () => {
    const result = computeTrimLeft(2, 5, 10, -40, 40); // in=2, drag left 1s -> new_in=1
    expect(result.new_in).toBeCloseTo(1, 5);
    expect(result.new_start_time_sec).toBeCloseTo(9, 5); // 10 + (1 - 2) = 9
  });

  it("never lets start_time_sec go negative", () => {
    const result = computeTrimLeft(2, 5, 0.5, -10000, 40); // originalStartSec=0.5, huge left drag
    expect(result.new_start_time_sec).toBe(0);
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

describe("sliceWaveformPeaks", () => {
  // 10 buckets spanning a 10s media item — bucket i covers second i.
  const peaks = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

  it("returns the requested number of bars", () => {
    expect(sliceWaveformPeaks(peaks, 10, 0, 10, 5)).toHaveLength(5);
  });

  it("slices to the clip's trim window, not the full media", () => {
    // [2,4) of a 10s/10-bucket media -> buckets [2,3], i.e. values 0.2 and 0.3
    const bars = sliceWaveformPeaks(peaks, 10, 2, 4, 2);
    expect(bars[0]).toBeCloseTo(0.2, 5);
    expect(bars[1]).toBeCloseTo(0.3, 5);
  });

  it("a full-media clip covers the whole array (min and max present)", () => {
    const bars = sliceWaveformPeaks(peaks, 10, 0, 10, 10);
    expect(Math.min(...bars)).toBeCloseTo(0, 5);
    expect(Math.max(...bars)).toBeCloseTo(0.9, 5);
  });

  it("returns an empty array for an empty peaks input, not a crash", () => {
    expect(sliceWaveformPeaks([], 10, 0, 5, 20)).toEqual([]);
  });

  it("returns an empty array for a zero/negative media duration, not a crash (NaN/Infinity index math)", () => {
    expect(sliceWaveformPeaks(peaks, 0, 0, 5, 20)).toEqual([]);
  });

  it("each bar is the max within its sub-bucket, not an average (a waveform should show peaks, not smear them)", () => {
    const bars = sliceWaveformPeaks(peaks, 10, 0, 10, 1); // everything into one bar
    expect(bars[0]).toBeCloseTo(0.9, 5); // the single loudest bucket in the whole clip
  });
});

describe("findSnapTarget", () => {
  it("returns the nearest candidate within the threshold", () => {
    expect(findSnapTarget(5.1, [2, 5, 8], 0.5)).toBe(5);
  });

  it("returns null when nothing is within the threshold", () => {
    expect(findSnapTarget(5.6, [2, 8], 0.5)).toBeNull();
  });

  it("picks the closer of two candidates both within threshold", () => {
    // 4.8 is 0.3 away, 5.3 is 0.2 away — 5.3 wins.
    expect(findSnapTarget(5.1, [4.8, 5.3], 0.5)).toBeCloseTo(5.3, 5);
  });

  it("an empty candidate list never snaps", () => {
    expect(findSnapTarget(5, [], 1)).toBeNull();
  });
});

describe("computeRippleShifts", () => {
  const clips = [
    { id: "a", start_time_sec: 0 },
    { id: "b", start_time_sec: 3 },
    { id: "c", start_time_sec: 6 },
  ];

  it("shifts every clip starting at or after the boundary by deltaSec, excluding the dragged clip itself", () => {
    const shifts = computeRippleShifts(clips, "a", 3, 1.5);
    expect(shifts).toEqual([
      { id: "b", new_start_time_sec: 4.5 },
      { id: "c", new_start_time_sec: 7.5 },
    ]);
  });

  it("leaves clips before the boundary untouched", () => {
    const shifts = computeRippleShifts(clips, "b", 6, 2);
    expect(shifts).toEqual([{ id: "c", new_start_time_sec: 8 }]);
  });

  it("returns an empty array for a zero shift (no-op trim)", () => {
    expect(computeRippleShifts(clips, "a", 3, 0)).toEqual([]);
  });

  it("never shifts a clip's start below 0", () => {
    const shifts = computeRippleShifts(clips, "a", 0, -10);
    expect(shifts.every((s) => s.new_start_time_sec >= 0)).toBe(true);
  });
});
