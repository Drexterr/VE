/**
 * NFR-6 load test: fires N render requests at (roughly) the same time against a real, running
 * stack (API + at least one render-worker process + Postgres/Redis/MinIO) and reports latency
 * distribution + success rate. This is deliberately a script, not a vitest suite — it exercises
 * real ffmpeg encodes end-to-end and takes real wall-clock time, which doesn't belong in the
 * fast unit/integration test loop (TESTING.md's suites stay mock-free but fast; this is neither
 * fast nor meant to run on every commit).
 *
 * Prerequisites (same as any other integration work in this repo, per TESTING.md):
 *   docker compose up -d && npm run migrate --workspace apps/api
 *   STUB_AGENT=true npm run dev --workspace apps/api   (in one terminal)
 *   npm run dev:render-worker --workspace apps/api     (in another — this is the tier being tested)
 *
 * Usage: tsx src/scripts/load-test-renders.ts [concurrentJobs]
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";
import { uploadFile } from "../services/storage.js";
import { signAccessToken } from "../services/auth/tokens.js";

const API_URL = process.env.API_URL ?? "http://localhost:4000";
const N = Number(process.argv[2] ?? 8);

async function seedUser(creditsBalance: number): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'load-test', $2) RETURNING id",
    [`load-test-${randomUUID()}@test.local`, creditsBalance],
  );
  return rows[0].id;
}

async function seedProjectWithClip(userId: string, mediaKey: string): Promise<string> {
  const { rows: projectRows } = await pool.query<{ id: string }>(
    "INSERT INTO projects (user_id, name) VALUES ($1, 'load-test project') RETURNING id",
    [userId],
  );
  const projectId = projectRows[0].id;

  const { rows: mediaRows } = await pool.query<{ id: string }>(
    "INSERT INTO media (project_id, storage_key, duration_sec, status) VALUES ($1, $2, 2, 'ready') RETURNING id",
    [projectId, mediaKey],
  );
  const mediaId = mediaRows[0].id;

  const edl = {
    version: 0,
    export: { aspect_ratio: "9:16" },
    tracks: [
      {
        id: "video-1",
        kind: "video",
        clips: [
          { id: "clip-1", media_id: mediaId, in_point_sec: 0, out_point_sec: 2, start_time_sec: 0, effects: [], keyframes: [] },
        ],
      },
    ],
  };

  const { rows: versionRows } = await pool.query<{ id: string }>(
    "INSERT INTO edl_versions (project_id, edl, created_by) VALUES ($1, $2, 'user') RETURNING id",
    [projectId, toJsonb(edl)],
  );
  await pool.query("UPDATE projects SET current_edl_version_id = $1 WHERE id = $2", [versionRows[0].id, projectId]);

  return projectId;
}

type JobResult = { projectId: string; renderJobId: string | null; status: string; latencyMs: number; error?: string };

async function runOneRender(projectId: string, authHeader: Record<string, string>): Promise<JobResult> {
  const startedAt = Date.now();
  const createRes = await fetch(`${API_URL}/projects/${projectId}/renders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeader },
    body: JSON.stringify({ export_settings: { preview: true } }),
  });
  if (!createRes.ok) {
    return { projectId, renderJobId: null, status: "create_failed", latencyMs: Date.now() - startedAt, error: await createRes.text() };
  }
  const { id: renderJobId } = await createRes.json();

  const POLL_INTERVAL_MS = 1000;
  const TIMEOUT_MS = 5 * 60 * 1000;
  while (Date.now() - startedAt < TIMEOUT_MS) {
    const statusRes = await fetch(`${API_URL}/renders/${renderJobId}`, { headers: authHeader });
    const job = await statusRes.json();
    if (job.status === "completed" || job.status === "failed") {
      return { projectId, renderJobId, status: job.status, latencyMs: Date.now() - startedAt, error: job.error_msg ?? undefined };
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return { projectId, renderJobId, status: "timeout", latencyMs: Date.now() - startedAt };
}

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  console.log(`NFR-6 load test: ${N} concurrent render requests against ${API_URL}`);

  const tmpDir = mkdtempSync(join(tmpdir(), "load-test-"));
  const fixturePath = join(tmpDir, "fixture.mp4");
  execFileSync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=15:duration=2",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
    "-shortest", "-pix_fmt", "yuv420p",
    fixturePath,
  ]);

  const mediaKey = `load-test/${randomUUID()}.mp4`;
  await uploadFile(mediaKey, fixturePath);

  const userId = await seedUser(N * 10 + 100); // PREVIEW_RENDER_COST_CREDITS=2 each, generous headroom
  const projectIds = await Promise.all(Array.from({ length: N }, () => seedProjectWithClip(userId, mediaKey)));
  // Every render route now requires a real bearer token (ADR-017) — signed directly rather than
  // going through POST /auth/signup, since this script already has DB access and a real
  // password isn't otherwise needed for a synthetic load-test user.
  const authHeader = { Authorization: `Bearer ${signAccessToken(userId)}` };

  const wallStart = Date.now();
  const results = await Promise.all(projectIds.map((id) => runOneRender(id, authHeader)));
  const wallElapsedMs = Date.now() - wallStart;

  const succeeded = results.filter((r) => r.status === "completed");
  const failed = results.filter((r) => r.status !== "completed");
  const latencies = succeeded.map((r) => r.latencyMs).sort((a, b) => a - b);

  console.log("\n=== NFR-6 load test results ===");
  console.log(`concurrent jobs: ${N}`);
  console.log(`succeeded: ${succeeded.length}, failed/timed out: ${failed.length}`);
  console.log(`wall clock for all ${N} jobs to finish: ${wallElapsedMs}ms`);
  if (latencies.length > 0) {
    console.log(`per-job latency (ms): min=${latencies[0]} p50=${percentile(latencies, 50)} p95=${percentile(latencies, 95)} max=${latencies[latencies.length - 1]}`);
  }
  if (failed.length > 0) {
    console.log("failures:", failed.map((f) => ({ projectId: f.projectId, status: f.status, error: f.error })));
  }

  await pool.end();
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
