import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Clip, EDL, Track } from "@reels/edl-schema";
import { buildVolumeEnvelopeExpr } from "./audio-mix.js";
import { buildChromaKeyFilters } from "./chroma-key.js";
import { buildEffectFilters, buildSpeedRampSegments, totalRampedDurationSec } from "./effects.js";
import { buildKeyframeExpr } from "./keyframes.js";
import { synthesizeSubjectTrackKeyframes, type FaceTrack } from "./subject-track.js";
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

// P1 review "media normalization" (ADR-025): the render pipeline never set an explicit output
// frame rate — a project can legitimately mix clips whose SOURCE media has different (correctly
// constant, per pipelines/normalize.py's ingest-time CFR fix) frame rates, e.g. a 24fps clip cut
// next to a 60fps clip, and with no output-side normalization ffmpeg's concat/xfade timebase
// reconciliation across that boundary was left implicit rather than an intentional, tested
// choice — exactly the kind of thing that produces cut-point judder without ever raising an
// ffmpeg error. One fixed output rate, applied once at the very end of the whole compiled
// filtergraph (not per-source-clip — the ingest-time fix already handles per-source VFR), closes
// it: whatever timing the concat/xfade nodes produce internally gets resampled to this exact
// constant rate at encode time. 30fps matches Instagram Reels' standard target and this
// codebase's own image_to_video.py precedent (`_FPS = 30`).
const OUTPUT_FPS = 30;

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
 * ADR-022: true variable-speed ramps. `buildSpeedRampSegments` (effects.ts) already reduced the
 * curve to constant-rate segments — this trims each one off the clip's own (already pts-zeroed)
 * decoded streams, re-zeroes and speed-adjusts it independently, then concats every segment's
 * video and audio back together. Each segment needs its own `setpts=(1/speed)*(PTS-STARTPTS)`
 * (not just `(1/speed)*PTS` the way a single whole-clip factor could — `trim` doesn't rebase
 * PTS, so a segment starting partway through the clip would otherwise speed-scale an already
 * -offset timestamp, desyncing it from segment 0) and its own `atempo` chain.
 */
function applySpeedRampSegments(
  filters: string[],
  segments: ReturnType<typeof buildSpeedRampSegments>,
  vCur: string,
  aCur: string,
  vLabel: string,
  aLabel: string,
): { vCur: string; aCur: string; durationSec: number } {
  const vSegLabels: string[] = [];
  const aSegLabels: string[] = [];

  segments.forEach((seg, i) => {
    const vSeg = `${vLabel}_sp${i}`;
    const aSeg = `${aLabel}_sp${i}`;
    filters.push(`[${vCur}]trim=start=${seg.startSec}:end=${seg.endSec},setpts=(1/${seg.speed})*(PTS-STARTPTS)[${vSeg}]`);
    filters.push(`[${aCur}]atrim=start=${seg.startSec}:end=${seg.endSec},asetpts=PTS-STARTPTS,${buildAtempoChain(seg.speed)}[${aSeg}]`);
    vSegLabels.push(vSeg);
    aSegLabels.push(aSeg);
  });

  const vOut = `${vLabel}_spconcat`;
  const aOut = `${aLabel}_spconcat`;
  filters.push(`${vSegLabels.map((l) => `[${l}]`).join("")}concat=n=${segments.length}:v=1:a=0[${vOut}]`);
  filters.push(`${aSegLabels.map((l) => `[${l}]`).join("")}concat=n=${segments.length}:v=0:a=1[${aOut}]`);

  return { vCur: vOut, aCur: aOut, durationSec: totalRampedDurationSec(segments) };
}

/**
 * Composites a clip's video onto `backgroundLabel` — an already-defined ffmpeg filter label of
 * matching WxH size, either a solid `color=...` source (a clip on its own, sized to exactly its
 * own duration — the original Phase 2 use: chroma-key/keyframe layering over a background) or
 * the running base-track video (ADR-018: a clip on a *second* "video" track, composited as a
 * time-windowed overlay layer on top of the whole base timeline, not just its own segment).
 *
 * `timeWindow` distinguishes the two: null for the solid-background case (the clip's own local
 * pts already line up with its dedicated background, no gating needed); set to the clip's
 * absolute [start_time_sec, start_time_sec + duration) window for the overlay-track case, which
 * needs both a pts shift (the clip's decoded stream starts at local pts 0 — shifting it onto the
 * base track's clock is what makes `enable='between(t,start,end)'` line up with the right
 * moment) and `enable` itself (so the overlay doesn't show at t=0 through the whole video, and
 * so the background's own duration is what the overlay layer's is judged against — `shortest=1`,
 * used in the standalone-background case, would otherwise truncate the entire (much longer)
 * base track down to one overlay clip's length).
 */
function compositeOntoBackground(
  filters: string[],
  clip: Clip,
  vCur: string,
  vLabel: string,
  width: number,
  height: number,
  backgroundLabel: string,
  timeWindow: { startSec: number; endSec: number } | null,
): string {
  let current = vCur;

  if (timeWindow) {
    filters.push(`[${current}]setpts=PTS-STARTPTS+${timeWindow.startSec}/TB[${vLabel}_shift]`);
    current = `${vLabel}_shift`;
  }
  // `enable=` only applies (and is only needed) for the overlay-onto-base-track case — a
  // standalone per-clip background already matches the clip's own duration exactly, same as
  // before ADR-018. `shortest=1` is scoped to each branch below individually, not here: the
  // original (pre-ADR-018) keyframe branch never had it — the background's `color=...:d=` source
  // and the animated clip already share the same duration by construction there, and adding it
  // unconditionally would be a silent behavior change from what this code did before.
  const enableTail = timeWindow ? `:enable='between(t\\,${timeWindow.startSec}\\,${timeWindow.endSec})'` : "";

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
    filters.push(`[${backgroundLabel}][${current}]overlay=x='(${xExpr})':y='(${yExpr})':format=auto${enableTail}[${vLabel}_flat]`);
    // Every per-clip branch must agree on SAR before concat — the animated `scale` above can
    // leave a corrective non-1:1 SAR on non-integer intermediate widths/heights, which concat
    // then rejects as a link-parameter mismatch against the other (SAR 1:1) branches (confirmed
    // live against ffmpeg 8.0: "Input link parameters do not match the corresponding output link
    // parameters"). `setsar=1` normalizes every branch the same way, right before concat.
    filters.push(`[${vLabel}_flat]format=yuv420p,setsar=1[${vLabel}_final]`);
    return `${vLabel}_final`;
  }

  // Chroma-keyed or AI-cutout-matted, but not animated (or, ADR-018, an overlay-track clip with
  // no explicit keyframes — a full-frame cutaway/insert rather than a positioned PIP): fill-crop
  // as usual, then flatten onto the background. `shortest=1` only when there's no time window —
  // for an overlay-onto-base-track clip, the background (the whole base timeline) is meant to be
  // much longer than one overlay clip, and `shortest=1` would truncate the entire render to that
  // one clip's length.
  filters.push(`[${current}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}[${vLabel}_fit]`);
  current = `${vLabel}_fit`;
  // Plain string concatenation (like the keyframe branch's `format=auto${enableTail}` above)
  // would leave a bare leading ":" when there's no "shortest=1" to put before it — build the
  // option list explicitly instead of assuming something always precedes enableTail.
  const overlayOpts = [timeWindow ? null : "shortest=1", timeWindow ? `enable='between(t\\,${timeWindow.startSec}\\,${timeWindow.endSec})'` : null]
    .filter((opt): opt is string => opt !== null)
    .join(":");
  filters.push(`[${backgroundLabel}][${current}]overlay=${overlayOpts}[${vLabel}_flat]`);
  filters.push(`[${vLabel}_flat]format=yuv420p,setsar=1[${vLabel}_final]`);
  return `${vLabel}_final`;
}

/** "#00FF00" -> ffmpeg's "0x00FF00"; anything else (e.g. "black") passes through unchanged. */
function toFfmpegColorLiteral(color: string): string {
  return color.startsWith("#") ? `0x${color.slice(1)}` : color;
}

type ClipContext = {
  inputKeys: string[];
  inputArgs: string[];
  filters: string[];
  mediaPathByClipMediaId: Map<string, string>;
  mattePathByClipId: Map<string, string>;
};

/**
 * Decodes/trims a clip, applies chroma key, the effect stack, and speed ramp — everything a
 * clip needs *before* it's composited onto anything. Shared by the base video track and every
 * overlay video track (ADR-018) so this logic exists exactly once; only what happens to the
 * result (flatten onto a per-clip background vs. overlay onto the accumulated base track)
 * differs by caller.
 */
function renderClipCore(clip: Clip, label: string, ctx: ClipContext): { vCur: string; aCur: string; clipDurationSec: number } {
  const { inputKeys, inputArgs, filters, mediaPathByClipMediaId, mattePathByClipId } = ctx;
  const vLabel = `v${label}`;
  const aLabel = `a${label}`;
  const clipDurationSec = clip.out_point_sec - clip.in_point_sec;
  const path = clip.media_id ? mediaPathByClipMediaId.get(clip.media_id) : undefined;
  if (!path) throw new Error(`no local media path resolved for clip ${clip.id}`);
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

  // ADR-022: a real segment-level ramp, not a single flattened average-speed factor — see
  // effects.ts's buildSpeedRampSegments and this file's applySpeedRampSegments doc comments. The
  // returned durationSec REPLACES the pre-ramp clipDurationSec for everything downstream
  // (transitions, overlay time-windows, the solid-background duration) — a ramped clip's actual
  // rendered length only equals its pre-ramp trim length when every segment plays at speed 1.
  let finalDurationSec = clipDurationSec;
  if (speedRamp && speedRamp.type === "speed_ramp") {
    const segments = buildSpeedRampSegments(speedRamp.curve, clipDurationSec);
    const result = applySpeedRampSegments(filters, segments, vCur, aCur, vLabel, aLabel);
    vCur = result.vCur;
    aCur = result.aCur;
    finalDurationSec = result.durationSec;
  }

  return { vCur, aCur, clipDurationSec: finalDurationSec };
}

/** ChromaKeySettings has no background field (unlike AICutoutSettings); black is the documented default. */
function resolveBackgroundColor(clip: Clip): string {
  if (clip.ai_cutout?.background_source === "color" && clip.ai_cutout.background_value) {
    return toFfmpegColorLiteral(clip.ai_cutout.background_value);
  }
  if (clip.ai_cutout?.background_source === "media") {
    // A specific *other clip/track* to use as the background isn't expressible in the schema
    // yet (AICutoutSettings names a background_source but never a second clip reference) — same
    // gap DECISIONS.md ADR-015 flagged for split_screen, and the reason it's still not wired up
    // even though real multi-track compositing (ADR-018) now exists: the compositing
    // *mechanism* this would need is built, but *which* track/clip counts as "the media
    // background" for a given clip is still an undefined schema decision, not a rendering one.
    throw new Error(`ai_cutout background_source "media" is not yet supported by the render compiler — see ADR-015/ADR-018`);
  }
  return "black";
}

/**
 * FR-13 / ADR-021: track_subject validated and set `clip.subject_track` since Phase 1, but
 * compile.ts never once read it — the same "accepted but no render-side behavior" gap
 * add_transition (ADR-016) and apply_effect (ADR-015) each had before their own fixes. Resolves
 * to a *new* clip object with position_x/position_y/scale keyframes synthesized from the
 * referenced face track merged in — never mutates the input, and never overrides a property the
 * clip already has explicit keyframes for (an author's own keyframe wins over auto-tracking on
 * that specific axis; subject_track only fills in properties left unset).
 */
function resolveEffectiveClip(
  clip: Clip,
  width: number,
  height: number,
  mediaDimensionsByMediaId: Map<string, { width: number; height: number }>,
  facesByMediaId: Map<string, FaceTrack[]>,
): Clip {
  if (!clip.subject_track) return clip;
  if (!clip.media_id) {
    throw new Error(`clip ${clip.id} has track_subject settings but no media_id to resolve a face track against`);
  }
  const sourceDimensions = mediaDimensionsByMediaId.get(clip.media_id);
  if (!sourceDimensions) {
    throw new Error(
      `clip ${clip.id} has track_subject settings but no source dimensions were resolved for media ${clip.media_id} — ` +
        `the caller must probe and pass them for every subject-tracked clip's media`,
    );
  }

  const synthesized = synthesizeSubjectTrackKeyframes({
    ref: clip.subject_track,
    faceTracks: facesByMediaId.get(clip.media_id) ?? [],
    clipInPointSec: clip.in_point_sec,
    clipOutPointSec: clip.out_point_sec,
    canvasWidth: width,
    canvasHeight: height,
    sourceWidth: sourceDimensions.width,
    sourceHeight: sourceDimensions.height,
  });

  const explicitProperties = new Set(clip.keyframes.map((k) => k.property));
  const filteredSynthesized = synthesized.filter((k) => !explicitProperties.has(k.property));
  return { ...clip, keyframes: [...clip.keyframes, ...filteredSynthesized] };
}

/**
 * EDL -> ffmpeg CLI args.
 *
 * The first "video" track is the base layer: sequential concatenation of its clips (in array
 * order, ignoring gaps on start_time_sec), scaled/padded to the Reels 9:16 spec, with
 * add_transition's xfade/acrossfade honored between adjacent clips (transitions.ts) — unchanged
 * from Phase 0-2.
 *
 * Every "video" track after the first is an overlay layer (ADR-018): array order among video
 * tracks IS z-order. Each of its clips is decoded/trimmed/effected exactly like a base-track
 * clip, then composited on top of the accumulated base video at its own start_time_sec window
 * (picture-in-picture if it carries position/scale keyframes, a full-frame cutaway/insert if it
 * doesn't), with its audio mixed in the same delayed/ducked way add_audio_track clips already
 * are. This is the general compositing primitive `split_screen` and AI-cutout
 * `background_source: "media"` still need a schema decision (which clip/track) before they can
 * use it — see resolveBackgroundColor's comment.
 *
 * Per-clip: chroma key, the effect stack (freeze_frame/blur/vignette/lut/duotone), speed ramps,
 * and keyframed position/scale/rotation/opacity are all compiled to real filters (Phase 2,
 * ROADMAP.md). Caption/text tracks burn in via drawtext. Audio tracks (add_audio_track) and
 * overlay-video-track clips both mix in under the base track's audio, each with its own
 * volume_envelope compiled to a time-varying ducking curve.
 */
export function compileEDL(
  edl: EDL,
  mediaPathByClipMediaId: Map<string, string>,
  outputPath: string,
  tmpDir: string,
  quality: RenderQuality = "final",
  mattePathByClipId: Map<string, string> = new Map(),
  // FR-13 / ADR-021: only needed for clips with track_subject set — the caller (render-worker.ts)
  // probes/fetches these just for those clips, so an EDL with no subject-tracked clips at all
  // never pays for either.
  mediaDimensionsByMediaId: Map<string, { width: number; height: number }> = new Map(),
  facesByMediaId: Map<string, FaceTrack[]> = new Map(),
): CompiledRender {
  const { width, height, preset, crf } = QUALITY_SETTINGS[quality];
  const videoTracks = edl.tracks.filter((t: Track) => t.kind === "video");
  const [baseVideoTrack, ...overlayVideoTracks] = videoTracks;
  const overlayTracks = edl.tracks.filter((t: Track) => t.kind === "caption" || t.kind === "text");
  const audioTracks = edl.tracks.filter((t: Track) => t.kind === "audio");

  if (!baseVideoTrack || baseVideoTrack.clips.length === 0) {
    throw new Error("cannot render an EDL with no clips on a video track");
  }

  const inputKeys: string[] = [];
  const inputArgs: string[] = [];
  const clipRenderInfos: ClipRenderInfo[] = [];
  const filters: string[] = [];
  const ctx: ClipContext = { inputKeys, inputArgs, filters, mediaPathByClipMediaId, mattePathByClipId };
  let globalClipIndex = 0;

  baseVideoTrack.clips.forEach((clip: Clip) => {
    const label = String(globalClipIndex++);
    const { vCur: coreVCur, aCur, clipDurationSec } = renderClipCore(clip, label, ctx);
    let vCur = coreVCur;
    // renderClipCore (decode/effects/speed-ramp) always runs against the original clip — only
    // positioning/scaling below needs subject_track's synthesized keyframes.
    const effectiveClip = resolveEffectiveClip(clip, width, height, mediaDimensionsByMediaId, facesByMediaId);

    if (effectiveClip.chroma_key || effectiveClip.keyframes.length > 0 || effectiveClip.ai_cutout) {
      const backgroundColor = resolveBackgroundColor(effectiveClip);
      const bgLabel = `bg${label}`;
      filters.push(`color=c=${backgroundColor}:s=${width}x${height}:d=${clipDurationSec}[${bgLabel}]`);
      vCur = compositeOntoBackground(filters, effectiveClip, vCur, `v${label}`, width, height, bgLabel, null);
    } else {
      filters.push(`[${vCur}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1[v${label}_s]`);
      vCur = `v${label}_s`;
    }

    clipRenderInfos.push({ vLabel: vCur, aLabel: aCur, durationSec: clipDurationSec, transitionIn: clip.transitions?.in });
  });

  // FR-16 / ADR-016: honors each clip's transitions.in (add_transition, validated since Phase 1
  // but never actually rendered until now — see transitions.ts's doc comment) instead of always
  // hard-cutting between clips.
  const { filters: transitionFilters, videoLabel: concatVideoLabel, audioLabel: concatAudioLabel } =
    buildTransitionChain(clipRenderInfos);
  filters.push(...transitionFilters);

  // ADR-018: every video track after the first composites onto the accumulated base video as a
  // time-windowed overlay layer. audioMixLabels collects every additional audio stream (this
  // loop's overlay-clip audio, plus add_audio_track clips below) that needs to be simultaneously
  // mixed under the base track's (already-concatenated) audio.
  let finalVideoLabel = concatVideoLabel;
  const audioMixLabels = [concatAudioLabel];
  for (const overlayTrack of overlayVideoTracks) {
    for (const clip of overlayTrack.clips) {
      const label = String(globalClipIndex++);
      const { vCur, aCur, clipDurationSec } = renderClipCore(clip, label, ctx);
      const effectiveClip = resolveEffectiveClip(clip, width, height, mediaDimensionsByMediaId, facesByMediaId);
      const startSec = clip.start_time_sec;
      const endSec = startSec + clipDurationSec;

      // Unlike a base-track clip, an overlay clip's "background" is always the accumulated base
      // video by construction (that's the entire point of an overlay layer) — its own
      // ai_cutout.background_source ("transparent"/"color") is moot here; resolveBackgroundColor
      // is only meaningful for a clip compositing onto its own dedicated per-clip canvas. A
      // "transparent"-cutout clip on an overlay track naturally shows the base track through the
      // keyed-out area once composited, which is real "media-backed background" behavior even
      // without background_source: "media" itself being wired up (still blocked on the schema
      // gap resolveBackgroundColor documents).
      finalVideoLabel = compositeOntoBackground(filters, effectiveClip, vCur, `v${label}`, width, height, finalVideoLabel, {
        startSec,
        endSec,
      });

      const envelopeExpr = escapeExprCommas(buildVolumeEnvelopeExpr(clip.volume_envelope ?? []));
      const delayMs = Math.round(startSec * 1000);
      const mixLabel = `mixv${label}`;
      filters.push(`[${aCur}]volume=eval=frame:volume='${envelopeExpr}',adelay=${delayMs}:all=1[${mixLabel}]`);
      audioMixLabels.push(mixLabel);
    }
  }

  // Scale caption size/position proportionally so a preview (half-resolution) doesn't render
  // captions twice as large relative to the frame as a final export would.
  const scale = width / QUALITY_SETTINGS.final.width;
  const fontsize = Math.round(48 * scale);
  const bottomMargin = Math.round(200 * scale);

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
  // approximate, per the same start_time_sec-vs-sequential-concat simplification the base video
  // track already documents above.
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
    "-r",
    String(OUTPUT_FPS),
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
