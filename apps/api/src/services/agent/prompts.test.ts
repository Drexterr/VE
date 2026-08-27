import { emptyEDL } from "@reels/edl-schema";
import { describe, expect, it } from "vitest";
import type { MediaAnalysisRow } from "../../repositories/media_analysis.js";
import type { MediaRow } from "../../repositories/media.js";
import { buildUserPrompt } from "./prompts.js";

const media: MediaRow = {
  id: "media-1",
  project_id: "project-1",
  storage_key: "media-1.mp4",
  duration_sec: 10,
  status: "ready",
  error_msg: null,
  proxy_key: null,
  thumbnail_key: null,
  waveform_peaks: null,
  faces: null,
};

// ADR-020: vision_tags.py went from a stub (every clip "b_roll" for its whole duration) to a
// real per-scene classifier — but that fix is only as good as the agent actually seeing the
// result. buildUserPrompt previously never read analysis.tags at all.
describe("buildUserPrompt — visual content tags (ADR-020)", () => {
  it("includes real per-scene visual tags in the media summary when analysis has them", () => {
    const analysis: MediaAnalysisRow = {
      media_id: "media-1",
      transcript: [],
      scenes: [],
      tags: [
        { start_sec: 0, end_sec: 4, tag: "talking_head" },
        { start_sec: 4, end_sec: 10, tag: "action" },
      ],
      beats: null,
      faces: [],
      waveform_peaks: null,
    };

    const prompt = buildUserPrompt({
      prompt: "make a hype reel",
      media: [media],
      analysisByMediaId: new Map([["media-1", analysis]]),
      currentEDL: emptyEDL(),
    });

    expect(prompt).toContain("visual content per scene");
    expect(prompt).toContain("talking_head");
    expect(prompt).toContain("action");
    expect(prompt).toContain("0-4s");
  });

  it("says visual content isn't classified yet rather than silently omitting the field when analysis has no tags", () => {
    const analysis: MediaAnalysisRow = {
      media_id: "media-1",
      transcript: [],
      scenes: [],
      tags: [],
      beats: null,
      faces: [],
      waveform_peaks: null,
    };

    const prompt = buildUserPrompt({
      prompt: "make a hype reel",
      media: [media],
      analysisByMediaId: new Map([["media-1", analysis]]),
      currentEDL: emptyEDL(),
    });

    expect(prompt).toContain("visual content per scene: not yet classified");
  });
});
