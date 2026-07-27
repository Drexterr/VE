import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Clip, EDL, Track } from "@reels/edl-schema";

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

export type RenderQuality = "final" | "preview";

const QUALITY_SETTINGS: Record<RenderQuality, { width: number; height: number; preset: string; crf: string }> = {
  // render_final(): full Reels spec (FR-9), quality-optimized encode.
  final: { width: 1080, height: 1920, preset: "medium", crf: "23" },
  // render_preview(): quarter-resolution + fastest x264 preset — trades quality for turnaround
  // so a user iterating on a prompt isn't waiting through a full-quality encode every time
  // (NFR-1's latency budget is about the *final* export; a preview should be faster than that).
  preview: { width: 540, height: 960, preset: "ultrafast", crf: "30" },
};

/**
 * EDL -> ffmpeg CLI args. Phase 0 scope only (ROADMAP.md): sequential concatenation of a single
 * video track's clips (in array order, ignoring overlaps on start_time_sec — that needs real
 * multi-track compositing, which is Phase 1/2), scaled/padded to the Reels 9:16 spec, plus
 * drawtext burn-in for a caption track. Transitions, keyframed transforms, chroma key, and AI
 * cutout are NOT compiled here yet — they're added as this function grows through the roadmap,
 * per ARCHITECTURE.md "Render Engine".
 */
export function compileEDL(
  edl: EDL,
  mediaPathByClipMediaId: Map<string, string>,
  outputPath: string,
  tmpDir: string,
  quality: RenderQuality = "final",
): CompiledRender {
  const { width, height, preset, crf } = QUALITY_SETTINGS[quality];
  const videoTrack = edl.tracks.find((t: Track) => t.kind === "video");
  const captionTrack = edl.tracks.find((t: Track) => t.kind === "caption");

  if (!videoTrack || videoTrack.clips.length === 0) {
    throw new Error("cannot render an EDL with no clips on a video track");
  }

  const inputKeys: string[] = [];
  const inputArgs: string[] = [];
  const trimLabels: string[] = [];
  const filters: string[] = [];

  videoTrack.clips.forEach((clip: Clip, i: number) => {
    const path = clip.media_id ? mediaPathByClipMediaId.get(clip.media_id) : undefined;
    if (!path) throw new Error(`no local media path resolved for clip ${clip.id}`);
    inputKeys.push(path);
    inputArgs.push("-i", path);

    const vLabel = `v${i}`;
    const aLabel = `a${i}`;
    filters.push(
      `[${i}:v]trim=start=${clip.in_point_sec}:end=${clip.out_point_sec},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}[${vLabel}]`,
    );
    filters.push(`[${i}:a]atrim=start=${clip.in_point_sec}:end=${clip.out_point_sec},asetpts=PTS-STARTPTS[${aLabel}]`);
    trimLabels.push(`[${vLabel}][${aLabel}]`);
  });

  filters.push(`${trimLabels.join("")}concat=n=${videoTrack.clips.length}:v=1:a=1[concatv][concata]`);

  // Scale caption size/position proportionally so a preview (half-resolution) doesn't render
  // captions twice as large relative to the frame as a final export would.
  const scale = width / QUALITY_SETTINGS.final.width;
  const fontsize = Math.round(48 * scale);
  const bottomMargin = Math.round(200 * scale);

  let finalVideoLabel = "concatv";
  if (captionTrack) {
    captionTrack.clips.forEach((clip: Clip, i: number) => {
      const captionFilePath = join(tmpDir, `caption_${i}.txt`);
      writeFileSync(captionFilePath, clip.text?.text ?? "", "utf-8");
      const nextLabel = `cap${i}`;
      filters.push(
        `[${finalVideoLabel}]drawtext=textfile='${escapeFilterPath(captionFilePath)}':enable='between(t,${clip.start_time_sec},${clip.start_time_sec + (clip.out_point_sec - clip.in_point_sec)})':x=(w-text_w)/2:y=h-${bottomMargin}:fontsize=${fontsize}:fontcolor=white[${nextLabel}]`,
      );
      finalVideoLabel = nextLabel;
    });
  }

  const args = [
    ...inputArgs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    `[${finalVideoLabel}]`,
    "-map",
    "[concata]",
    "-preset",
    preset,
    "-crf",
    crf,
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    "-y",
    outputPath,
  ];

  return { inputKeys, args, outputPath };
}
