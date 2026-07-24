import { describe, expect, it } from "vitest";
import { buildCaptionClips, type Word } from "./build.js";

function word(w: string, start: number, end: number): Word {
  return { word: w, start_sec: start, end_sec: end };
}

describe("buildCaptionClips", () => {
  it("returns no clips for an empty transcript", () => {
    expect(buildCaptionClips([])).toEqual([]);
  });

  it("breaks a caption card once maxWordsPerCaption is reached", () => {
    const words = [
      word("this", 0, 0.2),
      word("is", 0.2, 0.4),
      word("a", 0.4, 0.5),
      word("fast", 0.5, 0.7),
      word("hook", 0.7, 0.9),
      word("line", 0.9, 1.1),
    ];
    const clips = buildCaptionClips(words, { maxWordsPerCaption: 5, pauseBreakSec: 10 });
    expect(clips).toHaveLength(2);
    expect(clips[0].text?.text).toBe("this is a fast hook");
    expect(clips[1].text?.text).toBe("line");
  });

  it("breaks a caption card on a long pause even under the word limit", () => {
    const words = [word("hey", 0, 0.3), word("wait", 2.0, 2.3)]; // 1.7s gap
    const clips = buildCaptionClips(words, { maxWordsPerCaption: 10, pauseBreakSec: 0.6 });
    expect(clips).toHaveLength(2);
    expect(clips[0].text?.text).toBe("hey");
    expect(clips[1].text?.text).toBe("wait");
  });

  it("each clip's start_time_sec matches its first word and duration spans to the last word", () => {
    const words = [word("one", 1.0, 1.2), word("two", 1.2, 1.5)];
    const [clip] = buildCaptionClips(words, { maxWordsPerCaption: 5, pauseBreakSec: 10 });
    expect(clip.start_time_sec).toBe(1.0);
    expect(clip.in_point_sec).toBe(0);
    expect(clip.out_point_sec).toBeCloseTo(0.5, 5);
  });

  it("produces caption clips that pass EDL schema validation", async () => {
    const { ClipSchema } = await import("@reels/edl-schema");
    const words = [word("valid", 0, 0.3)];
    const [clip] = buildCaptionClips(words);
    expect(ClipSchema.safeParse(clip).success).toBe(true);
  });
});
