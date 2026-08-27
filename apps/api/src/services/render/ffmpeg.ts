import { spawn } from "node:child_process";
import type { CompiledRender } from "./compile.js";

// ADR-024 (render lifecycle): `signal` is how a cancelled render actually stops doing work —
// Node's spawn() sends SIGTERM to the child and rejects the pending 'error' the moment the
// signal aborts, rather than the worker having to track the ffmpeg pid itself. An aborted run
// surfaces to the caller as a rejected promise indistinguishable in shape from a genuine ffmpeg
// failure — render-worker.ts is responsible for checking whether *it* requested the abort
// before treating that rejection as a real error worth retrying.
export function runFFmpeg(compiled: CompiledRender, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", compiled.args, { signal });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject); // e.g. ffmpeg binary not found, or the signal aborted
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-2000)}`));
    });
  });
}
