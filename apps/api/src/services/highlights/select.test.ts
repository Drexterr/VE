import { describe, expect, it } from "vitest";
import type { Word } from "../captions/build.js";
import { remapWordsToTimeline, scoreScenes, selectHighlights, type Scene } from "./select.js";

describe("scoreScenes", () => {
  it("scores a silent scene as 0", () => {
    const scenes: Scene[] = [{ start_sec: 0, end_sec: 5 }];
    expect(scoreScenes(scenes, [])[0].score).toBe(0);
  });

  it("scores denser speech higher than sparse speech, per second", () => {
    const scenes: Scene[] = [
      { start_sec: 0, end_sec: 10 }, // 2 words / 10s
      { start_sec: 10, end_sec: 12 }, // 4 words / 2s — much denser
    ];
    const words: Word[] = [
      { word: "a", start_sec: 1, end_sec: 1.2 },
      { word: "b", start_sec: 2, end_sec: 2.2 },
      { word: "c", start_sec: 10.1, end_sec: 10.3 },
      { word: "d", start_sec: 10.5, end_sec: 10.7 },
      { word: "e", start_sec: 10.9, end_sec: 11.1 },
      { word: "f", start_sec: 11.3, end_sec: 11.5 },
    ];
    const scored = scoreScenes(scenes, words);
    expect(scored[1].score).toBeGreaterThan(scored[0].score);
  });
});

describe("selectHighlights", () => {
  const words: Word[] = [
    { word: "x", start_sec: 21, end_sec: 21.2 },
    { word: "y", start_sec: 21.5, end_sec: 21.8 },
  ];
  const scenes: Scene[] = [
    { start_sec: 0, end_sec: 10 }, // silent
    { start_sec: 10, end_sec: 20 }, // silent
    { start_sec: 20, end_sec: 25 }, // has speech — highest density
  ];

  it("returns an empty selection for no scenes", () => {
    expect(selectHighlights([], [], 10)).toEqual([]);
  });

  it("prioritizes higher-speech-density scenes within the target duration budget", () => {
    const result = selectHighlights(scenes, words, 5); // budget only fits one scene
    expect(result).toEqual([{ start_sec: 20, end_sec: 25 }]);
  });

  it("returns selections in chronological order, not score order", () => {
    const result = selectHighlights(scenes, words, 15); // fits the speech scene + one silent scene
    const starts = result.map((s) => s.start_sec);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it("returns every scene once the budget exceeds total footage duration", () => {
    const result = selectHighlights(scenes, words, 1000);
    expect(result).toHaveLength(3);
  });
});

describe("remapWordsToTimeline", () => {
  it("shifts a word from source time onto the concatenated timeline", () => {
    // scene [20,25) becomes the timeline's first (and only) segment, so word at source 21.0
    // should land at timeline 1.0
    const words = [{ word: "hi", start_sec: 21.0, end_sec: 21.3 }];
    const scenes: Scene[] = [{ start_sec: 20, end_sec: 25 }];
    const [remapped] = remapWordsToTimeline(words, scenes);
    expect(remapped.start_sec).toBeCloseTo(1.0, 5);
    expect(remapped.end_sec).toBeCloseTo(1.3, 5);
  });

  it("drops words that fall outside every selected scene", () => {
    const words = [
      { word: "kept", start_sec: 21.0, end_sec: 21.3 },
      { word: "cut", start_sec: 5.0, end_sec: 5.3 }, // not inside the [20,25) scene
    ];
    const scenes: Scene[] = [{ start_sec: 20, end_sec: 25 }];
    const remapped = remapWordsToTimeline(words, scenes);
    expect(remapped.map((w) => w.word)).toEqual(["kept"]);
  });

  it("offsets the second selected scene by the first scene's duration", () => {
    const words = [
      { word: "first", start_sec: 1.0, end_sec: 1.3 }, // inside scene [0,10)
      { word: "second", start_sec: 21.0, end_sec: 21.3 }, // inside scene [20,25)
    ];
    const scenes: Scene[] = [
      { start_sec: 0, end_sec: 10 },
      { start_sec: 20, end_sec: 25 },
    ];
    const remapped = remapWordsToTimeline(words, scenes);
    expect(remapped.find((w) => w.word === "first")?.start_sec).toBeCloseTo(1.0, 5);
    // second scene starts at cumulative 10s on the timeline, word was 1.0s into that scene
    expect(remapped.find((w) => w.word === "second")?.start_sec).toBeCloseTo(11.0, 5);
  });
});
