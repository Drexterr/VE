import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Clip, EDL, Track } from "@reels/edl-schema";
import { buildVolumeEnvelopeExpr } from "./audio-mix.js";
import { buildChromaKeyFilters } from "./chroma-key.js";
import { averageSpeed, buildEffectFilters } from "./effects.js";
import { buildKeyframeExpr } from "./keyframes.js";
import { buildTransitionChain, type ClipRenderInfo } from "./transitions.js";

export type CompiledRender = {
  /** storage_key -> local input index, in the order ffmpeg args reference them */
  inputKeys: string[];
  args: string[];
  outputPath: string;
};

/**
 * ffmpeg's filtergraph single-quote parsing does not support backslash-escaped quotes the way a
 * shell does — there is no in-quote escape for `'` itself. A caption straight from real speech
 * WILL contain apostrophes ("let's", "it's") and would break out of `text='...'` mid-filter,
 * desyncing the rest of the graph (confirmed live: this crashed a render with an opaque "No
 * such filter: '2.08'" error — a fragment of the *next* filter's arguments, misparsed after the
 * stray quote). `textfile=` sidesteps the whole escaping problem: the filtergraph only ever
 * contains a controlled temp-file path, never arbitrary caption content.
 */
function escapeFilterPath(path: string): string {
  // ffmpeg treats ':' as a filtergraph special char, which breaks Windows paths like "C:\...";
  // forward slashes avoid needing to also escape backslashes.
  return path.replace(/\\/g, "/").replace(/:/g, "\\:");
}

// ffmpeg's expression evaluator treats a bare ',' inside an option value as its own statement
// -sequence operator (confirmed live against real ffmpeg 8.0 — geq's documented `p(X\,Y)` idiom
// is this same quirk), even though the value as a whole is already single-quoted against the
// filtergraph parser. Every generated keyframe/envelope expression embeds function calls with
// comma-separated args (min(a,b), if(a,b,c)), so every one of them needs this before going into
// an actual filter line — not inside keyframes.ts/audio-mix.ts themselves, since those return a
// generic reusable expression string, and different filters quote differently.
function escapeExprCommas(expr: string): string {
  return expr.replace(/,/g, "\\,");
}

export type RenderQuality = "final" | "preview";

const QUALITY_SETTINGS: Record<RenderQuality, { width: number; height: number; preset: string; crf: string }> = {
  // render_final(): full Reels spec (FR-9), quality-optimized encode.
  final: { width: 1080, height: 1920, preset: "medium", crf: "23" },
  // render_preview(): quarter-resolution + fastest x264 preset — trades quality for turnaround
  // so a user iterating on a prompt isn't waiting through a full-quality encode every time
  // (NFR-1's latency budget is about the *final* export; a preview should be faster than that).
  preview: { width: 540, height: 960, preset: "ultrafast", crf: "30" },
};

// atempo only accepts 0.25..4.0 in a single instance safely, and ffmpeg's *documented* per
// -instance range is actually 0.5..2.0 — chain instances to reach a wider effective factor.
function buildAtempoChain(factor: number): string {
  const clamped = Math.min(Math.max(factor, 0.25), 4);
  const stages: number[] = [];
  let remaining = clamped;
  while (remaining > 2) {
    stages.push(2);
    remaining /= 2;
  }
  while (remaining < 0.5) {
    stages.push(0.5);
    remaining /= 0.5;
  }
  stages.push(remaining);
  return stages.map((s) => `atempo=${s.toFixed(4)}`).join(",");
}

/**
 * Composites a clip's video onto a WxH black canvas. Used for two cases that both need "this
 * clip is no longer guaranteed to fill the whole frame": a clip with a chroma_key (the keyed
 * -out area needs *something* behind it — ChromaKeySettings has no background field the way
 * AICutoutSettings does, so black is the documented default) and a clip with keyframes (FR-12:
 * position/scale/rotation/opacity animate the clip as a layer over the canvas, not a fill-crop).
 */
function compositeOntoCanvas(
  filters: string[],
  clip: Clip,
  vCur: string,
  vLabel: string,
  width: number,
  height: number,
  clipDurationSec: number,
  backgroundColor: string,
): string {
  let current = vCur;

  if (clip.keyframes.length > 0) {
    const scaleExpr = escapeExprCommas(buildKeyframeExpr(clip.keyframes, "scale", 1));
    const rotExpr = escapeExprCommas(buildKeyframeExpr(clip.keyframes, "rotation", 0));
    const opacityExpr = escapeExprCommas(buildKeyframeExpr(clip.keyframes, "opacity", 1));
    const xExpr = escapeExprCommas(buildKeyframeExpr(clip.keyframes, "position_x", 0));
    const yExpr = escapeExprCommas(buildKeyframeExpr(clip.keyframes, "position_y", 0));

    // Aspect-fit the source into the canvas once, then apply the animated scale multiplier on
    // top (1.0 = "fit the canvas", matching this clip's own decoded aspect ratio).
    filters.push(
      `[${current}]scale=w='iw*min(${width}/iw\\,${height}/ih)*(${scaleExpr})':h='ih*min(${width}/iw\\,${height}/ih)*(${scaleExpr})':eval=frame[${vLabel}_sc]`,
    );
    current = `${vLabel}_sc`;
    // rotate's `a` is natively per-frame (no `eval=` toggle at all — ffmpeg rejects it as
    // unknown, unlike scale's w/h). Confirmed live against ffmpeg 8.0.
    filters.push(`[${current}]format=rgba,rotate=a='(${rotExpr})*PI/180':fillcolor=black@0.0[${vLabel}_rot]`);
    current = `${vLabel}_rot`;
    // colorchannelmixer's per-channel gain options do NOT support `t`-based expressions at all
    // (confirmed live: ffmpeg rejects even `pow(t,2)` there with "Undefined constant") despite
    // being flagged timeline-capable in --help. geq's alpha_expr does support time (as `T`,
    // uppercase — its own variable, distinct from the `t` every other filter here uses) and can
    // reference the pixel's existing alpha via `alpha(X,Y)`, so opacity is applied there instead.
    filters.push(
      `[${current}]format=rgba,geq=r='r(X\\,Y)':g='g(X\\,Y)':b='b(X\\,Y)':a='alpha(X\\,Y)*(${opacityExpr.replace(/\bt\b/g, "T")})'[${vLabel}_op]`,
    );
    current = `${vLabel}_op`;
    filters.push(`color=c=${backgroundColor}:s=${width}x${height}:d=${clipDurationSec}[${vLabel}_bg]`);
    filters.push(`[${vLabel}_bg][${current}]overlay=x='(${xExpr})':y='(${yExpr})':format=auto[${vLabel}_flat]`);
    // Every per-clip branch must agree on SAR before concat — the animated `scale` above can
    // leave a corrective non-1:1 SAR on non-integer intermediate widths/heights, which concat
    // then rejects as a link-parameter mismatch against the other (SAR 1:1) branches (confirmed
    // live against ffmpeg 8.0: "Input link parameters do not match the corresponding output link
    // parameters"). `setsar=1` normalizes every branch the same way, right before concat.
    filters.push(`[${vLabel}_flat]format=yuv420p,setsar=1[${vLabel}_final]`);
    return `${vLabel}_final`;
  }

  // Chroma-keyed or AI-cutout-matted, but not animated: fill-crop as usual (same framing as a
  // non-keyed clip), then flatten the now-transparent pixels onto the configured background.
  filters.push(`[${current}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}[${vLabel}_fit]`);
  current = `${vLabel}_fit`;
  filters.push(`color=c=${backgroundColor}:s=${width}x${height}:d=${clipDurationSec}[${vLabel}_bg]`);
  filters.push(`[${vLabel}_bg][${current}]overlay=shortest=1,format=yuv420p,setsar=1[${vLabel}_final]`);
  return `${vLabel}_final`;
}

/** "#00FF00" -> ffmpeg's "0x00FF00"; anything else (e.g. "black") passes through unchanged. */
function toFfmpegColorLiteral(color: string): string {
  return color.startsWith("#") ? `0x${color.slice(1)}` : color;
}

/**
 * EDL -> ffmpeg CLI args. Sequential concatenation of a single video track's clips (in array
 * order, ignoring overlaps on start_time_sec — real multi-track video compositing beyond
 * chroma-key/keyframe layering is still out of scope, see split_screen's deferral note in
 * effects.ts), scaled/padded to the Reels 9:16 spec. Per-clip: chroma key, the effect stack
 * (freeze_frame/blur/vignette/lut/duotone), speed ramps, and keyframed position/scale/rotation
 * /opacity are all compiled to real filters (Phase 2, ROADMAP.md). Caption/text tracks burn in
 * via drawtext. Additional audio tracks (add_audio_track) mix in under the main track's audio,
 * with volume_envelope compiled to a time-varying ducking curve.
 */
export function compileEDL(
  edl: EDL,
  mediaPathByClipMediaId: Map<string, string>,
  outputPath: string,
  tmpDir: string,
  quality: RenderQuality = "final",
  mattePathByClipId: Map<string, string> = new Map(),
): CompiledRender {
  const { width, height, preset, crf } = QUALITY_SETTINGS[quality];
  const videoTrack = edl.tracks.find((t: Track) => t.kind === "video");
  const overlayTracks = edl.tracks.filter((t: Track) => t.kind === "caption" || t.kind === "text");
  const audioTracks = edl.tracks.filter((t: Track) => t.kind === "audio");

  if (!videoTrack || videoTrack.clips.length === 0) {
    throw new Error("cannot render an EDL with no clips on a video track");
  }

  const inputKeys: string[] = [];
  const inputArgs: string[] = [];
  const clipRenderInfos: ClipRenderInfo[] = [];
  const filters: string[] = [];

  videoTrack.clips.forEach((clip: Clip, i: number) => {
    const path = clip.media_id ? mediaPathByClipMediaId.get(clip.media_id) : undefined;
    if (!path) throw new Error(`no local media path resolved for clip ${clip.id}`);

    const vLabel = `v${i}`;
    const aLabel = `a${i}`;
    const clipDurationSec = clip.out_point_sec - clip.in_point_sec;
    const mattePath = clip.ai_cutout ? mattePathByClipId.get(clip.id) : undefined;
    if (clip.ai_cutout && !mattePath) {
      throw new Error(
        `clip ${clip.id} has apply_ai_background_removal settings but no completed matte was resolved — matting must finish (ai_cutouts.status = 'ready') before this EDL can render`,
      );
    }

    let vCur: string;
    let aCur: string;

    if (mattePath) {
      // The matte webm already covers exactly [in_point_sec, out_point_sec) of the source (that's
      // what pipelines/matte.py produces) starting at its own t=0 — no re-trim needed. Audio still
      // comes from the ORIGINAL media (the matte has no audio track at all).
      const matteIndex = inputKeys.length;
      inputKeys.push(mattePath);
      // Confirmed live against ffmpeg 8.0: the default "vp9" decoder silently drops WebM's alpha
      // side-channel (decodes as plain yuv420p despite the file's own alpha_mode=1 tag) — only
      // the libvpx-vp9 decoder actually surfaces it. Forcing the decoder per-input, not just the
      // encoder, is required on BOTH ends of this file for the alpha to survive.
      inputArgs.push("-c:v", "libvpx-vp9", "-i", mattePath);
      const audioIndex = inputKeys.length;
      inputKeys.push(path);
      inputArgs.push("-i", path);

      filters.push(`[${matteIndex}:v]format=yuva420p,setpts=PTS-STARTPTS[${vLabel}_t]`);
      filters.push(`[${audioIndex}:a]atrim=start=${clip.in_point_sec}:end=${clip.out_point_sec},asetpts=PTS-STARTPTS[${aLabel}_t]`);
    } else {
      const inputIndex = inputKeys.length;
      inputKeys.push(path);
      inputArgs.push("-i", path);

      filters.push(`[${inputIndex}:v]trim=start=${clip.in_point_sec}:end=${clip.out_point_sec},setpts=PTS-STARTPTS[${vLabel}_t]`);
      filters.push(`[${inputIndex}:a]atrim=start=${clip.in_point_sec}:end=${clip.out_point_sec},asetpts=PTS-STARTPTS[${aLabel}_t]`);
    }
    vCur = `${vLabel}_t`;
    aCur = `${aLabel}_t`;

    if (clip.chroma_key) {
      const chromaFilters = buildChromaKeyFilters(clip.chroma_key, vCur, `${vLabel}_ck`);
      filters.push(...chromaFilters);
      vCur = `${vLabel}_ck`;
    }

    const speedRamp = clip.effects.find((e) => e.type === "speed_ramp");
    const otherEffects = clip.effects.filter((e) => e.type !== "speed_ramp");
    const { filters: effectFilters, outputLabel: afterEffects } = buildEffectFilters(otherEffects, vCur, vLabel, clipDurationSec);
    filters.push(...effectFilters);
    vCur = afterEffects;

    if (speedRamp && speedRamp.type === "speed_ramp") {
      // A true variable-speed ramp needs per-segment time-warping; this compiles the curve down
      // to its average speed as a constant-factor approximation (documented limitation — a real
      // ramp is a bigger lift than Phase 2's budget covers, and a constant approximation is a
      // real, working effect rather than nothing).
      const avg = Math.min(Math.max(averageSpeed(speedRamp.curve), 0.25), 4);
      filters.push(`[${vCur}]setpts=(1/${avg})*PTS[${vLabel}_sp]`);
      vCur = `${vLabel}_sp`;
      filters.push(`[${aCur}]${buildAtempoChain(avg)}[${aLabel}_sp]`);
      aCur = `${aLabel}_sp`;
    }

    if (clip.chroma_key || clip.keyframes.length > 0 || mattePath) {
      let backgroundColor = "black"; // ChromaKeySettings has no background field; black is the documented default
      if (clip.ai_cutout?.background_source === "color" && clip.ai_cutout.background_value) {
        backgroundColor = toFfmpegColorLiteral(clip.ai_cutout.background_value);
      } else if (clip.ai_cutout?.background_source === "media") {
        // Compositing a second decoded video as the background needs the same multi-track-video
        // compositing infrastructure split_screen was deferred for (effects.ts's doc comment) —
        // scoped out rather than silently falling back to black for a background the user
        // explicitly asked to see.
        throw new Error(`clip ${clip.id}: ai_cutout background_source "media" is not yet supported by the render compiler`);
      }
      vCur = compositeOntoCanvas(filters, clip, vCur, vLabel, width, height, clipDurationSec, backgroundColor);
    } else {
      filters.push(`[${vCur}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1[${vLabel}_s]`);
      vCur = `${vLabel}_s`;
    }

    clipRenderInfos.push({ vLabel: vCur, aLabel: aCur, durationSec: clipDurationSec, transitionIn: clip.transitions?.in });
  });

  // FR-16 / ADR-016: honors each clip's transitions.in (add_transition, validated since Phase 1
  // but never actually rendered until now — see transitions.ts's doc comment) instead of always
  // hard-cutting between clips.
  const { filters: transitionFilters, videoLabel: concatVideoLabel, audioLabel: concatAudioLabel } =
    buildTransitionChain(clipRenderInfos);
  filters.push(...transitionFilters);

  // Scale caption size/position proportionally so a preview (half-resolution) doesn't render
  // captions twice as large relative to the frame as a final export would.
  const scale = width / QUALITY_SETTINGS.final.width;
  const fontsize = Math.round(48 * scale);
  const bottomMargin = Math.round(200 * scale);

  let finalVideoLabel = concatVideoLabel;
  let captionIndex = 0;
  for (const track of overlayTracks) {
    for (const clip of track.clips) {
      const captionFilePath = join(tmpDir, `caption_${captionIndex}.txt`);
      writeFileSync(captionFilePath, clip.text?.text ?? "", "utf-8");
      const nextLabel = `cap${captionIndex}`;
      const hasDropShadow = clip.effects.some((e) => e.type === "drop_shadow");
      const shadowArgs = hasDropShadow ? `:shadowx=${Math.round(2 * scale)}:shadowy=${Math.round(2 * scale)}:shadowcolor=black@0.7` : "";
      filters.push(
        `[${finalVideoLabel}]drawtext=textfile='${escapeFilterPath(captionFilePath)}':enable='between(t,${clip.start_time_sec},${clip.start_time_sec + (clip.out_point_sec - clip.in_point_sec)})':x=(w-text_w)/2:y=h-${bottomMargin}:fontsize=${fontsize}:fontcolor=white${shadowArgs}[${nextLabel}]`,
      );
      finalVideoLabel = nextLabel;
      captionIndex++;
    }
  }

  // Additional audio tracks (add_audio_track) mix in under the main concatenated audio, each
  // with its own volume envelope (ducking) and delayed to its start_time_sec on the timeline —
  // approximate, per the same start_time_sec-vs-sequential-concat simplification the video track
  // already documents above.
  const audioMixLabels = [concatAudioLabel];
  for (const track of audioTracks) {
    for (const clip of track.clips) {
      const path = clip.media_id ? mediaPathByClipMediaId.get(clip.media_id) : undefined;
      if (!path) throw new Error(`no local media path resolved for audio clip ${clip.id}`);
      const inputIndex = inputKeys.length;
      inputKeys.push(path);
      inputArgs.push("-i", path);

      const label = `mix${audioMixLabels.length}`;
      const envelopeExpr = escapeExprCommas(buildVolumeEnvelopeExpr(clip.volume_envelope ?? []));
      const delayMs = Math.round(clip.start_time_sec * 1000);
      filters.push(
        `[${inputIndex}:a]atrim=start=${clip.in_point_sec}:end=${clip.out_point_sec},asetpts=PTS-STARTPTS,` +
          `volume=eval=frame:volume='${envelopeExpr}',adelay=${delayMs}:all=1[${label}]`,
      );
      audioMixLabels.push(label);
    }
  }

  let finalAudioLabel = concatAudioLabel;
  if (audioMixLabels.length > 1) {
    filters.push(
      `${audioMixLabels.map((l) => `[${l}]`).join("")}amix=inputs=${audioMixLabels.length}:duration=first:dropout_transition=0:normalize=0[mixedaudio]`,
    );
    finalAudioLabel = "mixedaudio";
  }

  const args = [
    ...inputArgs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${finalVideoLabel}]`,
    "-map",
    `[${finalAudioLabel}]`,
    "-preset",
    preset,
    "-crf",
    crf,
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    // NFR-6 cost/perf pass: MP4's moov atom (metadata) is written at the end of the file by
    // default, so a player (or a share-link preview) can't start playback until the whole file
    // has downloaded — this was silently costing every single export its perceived latency,
    // independent of actual encode speed. +faststart moves it to the front for progressive
    // playback, which is exactly what a Reels export (downloaded then immediately shared/played)
    // needs.
    "-movflags",
    "+faststart",
    "-y",
    outputPath,
  ];

  return { inputKeys, args, outputPath };
}
