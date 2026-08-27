/**
 * ADR-018 real-pixel verification: compile.ts's filtergraph-shape unit tests (compile.test.ts)
 * prove the *strings* generated are what's intended, but a filtergraph is only actually correct
 * if ffmpeg accepts it and produces the right pixels — the same gap load-test-renders.ts exists
 * to close for render throughput, not correctness. This is deliberately a script, not a vitest
 * suite (same reasoning as that file's own doc comment): it shells out to real ffmpeg/ffprobe and
 * takes real wall-clock time, which doesn't belong in the fast unit/integration loop.
 *
 * Builds a real 4s red base clip + a real 2s blue overlay clip (start_time_sec=1, so its visible
 * window is [1,3)), positioned as a small picture-in-picture in the top-left quadrant via
 * keyframes, renders it through the real compileEDL -> ffmpeg pipeline, then samples pixels at
 * three timestamps to confirm: the overlay is invisible before/after its window, visible (blue)
 * inside its window at its own position, and the base track (red) is untouched everywhere else.
 *
 * Usage: tsx src/scripts/verify-multitrack-render.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clip, EDL } from "@reels/edl-schema";
import { compileEDL } from "../services/render/compile.js";

const tmpDir = mkdtempSync(join(tmpdir(), "verify-multitrack-"));
const redPath = join(tmpDir, "red.mp4");
const bluePath = join(tmpDir, "blue.mp4");
const outputPath = join(tmpDir, "out.mp4");

function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { stdio: "pipe" });
}

console.log(`Building fixtures in ${tmpDir}...`);
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", "color=c=red:s=1080x1920:d=4:r=15",
  "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
  "-shortest", "-pix_fmt", "yuv420p",
  redPath,
]);
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", "color=c=blue:s=1080x1920:d=2:r=15",
  "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
  "-shortest", "-pix_fmt", "yuv420p",
  bluePath,
]);

const baseClip: Clip = {
  id: "base",
  media_id: "red",
  in_point_sec: 0,
  out_point_sec: 4,
  start_time_sec: 0,
  effects: [],
  keyframes: [],
};

// Small (~30% width/height), pinned top-left-ish overlay via position/scale keyframes — the same
// mechanism a single canvas-composited clip already used pre-ADR-018, now reused to overlay onto
// the base track instead of a solid background.
const overlayClip: Clip = {
  id: "overlay",
  media_id: "blue",
  in_point_sec: 0,
  out_point_sec: 2,
  start_time_sec: 1, // visible window: [1, 3)
  effects: [],
  keyframes: [
    { property: "scale", time_sec: 0, value: 0.3, easing: "linear" },
    { property: "position_x", time_sec: 0, value: 40, easing: "linear" },
    { property: "position_y", time_sec: 0, value: 40, easing: "linear" },
  ],
};

const edl: EDL = {
  version: 0,
  tracks: [
    { id: "video-1", kind: "video", clips: [baseClip] },
    { id: "video-2", kind: "video", clips: [overlayClip] },
  ],
  export: { aspect_ratio: "9:16" },
};

const mediaPaths = new Map([
  ["red", redPath],
  ["blue", bluePath],
]);

console.log("Compiling EDL...");
const compiled = compileEDL(edl, mediaPaths, outputPath, tmpDir, "preview");

console.log("Running real ffmpeg...");
run("ffmpeg", compiled.args);
console.log(`Rendered ${outputPath}`);

/** Extracts one frame at `atSec` as a raw RGB24 buffer, returns the pixel at (x,y) as [r,g,b]. */
function samplePixel(atSec: number, x: number, y: number): [number, number, number] {
  const rawPath = join(tmpDir, `frame_${atSec}_${x}_${y}.rgb`);
  run("ffmpeg", ["-y", "-ss", String(atSec), "-i", outputPath, "-vframes", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rawPath]);
  const buf = readFileSync(rawPath);
  // preview quality = 540x960 (compile.ts's QUALITY_SETTINGS)
  const width = 540;
  const offset = (y * width + x) * 3;
  return [buf[offset], buf[offset + 1], buf[offset + 2]];
}

function isRed([r, g, b]: [number, number, number]): boolean {
  return r > 150 && g < 80 && b < 80;
}
function isBlue([r, g, b]: [number, number, number]): boolean {
  return b > 150 && r < 80 && g < 80;
}

// Preview canvas is 540x960. `overlay=x=...:y=...` places the overlay's TOP-LEFT corner at the
// given pixel offset (standard ffmpeg overlay semantics) — with scale=0.3 on a same-aspect-ratio
// 1080x1920 source, the canvas-fit factor is min(540/1080, 960/1920)=0.5, so the PIP box ends up
// roughly 162x288 at (40,40)..(202,328). One point sampled inside that box, one well outside it.
const insidePipPoint: [number, number] = [120, 180];
const outsidePipPoint: [number, number] = [400, 700]; // well below/right of the PIP box

let failures = 0;
function check(label: string, condition: boolean) {
  console.log(`${condition ? "PASS" : "FAIL"} — ${label}`);
  if (!condition) failures++;
}

check("before overlay window (t=0.5): PIP area is red (base only, overlay not visible yet)", isRed(samplePixel(0.5, ...insidePipPoint)));
check("before overlay window (t=0.5): elsewhere is red", isRed(samplePixel(0.5, ...outsidePipPoint)));

check("inside overlay window (t=2.0): PIP area shows the overlay (blue)", isBlue(samplePixel(2.0, ...insidePipPoint)));
check("inside overlay window (t=2.0): elsewhere is still red (outside the PIP box)", isRed(samplePixel(2.0, ...outsidePipPoint)));

check("after overlay window (t=3.5): PIP area is red again (overlay window over)", isRed(samplePixel(3.5, ...insidePipPoint)));
check("after overlay window (t=3.5): elsewhere is red", isRed(samplePixel(3.5, ...outsidePipPoint)));

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed — multi-track overlay compositing (ADR-018) verified against real ffmpeg output.");
