import type { Effect } from "@reels/edl-schema";

/**
 * FR-16's "full effect stack." `lut` presets are approximated with `eq`/`colorbalance` combos —
 * there's no actual 3D LUT file library yet (ADR-006 says presets should be data; a real LUT
 * library is a follow-on, not a Phase 2 blocker for having the *mechanism* work end-to-end).
 * Unknown preset ids fall back to a visible default rather than silently no-op'ing, since a
 * silent no-op would look like the feature is broken rather than like an unrecognized id.
 */
const LUT_PRESETS: Record<string, string> = {
  vivid: "eq=saturation=1.4:contrast=1.15:brightness=0.02",
  moody: "eq=saturation=0.8:contrast=1.1:brightness=-0.03,colorbalance=rs=-0.05:bs=0.08",
  warm: "colorbalance=rm=0.08:gm=0.02:bm=-0.06",
  cool: "colorbalance=rm=-0.06:gm=0:bm=0.08",
  bw: "hue=s=0",
};

export function resolveLutFilter(presetId: string): string {
  return LUT_PRESETS[presetId] ?? LUT_PRESETS.vivid;
}

export function averageSpeed(curve: Array<{ time_sec: number; speed: number }>): number {
  if (curve.length === 0) return 1;
  return curve.reduce((acc, p) => acc + p.speed, 0) / curve.length;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").padEnd(6, "0");
  return [parseInt(clean.slice(0, 2), 16) || 0, parseInt(clean.slice(2, 4), 16) || 0, parseInt(clean.slice(4, 6), 16) || 0];
}

/**
 * Builds the ffmpeg filter chain for a clip's non-keyframe, non-chroma-key video effects, in
 * effect-array order, operating on the clip's own local timeline (post trim/setpts, pre
 * scale-to-canvas). `speed_ramp` is intentionally skipped here — it has to touch the audio
 * branch too (atempo), so compile.ts handles it alongside the audio filters instead of inside
 * this video-only chain. `split_screen` is deliberately not implemented: the schema (correctly,
 * per ADR-006's spirit of not inventing unspecified mechanics) has no field naming *which second
 * clip* to composite against, the same reason set_pacing_curve was deferred in Phase 1 — see
 * ROADMAP.md. `drop_shadow` only makes sense on a text/graphic overlay (there's nothing to cast
 * a shadow onto behind an opaque, frame-filling video clip); compile.ts applies it in the
 * drawtext path for caption/text clips instead.
 */
export function buildEffectFilters(
  effects: Effect[],
  inputLabel: string,
  outputLabelPrefix: string,
  clipDurationSec: number,
): { filters: string[]; outputLabel: string } {
  const filters: string[] = [];
  let current = inputLabel;
  let stage = 0;

  for (const effect of effects) {
    const next = `${outputLabelPrefix}_e${stage}`;

    if (effect.type === "freeze_frame") {
      // Hold the frame at `at_sec` for `duration_sec`: split the clip into pre/frozen/post
      // segments and concat them back together. `loop=loop=-1:size=1` repeats a single decoded
      // frame indefinitely; `trim=duration=` caps that to the requested hold length.
      const at = Math.min(Math.max(effect.at_sec, 0), Math.max(clipDurationSec - 0.05, 0));
      filters.push(`[${current}]trim=0:${at},setpts=PTS-STARTPTS[${next}_pre]`);
      filters.push(
        `[${current}]trim=${at}:${at + 0.04},setpts=PTS-STARTPTS,loop=loop=-1:size=1:start=0,trim=duration=${effect.duration_sec},setpts=PTS-STARTPTS[${next}_hold]`,
      );
      filters.push(`[${current}]trim=${at}:${clipDurationSec},setpts=PTS-STARTPTS[${next}_post]`);
      filters.push(`[${next}_pre][${next}_hold][${next}_post]concat=n=3:v=1:a=0[${next}]`);
    } else if (effect.type === "blur") {
      const sigma = Math.max(effect.amount, 0) * 20;
      filters.push(`[${current}]gblur=sigma=${sigma}[${next}]`);
    } else if (effect.type === "vignette") {
      const amount = Math.min(Math.max(effect.amount, 0.01), 1);
      filters.push(`[${current}]vignette=PI/(5-4*${amount})[${next}]`);
    } else if (effect.type === "lut") {
      filters.push(`[${current}]${resolveLutFilter(effect.preset_id)}[${next}]`);
    } else if (effect.type === "duotone") {
      const [ar, ag, ab] = hexToRgb(effect.color_a);
      const [br, bg, bb] = hexToRgb(effect.color_b);
      filters.push(
        `[${current}]format=gray,geq=` +
          `r='(${ar}*(255-p(X\\,Y))+${br}*p(X\\,Y))/255':` +
          `g='(${ag}*(255-p(X\\,Y))+${bg}*p(X\\,Y))/255':` +
          `b='(${ab}*(255-p(X\\,Y))+${bb}*p(X\\,Y))/255'[${next}]`,
      );
    } else {
      continue; // speed_ramp / split_screen / drop_shadow — handled elsewhere or not applicable, see doc comment
    }

    current = next;
    stage++;
  }

  return { filters, outputLabel: current };
}
