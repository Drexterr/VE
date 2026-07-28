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
