import { describe, expect, it } from "vitest";
import { buildVolumeEnvelopeExpr } from "./audio-mix.js";

describe("buildVolumeEnvelopeExpr", () => {
  it("defaults to full volume (no ducking) when there are no envelope points", () => {
    expect(buildVolumeEnvelopeExpr([])).toBe("1");
  });

  it("returns a constant when only one point is given", () => {
    expect(buildVolumeEnvelopeExpr([{ time_sec: 3, volume: 0.4 }])).toBe("0.4");
  });

  it("builds a ramp between two points bracketed by if(lt(t,...))", () => {
    const expr = buildVolumeEnvelopeExpr([
      { time_sec: 0, volume: 1 },
      { time_sec: 2, volume: 0.2 },
    ]);
    expect(expr).toContain("if(lt(t,0)");
    expect(expr).toContain("if(lt(t,2)");
    expect(expr).toContain("t-0");
  });

  it("sorts out-of-order points before building segments", () => {
    const unordered = buildVolumeEnvelopeExpr([
      { time_sec: 2, volume: 0.2 },
      { time_sec: 0, volume: 1 },
    ]);
    const ordered = buildVolumeEnvelopeExpr([
      { time_sec: 0, volume: 1 },
      { time_sec: 2, volume: 0.2 },
    ]);
    expect(unordered).toBe(ordered);
  });
});
