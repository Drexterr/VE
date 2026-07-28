import type { Transition } from "@reels/edl-schema";

/**
 * FR-16 gap fix: `add_transition` has been a validated Operation since Phase 1 — the agent could
 * always call it, and it always set `clip.transitions.in`/`.out` — but `compile.ts` never once
 * read that field; every render silently hard-cut between clips regardless of what the EDL said.
 * This is the same category of bug `apply_effect` fixed in Phase 2 (ADR-015): a tool call that
 * validated and "applied" but had no path to actually influence a render.
 *
 * `fade`/`crossfade` transition types compile to ffmpeg's `xfade`+`acrossfade` filter pair
 * (a true overlapping dissolve, not a fade-through-black). Any other/unrecognized transition
 * type falls back to a plain hard cut — same "report what we can actually classify, not what we
 * can't" honesty as effects.ts's transition-type note in the Phase 3 reference-analyzer.
 */

export type ClipRenderInfo = {
  vLabel: string;
  aLabel: string;
  durationSec: number;
  transitionIn?: Transition;
};

function isRenderableCrossfade(transition: Transition | undefined, clipDurationSec: number, precedingDurationSec: number): boolean {
  if (!transition) return false;
  if (transition.type !== "fade" && transition.type !== "crossfade") return false;
  // xfade needs the overlap to fit inside BOTH clips it's blending, or the offset/duration
  // math goes negative — fall back to a hard cut rather than emit a filtergraph ffmpeg will
  // reject.
  return transition.duration_sec > 0 && transition.duration_sec < clipDurationSec && transition.duration_sec < precedingDurationSec;
}

/**
 * Reduces a sequence of already-processed per-clip video/audio labels into one video + one audio
 * label, honoring each clip's `transitionIn` where it's a renderable crossfade and hard-cutting
 * (ffmpeg `concat`) otherwise. Mirrors the single `concat=n=N` call this replaced, but pairwise,
 * since `xfade`/`acrossfade` only operate on two inputs at a time.
 */
export function buildTransitionChain(clips: ClipRenderInfo[]): { filters: string[]; videoLabel: string; audioLabel: string } {
  if (clips.length === 0) throw new Error("buildTransitionChain requires at least one clip");

  const filters: string[] = [];
  let videoLabel = clips[0].vLabel;
  let audioLabel = clips[0].aLabel;
  let cumulativeDurationSec = clips[0].durationSec;

  for (let i = 1; i < clips.length; i++) {
    const clip = clips[i];

    if (isRenderableCrossfade(clip.transitionIn, clip.durationSec, cumulativeDurationSec)) {
      const dur = clip.transitionIn!.duration_sec;
      const offset = cumulativeDurationSec - dur;
      const nextVideoLabel = `xv${i}`;
      const nextAudioLabel = `xa${i}`;
      filters.push(`[${videoLabel}][${clip.vLabel}]xfade=transition=fade:duration=${dur}:offset=${offset}[${nextVideoLabel}]`);
      filters.push(`[${audioLabel}][${clip.aLabel}]acrossfade=d=${dur}[${nextAudioLabel}]`);
      videoLabel = nextVideoLabel;
      audioLabel = nextAudioLabel;
      cumulativeDurationSec = cumulativeDurationSec + clip.durationSec - dur; // xfade overlaps by `dur`
    } else {
      const nextVideoLabel = `cv${i}`;
      const nextAudioLabel = `ca${i}`;
      // concat's v=1:a=1 expects each segment's (video, audio) pair together, not all videos
      // then all audios — confirmed live: the wrong order produced "Media type mismatch...
      // (video) and ... (audio)" from ffmpeg's filter linker.
      filters.push(
        `[${videoLabel}][${audioLabel}][${clip.vLabel}][${clip.aLabel}]concat=n=2:v=1:a=1[${nextVideoLabel}][${nextAudioLabel}]`,
      );
      videoLabel = nextVideoLabel;
      audioLabel = nextAudioLabel;
      cumulativeDurationSec += clip.durationSec;
    }
  }

  return { filters, videoLabel, audioLabel };
}
