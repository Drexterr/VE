/**
 * ADR-022 real-pixel verification: effects.test.ts/compile.test.ts prove the segment math and
 * filtergraph *shape* are correct, but only a real ffmpeg run proves the ramp actually plays at
 * different speeds through different parts of the clip — same "a filtergraph is only correct if
 * ffmpeg accepts it and produces the right output" reasoning as verify-multitrack-render.ts and
 * verify-subject-track-render.ts.
 *
 * Source: four solid-color 1s bands (red, blue, green, yellow) concatenated into a 4s clip —
 * exactly the two_shot_cut.mp4 fixture's own generation technique (services/ml/tests), extended
 * to 4 bands so a ramp with two segments has an unambiguous color to check per segment.
 *
 * Ramp: source [0,2) at 2x speed (-> 1s output, playing through red+blue twice as fast),
 * source [2,4) at 0.5x speed (-> 4s output, playing through green+yellow four times as slow).
 * Total expected output duration: 1 + 4 = 5s — the real point of this check, since a ramp that
 * silently fell back to one flattened average speed would produce a DIFFERENT total duration
 * (average of 2 and 0.5 is 1.25x on a 4s clip = 3.2s, not 5s).
 *
 * Usage: tsx src/scripts/verify-speed-ramp-render.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clip, EDL } from "@reels/edl-schema";
import { compileEDL } from "../services/render/compile.js";
import { probeDurationSec } from "../services/render/ffprobe.js";

const tmpDir = mkdtempSync(join(tmpdir(), "verify-speed-ramp-"));
const sourcePath = join(tmpDir, "source.mp4");
const outputPath = join(tmpDir, "out.mp4");

function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { stdio: "pipe" });
}

console.log(`Building 4-band source fixture in ${tmpDir}...`);
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", "color=c=red:s=320x240:d=1:r=10",
  "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=1:r=10",
  "-f", "lavfi", "-i", "color=c=green:s=320x240:d=1:r=10",
  "-f", "lavfi", "-i", "color=c=yellow:s=320x240:d=1:r=10",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
  "-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]",
  "-map", "[v]", "-map", "4:a",
  "-shortest", "-pix_fmt", "yuv420p",
  sourcePath,
]);

const clip: Clip = {
  id: "ramped",
  media_id: "source",
  in_point_sec: 0,
  out_point_sec: 4,
  start_time_sec: 0,
  keyframes: [],
  effects: [
    {
      type: "speed_ramp",
      curve: [
        { time_sec: 0, speed: 2 },
        { time_sec: 2, speed: 2 },
        // A jump exactly at t=2 between two same-value points on either side keeps the
        // boundary crisp (segment [0,2) at 2x, segment [2,4) at 0.5x) rather than blending
        // through an intermediate averaged rate right at the handoff.
        { time_sec: 2, speed: 0.5 },
        { time_sec: 4, speed: 0.5 },
      ],
    },
  ],
};

const edl: EDL = {
  version: 0,
  tracks: [{ id: "video-1", kind: "video", clips: [clip] }],
  export: { aspect_ratio: "9:16" },
};

console.log("Compiling EDL with a two-segment speed ramp...");
const compiled = compileEDL(edl, new Map([["source", sourcePath]]), outputPath, tmpDir, "preview");

console.log("Running real ffmpeg...");
run("ffmpeg", compiled.args);
console.log(`Rendered ${outputPath}`);

function samplePixel(atSec: number): [number, number, number] {
  const rawPath = join(tmpDir, `frame_${atSec}.rgb`);
  run("ffmpeg", ["-y", "-ss", String(atSec), "-i", outputPath, "-vframes", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rawPath]);
  const buf = readFileSync(rawPath);
  // Preview canvas 540x960 — sample near the center, well away from any letterboxing edge.
  const width = 540;
  const x = 270;
  const y = 480;
  const offset = (y * width + x) * 3;
  return [buf[offset], buf[offset + 1], buf[offset + 2]];
}

// ffmpeg's named colors are the CSS/X11 table, not "brightest possible channel" — confirmed by
// hand: c=green renders as (0,127,0) (CSS #008000), not (0,255,0). Thresholds below are set from
// the real sampled values, not assumed ones.
function colorName([r, g, b]: [number, number, number]): string {
  if (r > 150 && g < 50 && b < 50) return "red";
  if (b > 150 && r < 50 && g < 50) return "blue";
  if (g > 80 && g < 200 && r < 50 && b < 50) return "green";
  if (r > 150 && g > 150 && b < 50) return "yellow";
  return `unknown(${r},${g},${b})`;
}

let failures = 0;
function check(label: string, condition: boolean) {
  console.log(`${condition ? "PASS" : "FAIL"} — ${label}`);
  if (!condition) failures++;
}

// segment A ([0,2) source at 2x -> output [0,1)): output t=0.25 -> source t=0.5 (red band [0,1))
check("t=0.25 (segment A, 2x speed): red", colorName(samplePixel(0.25)) === "red");
// output t=0.75 -> source t=1.5 (blue band [1,2))
check("t=0.75 (segment A, 2x speed): blue", colorName(samplePixel(0.75)) === "blue");
// segment B ([2,4) source at 0.5x -> output [1,5)): output t=1.5 -> local 0.5 -> source t=2.25 (green [2,3))
check("t=1.5 (segment B, 0.5x speed): green", colorName(samplePixel(1.5)) === "green");
// output t=3.9 -> local 2.9 -> source t=3.45 (yellow [3,4))
check("t=3.9 (segment B, 0.5x speed): yellow", colorName(samplePixel(3.9)) === "yellow");

const actualDurationSec = await probeDurationSec(outputPath);
// Expected 5s (1 + 4); a flattened-average-speed implementation would have produced ~3.2s
// (4s / avg(2, 0.5)=1.25) instead — this is the sharpest single number distinguishing "real
// segment-level ramp" from "one constant factor."
check(`total output duration ~5s (real segments), not ~3.2s (a flattened average would produce) — got ${actualDurationSec.toFixed(2)}s`, Math.abs(actualDurationSec - 5) < 0.3);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed — true variable-speed ramps (ADR-022) verified against real ffmpeg output.");
