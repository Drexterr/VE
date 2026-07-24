import { randomUUID } from "node:crypto";
import type { Clip } from "@reels/edl-schema";

// FR-8: word-level transcript -> a caption track's clips. Pure/no I/O so it's cheap to test
// exhaustively and swap grouping strategy later without touching callers.

export type Word = { word: string; start_sec: number; end_sec: number };

export type CaptionOptions = {
  /** Reels "pop-on" convention favors short bursts, not full sentences. */
  maxWordsPerCaption?: number;
  /** A pause this long forces a new caption card even under maxWordsPerCaption. */
  pauseBreakSec?: number;
  stylePreset?: string;
};

const DEFAULTS: Required<CaptionOptions> = {
  maxWordsPerCaption: 5,
  pauseBreakSec: 0.6,
  stylePreset: "bold_pop_on",
};

/**
 * Groups transcript words into caption clips. Each clip's start_time_sec/duration is expressed
 * in source-media time (matches how apps/api/src/services/render/compile.ts already reads
 * caption clips: start_time_sec + (out_point_sec - in_point_sec) as the drawtext display
 * window) — valid for Phase 0's straight-through render. Once presets/agent re-sequence clips
 * (Phase 1+), caption timing will need to be remapped onto the new timeline alongside the
 * source clips it was generated from, not treated as fixed.
 */
export function buildCaptionClips(words: Word[], opts: CaptionOptions = {}): Clip[] {
  const { maxWordsPerCaption, pauseBreakSec, stylePreset } = { ...DEFAULTS, ...opts };

  const clips: Clip[] = [];
  let group: Word[] = [];

  const flushGroup = () => {
    if (group.length === 0) return;
    const start = group[0].start_sec;
    const end = group[group.length - 1].end_sec;
    clips.push({
      id: randomUUID(),
      media_id: null,
      in_point_sec: 0,
      out_point_sec: Math.max(end - start, 0.1), // guard against zero-length cards on ASR jitter
      start_time_sec: start,
      effects: [],
      keyframes: [],
      text: { text: group.map((w) => w.word).join(" "), style_preset: stylePreset },
    });
    group = [];
  };

  for (const word of words) {
    const prev = group[group.length - 1];
    if (prev) {
      const gap = word.start_sec - prev.end_sec;
      if (gap > pauseBreakSec || group.length >= maxWordsPerCaption) flushGroup();
    }
    group.push(word);
  }
  flushGroup();

  return clips;
}
