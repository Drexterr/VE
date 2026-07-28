import { describe, expect, it } from "vitest";
import { buildTransitionChain } from "./transitions.js";

describe("buildTransitionChain", () => {
  it("returns the single clip's own labels unchanged when there's only one clip", () => {
    const { filters, videoLabel, audioLabel } = buildTransitionChain([{ vLabel: "v0", aLabel: "a0", durationSec: 5 }]);
    expect(filters).toHaveLength(0);
    expect(videoLabel).toBe("v0");
    expect(audioLabel).toBe("a0");
  });

  it("hard-cuts (plain concat) between clips with no transition", () => {
    const { filters } = buildTransitionChain([
      { vLabel: "v0", aLabel: "a0", durationSec: 5 },
      { vLabel: "v1", aLabel: "a1", durationSec: 3 },
    ]);
    expect(filters).toHaveLength(1);
    expect(filters[0]).toContain("concat=n=2:v=1:a=1");
    expect(filters[0]).not.toContain("xfade");
  });

  it("compiles a fade/crossfade transitionIn to xfade+acrossfade with the correct offset", () => {
    const { filters, videoLabel, audioLabel } = buildTransitionChain([
      { vLabel: "v0", aLabel: "a0", durationSec: 5 },
      { vLabel: "v1", aLabel: "a1", durationSec: 3, transitionIn: { type: "crossfade", duration_sec: 1 } },
    ]);
    expect(filters.some((f) => f.includes("xfade=transition=fade:duration=1:offset=4"))).toBe(true); // offset = 5 - 1
    expect(filters.some((f) => f.includes("acrossfade=d=1"))).toBe(true);
    expect(videoLabel).toBe("xv1");
    expect(audioLabel).toBe("xa1");
  });

  it("falls back to a hard cut when the transition duration doesn't fit either adjacent clip", () => {
    const { filters } = buildTransitionChain([
      { vLabel: "v0", aLabel: "a0", durationSec: 5 },
      { vLabel: "v1", aLabel: "a1", durationSec: 3, transitionIn: { type: "crossfade", duration_sec: 10 } }, // longer than both clips
    ]);
    expect(filters.some((f) => f.includes("xfade"))).toBe(false);
    expect(filters[0]).toContain("concat=n=2:v=1:a=1");
  });

  it("falls back to a hard cut for an unrecognized transition type", () => {
    const { filters } = buildTransitionChain([
      { vLabel: "v0", aLabel: "a0", durationSec: 5 },
      { vLabel: "v1", aLabel: "a1", durationSec: 3, transitionIn: { type: "wipe", duration_sec: 0.5 } },
    ]);
    expect(filters.some((f) => f.includes("xfade"))).toBe(false);
  });

  it("chains three clips, tracking cumulative duration correctly across a crossfade", () => {
    const { filters, videoLabel } = buildTransitionChain([
      { vLabel: "v0", aLabel: "a0", durationSec: 4 },
      { vLabel: "v1", aLabel: "a1", durationSec: 4, transitionIn: { type: "fade", duration_sec: 1 } }, // cumulative after: 4+4-1=7
      { vLabel: "v2", aLabel: "a2", durationSec: 2 }, // hard cut, no transition
    ]);
    expect(filters.some((f) => f.includes("xfade=transition=fade:duration=1:offset=3"))).toBe(true); // offset = 4 - 1
    expect(filters[filters.length - 1]).toContain("concat=n=2:v=1:a=1");
    expect(videoLabel).toBe("cv2");
  });
});
