/**
 * ADR-021 real-pixel verification: subject-track.test.ts and compile.test.ts prove the
 * synthesized keyframes and filtergraph *shape* are correct, but only a real ffmpeg run proves
 * the crop actually follows the subject — same "a filtergraph is only correct if ffmpeg accepts
 * it and produces the right pixels" reasoning as verify-multitrack-render.ts (ADR-018).
 *
 * Builds a real source clip with a small white marker that moves left-to-right across an
 * otherwise-black 1080x1920 frame over 4s (via ffmpeg's drawbox with a time-varying x
 * expression), fabricates a face track whose bboxes match the marker's known trajectory exactly
 * (no real face detector needed — the point is proving compile.ts's math, not faces.py), renders
 * through the real compileEDL -> ffmpeg pipeline with track_subject set, then samples the output
 * canvas's *center* pixel at several timestamps: with subject_track working, the marker should
 * stay near-centered throughout, even though it's moving all the way across the source frame.
 *
 * Usage: tsx src/scripts/verify-subject-track-render.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clip, EDL } from "@reels/edl-schema";
import { compileEDL } from "../services/render/compile.js";
import type { FaceTrack } from "../services/render/subject-track.js";

const tmpDir = mkdtempSync(join(tmpdir(), "verify-subject-track-"));
const sourcePath = join(tmpDir, "source.mp4");
const outputPath = join(tmpDir, "out.mp4");

function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { stdio: "pipe" });
}

const SOURCE_W = 1080;
const SOURCE_H = 1920;
const DURATION_SEC = 4;
const MARKER_SIZE = 80;
// Marker's top-left x moves from 400 to 600 over the clip's duration; y fixed at vertical
// center. Deliberately a modest range near the source's own horizontal center, not edge-to-edge
// — subject-track.test.ts's "clamps panning" test already covers the near-edge case (a subject
// too close to the source frame's edge can't be perfectly centered without the zoomed crop
// showing background past the opposite edge, so panning clamps short of full centering there,
// by design). This script's job is proving the *unclamped* happy-path pixel math end to end;
// exercising the clamp boundary here would conflate two different things to verify.
const MARKER_X_START = 400;
const MARKER_X_END = 600;
const MARKER_Y = SOURCE_H / 2 - MARKER_SIZE / 2;

function markerXAt(tSec: number): number {
  return MARKER_X_START + (MARKER_X_END - MARKER_X_START) * (tSec / DURATION_SEC);
}

console.log(`Building source fixture in ${tmpDir}...`);
// drawbox's x/y expression support turned out to be broken in this ffmpeg build (confirmed by
// hand: even a trivial 'x=100+t*200' expression rendered a fully black frame at every
// timestamp, including t=0) — overlay's x/y expressions work correctly (already proven by
// verify-multitrack-render.ts, ADR-018), so the moving marker is built by overlaying a small
// white color source onto a black background instead.
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", `color=c=black:s=${SOURCE_W}x${SOURCE_H}:d=${DURATION_SEC}:r=15`,
  "-f", "lavfi", "-i", `color=c=white:s=${MARKER_SIZE}x${MARKER_SIZE}:d=${DURATION_SEC}:r=15`,
  "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
  "-filter_complex", `[0:v][1:v]overlay=x='${MARKER_X_START}+t*${(MARKER_X_END - MARKER_X_START) / DURATION_SEC}':y=${MARKER_Y}[v]`,
  "-map", "[v]", "-map", "2:a",
  "-shortest", "-pix_fmt", "yuv420p",
  sourcePath,
]);

// Fabricated face track — bboxes computed from the exact same known trajectory the drawbox
// filter above used, sampled every 0.5s. Normalized 0..1 per the real faces.py contract.
const sampleTimes = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
const faceTrack: FaceTrack = {
  track_id: "face-0",
  frames: sampleTimes.map((t) => ({
    time_sec: t,
    bbox: [markerXAt(t) / SOURCE_W, MARKER_Y / SOURCE_H, MARKER_SIZE / SOURCE_W, MARKER_SIZE / SOURCE_H],
  })),
};

const clip: Clip = {
  id: "tracked",
  media_id: "source",
  in_point_sec: 0,
  out_point_sec: DURATION_SEC,
  start_time_sec: 0,
  effects: [],
  keyframes: [],
  subject_track: { track_id: "face-0", target_type: "face" },
};

const edl: EDL = {
  version: 0,
  tracks: [{ id: "video-1", kind: "video", clips: [clip] }],
  export: { aspect_ratio: "9:16" },
};

console.log("Compiling EDL with track_subject set...");
const compiled = compileEDL(
  edl,
  new Map([["source", sourcePath]]),
  outputPath,
  tmpDir,
  "preview",
  new Map(),
  new Map([["source", { width: SOURCE_W, height: SOURCE_H }]]),
  new Map([["source", [faceTrack]]]),
);

console.log("Running real ffmpeg...");
run("ffmpeg", compiled.args);
console.log(`Rendered ${outputPath}`);

/** Extracts one frame at `atSec`, returns the pixel at (x,y) as [r,g,b]. Preview canvas: 540x960. */
function samplePixel(atSec: number, x: number, y: number): [number, number, number] {
  const rawPath = join(tmpDir, `frame_${atSec}_${x}_${y}.rgb`);
  run("ffmpeg", ["-y", "-ss", String(atSec), "-i", outputPath, "-vframes", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rawPath]);
  const buf = readFileSync(rawPath);
  const width = 540;
  const offset = (y * width + x) * 3;
  return [buf[offset], buf[offset + 1], buf[offset + 2]];
}

function isWhite([r, g, b]: [number, number, number]): boolean {
  return r > 180 && g > 180 && b > 180;
}

let failures = 0;
function check(label: string, condition: boolean) {
  console.log(`${condition ? "PASS" : "FAIL"} — ${label}`);
  if (!condition) failures++;
}

// The canvas center — if subject-tracking is working, the marker should be visible here at
// every sampled timestamp, tracking its (modest, unclamped-range) movement across the source.
const CENTER: [number, number] = [270, 480];

// 3.9s, not 4.0s: `ffmpeg -ss` landing exactly on/past a clip's last frame is an unreliable seek
// target (confirmed by hand: -ss 4 on this exact 4s/25fps output required a duplicated frame and
// sampled incorrectly) — sampling just short of the boundary avoids that artifact without
// weakening what's being verified (still well within the marker's final approach to x=600).
for (const t of [0, 1, 2, 3, 3.9]) {
  check(`marker centered in output at t=${t}s (source marker at x=${Math.round(markerXAt(t))}/${SOURCE_W})`, isWhite(samplePixel(t, ...CENTER)));
}

// Sanity check: WITHOUT subject_track, the same source clip's marker sits off-center throughout
// (a plain aspect-fit crop, no pan) — confirm that baseline actually would have failed, so this
// test is proving something real, not passing vacuously because the marker happens to always be
// near center anyway.
const untracked: Clip = { ...clip, subject_track: undefined };
const untrackedEdl: EDL = { ...edl, tracks: [{ id: "video-1", kind: "video", clips: [untracked] }] };
const untrackedOutputPath = join(tmpDir, "out_untracked.mp4");
const untrackedCompiled = compileEDL(untrackedEdl, new Map([["source", sourcePath]]), untrackedOutputPath, tmpDir, "preview");
run("ffmpeg", untrackedCompiled.args);

function samplePixelFrom(path: string, atSec: number, x: number, y: number): [number, number, number] {
  const rawPath = join(tmpDir, `uframe_${atSec}_${x}_${y}.rgb`);
  run("ffmpeg", ["-y", "-ss", String(atSec), "-i", path, "-vframes", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", rawPath]);
  const buf = readFileSync(rawPath);
  const offset = (y * 540 + x) * 3;
  return [buf[offset], buf[offset + 1], buf[offset + 2]];
}
const untrackedAtStart = isWhite(samplePixelFrom(untrackedOutputPath, 0, ...CENTER));
const untrackedAtEnd = isWhite(samplePixelFrom(untrackedOutputPath, 3.9, ...CENTER));
check(
  "sanity: without subject_track, the marker is NOT reliably centered (proves the tracked case above is doing real work)",
  !(untrackedAtStart && untrackedAtEnd),
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed — track_subject render support (ADR-021) verified against real ffmpeg output.");
