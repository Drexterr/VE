import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Node-side equivalent of services/ml/ffprobe.py's probe_duration_sec — needed here too since
 * SRD §9's Reels duration limit must be validated against the actual rendered *output*, not the
 * source footage. */
export async function probeDurationSec(path: string): Promise<number> {
  const { stdout } = await execFileAsync("ffprobe", ["-v", "quiet", "-print_format", "json", "-show_format", path]);
  return Number(JSON.parse(stdout).format.duration);
}

/**
 * FR-13 (track_subject render support, ADR-021): converting a face track's normalized bbox
 * coordinates into pixel-accurate pan/zoom keyframes needs the *source* media's actual pixel
 * dimensions — media_analysis.faces stores bboxes normalized 0..1 precisely so it doesn't need
 * to know them, but the render compiler does, to compute exactly how the aspect-fit + zoom
 * scaling (compile.ts's compositeOntoBackground) will size the clip on the canvas.
 */
export async function probeDimensions(path: string): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    path,
  ]);
  const stream = JSON.parse(stdout).streams?.[0];
  if (!stream) throw new Error(`no video stream found to probe dimensions: ${path}`);
  return { width: Number(stream.width), height: Number(stream.height) };
}
