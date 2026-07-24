import type { Word } from "../captions/build.js";

// Phase 0 "smart assist" (ROADMAP.md): rank scenes with a cheap heuristic, no LLM involved.
// Speech density is the proxy for "something is happening here" — a talking segment is more
// likely to matter for a highlight reel than a silent static shot. Reordering footage for
// narrative effect is explicitly Phase 1+ agent territory; this only *selects*, in original
// chronological order.

export type Scene = { start_sec: number; end_sec: number };
export type ScoredScene = Scene & { score: number };

function wordCountInScene(scene: Scene, words: Word[]): number {
  return words.filter((w) => w.start_sec >= scene.start_sec && w.start_sec < scene.end_sec).length;
}

export function scoreScenes(scenes: Scene[], words: Word[]): ScoredScene[] {
  return scenes.map((scene) => {
    const duration = Math.max(scene.end_sec - scene.start_sec, 0.01);
    const speechDensity = wordCountInScene(scene, words) / duration;
    return { ...scene, score: speechDensity };
  });
}

/**
 * Greedily selects the highest-scoring scenes until their combined duration reaches
 * `targetDurationSec` (or scenes run out), then returns the selection back in chronological
 * order — the output is a subset of the original footage, not a reordering of it.
 */
export function selectHighlights(scenes: Scene[], words: Word[], targetDurationSec: number): Scene[] {
  const ranked = [...scoreScenes(scenes, words)].sort((a, b) => b.score - a.score);

  const selected: ScoredScene[] = [];
  let totalDuration = 0;
  for (const scene of ranked) {
    if (totalDuration >= targetDurationSec) break;
    selected.push(scene);
    totalDuration += scene.end_sec - scene.start_sec;
  }

  return selected
    .sort((a, b) => a.start_sec - b.start_sec)
    .map(({ score: _score, ...scene }) => scene);
}

/**
 * Once scenes are selected and concatenated back-to-back on a new timeline, any transcript
 * words that fall inside them need to move from source-media time to timeline time. Words
 * outside every selected scene (cut footage) are dropped. `scenes` must be chronologically
 * ordered, as returned by `selectHighlights`.
 */
export function remapWordsToTimeline(words: Word[], scenes: Scene[]): Word[] {
  const remapped: Word[] = [];
  let cursor = 0;

  for (const scene of scenes) {
    const offset = cursor - scene.start_sec;
    for (const w of words) {
      if (w.start_sec >= scene.start_sec && w.end_sec <= scene.end_sec) {
        remapped.push({ word: w.word, start_sec: w.start_sec + offset, end_sec: w.end_sec + offset });
      }
    }
    cursor += scene.end_sec - scene.start_sec;
  }

  return remapped.sort((a, b) => a.start_sec - b.start_sec);
}
