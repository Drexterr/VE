/**
 * ADR-025 real end-to-end verification, render side: compile.test.ts's "-r 30" assertion proves
 * the *argument* is in the ffmpeg command, but only a real render proves ffmpeg's concat
 * actually reconciles two clips with genuinely different source frame rates into one constant,
 * known output rate — the same "a filtergraph is only correct if ffmpeg accepts it and produces
 * the right result" gap verify-multitrack-render.ts/verify-speed-ramp-render.ts exist to close.
 *
 * Builds two 2s source clips — one at 24fps CFR, one at 60fps CFR (both individually "canonical"
 * per pipelines/normalize.py's ingest-time definition, since ingest-time normalization only
 * fixes VFR/codec, not cross-clip rate matching on purpose — see DECISIONS.md ADR-025) — cuts
 * them back-to-back on one track, renders through the real compileEDL -> ffmpeg pipeline, then
 * ffprobes the OUTPUT to confirm it lands at one constant 30fps rather than whatever implicit
 * timebase ffmpeg's concat would otherwise produce, plus a sane total duration (proof the -r
 * resample didn't silently drop/duplicate the wrong amount of material).
 *
 * Usage: tsx src/scripts/verify-frame-rate-normalization.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clip, EDL } from "@reels/edl-schema";
import { compileEDL } from "../services/render/compile.js";
import { probeDurationSec } from "../services/render/ffprobe.js";
import { runFFmpeg } from "../services/render/ffmpeg.js";

const tmpDir = mkdtempSync(join(tmpdir(), "verify-fps-"));
const clip24Path = join(tmpDir, "clip24.mp4");
const clip60Path = join(tmpDir, "clip60.mp4");
const outputPath = join(tmpDir, "out.mp4");

function run(cmd: string, args: string[]) {
  execFileSync(cmd, args, { stdio: "pipe" });
}

function probeFrameRate(path: string): { rFps: number; avgFps: number } {
  const out = execFileSync("ffprobe", [
    "-v", "quiet", "-print_format", "json", "-select_streams", "v:0",
    "-show_entries", "stream=r_frame_rate,avg_frame_rate",
    path,
  ]).toString();
  const stream = JSON.parse(out).streams[0];
  const toFloat = (s: string) => {
    const [num, den] = s.split("/").map(Number);
    return den ? num / den : 0;
  };
  return { rFps: toFloat(stream.r_frame_rate), avgFps: toFloat(stream.avg_frame_rate) };
}

console.log(`Building a 24fps clip and a 60fps clip (both CFR) in ${tmpDir}...`);
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", "color=c=red:s=320x240:d=2:r=24",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  clip24Path,
]);
run("ffmpeg", [
  "-y",
  "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=2:r=60",
  "-f", "lavfi", "-i", "sine=frequency=880:duration=2",
  "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
  clip60Path,
]);

const before24 = probeFrameRate(clip24Path);
const before60 = probeFrameRate(clip60Path);
console.log(`  source clip24: r=${before24.rFps}fps avg=${before24.avgFps}fps`);
console.log(`  source clip60: r=${before60.rFps}fps avg=${before60.avgFps}fps`);
let failures = 0;
function check(label: string, pass: boolean, detail?: string) {
  if (pass) console.log(`  PASS  ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}
check("fixtures actually differ in frame rate (proves this test exercises the mismatch)", Math.abs(before24.rFps - before60.rFps) > 1);

const mkClip = (id: string, mediaId: string, startSec: number): Clip => ({
  id,
  media_id: mediaId,
  in_point_sec: 0,
  out_point_sec: 2,
  start_time_sec: startSec,
  effects: [],
  keyframes: [],
});

const edl: EDL = {
  version: 0,
  export: { aspect_ratio: "9:16" },
  tracks: [
    {
      id: "video-1",
      kind: "video",
      clips: [mkClip("clip-1", "media-24", 0), mkClip("clip-2", "media-60", 2)],
    },
  ],
};

const mediaPaths = new Map([
  ["media-24", clip24Path],
  ["media-60", clip60Path],
]);

console.log("\nRendering through the real compileEDL -> ffmpeg pipeline...");
const compiled = compileEDL(edl, mediaPaths, outputPath, tmpDir, "final");
await runFFmpeg(compiled);

const after = probeFrameRate(outputPath);
const durationSec = await probeDurationSec(outputPath);
console.log(`  output: r=${after.rFps}fps avg=${after.avgFps}fps duration=${durationSec}s`);

check("output frame rate is exactly the intended constant 30fps (r_frame_rate)", Math.abs(after.rFps - 30) < 0.1, `${after.rFps}`);
check("output is genuinely constant, not just declared so (r == avg)", Math.abs(after.rFps - after.avgFps) < 0.1, `r=${after.rFps} avg=${after.avgFps}`);
check("total duration is sane (~4s: two 2s clips, hard cut)", Math.abs(durationSec - 4) < 0.5, `${durationSec}s`);

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
