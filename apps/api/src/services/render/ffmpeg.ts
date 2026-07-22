import { spawn } from "node:child_process";
import type { CompiledRender } from "./compile.js";

export function runFFmpeg(compiled: CompiledRender): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn("ffmpeg", compiled.args);
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject); // e.g. ffmpeg binary not found
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-2000)}`));
    });
  });
}
