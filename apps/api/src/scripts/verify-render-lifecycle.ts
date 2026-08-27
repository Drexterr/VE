/**
 * ADR-024 real end-to-end verification: lifecycle.test.ts and retry-job.test.ts prove the
 * credit-refund SQL is correct in isolation, but only running the real processRenderJob against
 * a real ffmpeg encode proves cancellation actually interrupts an in-flight encode rather than
 * just flipping a status flag after the fact — same "prove it against the real thing" standard
 * as verify-speed-ramp-render.ts/verify-subject-track-render.ts.
 *
 * Self-contained — no running API server or separate render-worker process needed (unlike
 * load-test-renders.ts): this script imports processRenderJob directly and drives it with a
 * fabricated BullMQ-job-shaped object, seeding Postgres/MinIO by hand.
 *
 * Prerequisites: docker compose up -d && npm run migrate --workspace apps/api
 * Usage: tsx src/scripts/verify-render-lifecycle.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { toJsonb } from "../db/json.js";
import { uploadFile } from "../services/storage.js";
import { retryRenderJobWithCredits } from "../services/render/retry-job.js";
import { processRenderJob, type RenderJobLike } from "../workers/process-render-job.js";

const RENDER_COST_CREDITS = 10;
let failures = 0;

function check(label: string, pass: boolean, detail?: string) {
  if (pass) {
    console.log(`  PASS  ${label}`);
  } else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function seedUser(creditsBalance: number): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'verify-lifecycle', $2) RETURNING id",
    [`verify-lifecycle-${randomUUID()}@test.local`, creditsBalance],
  );
  return rows[0].id;
}

async function creditsBalance(userId: string): Promise<number> {
  const { rows } = await pool.query<{ credits_balance: number }>("SELECT credits_balance FROM users WHERE id = $1", [userId]);
  return rows[0].credits_balance;
}

async function seedProjectAndEDL(userId: string, mediaId: string | null, clipOutSec: number): Promise<string> {
  const { rows: projectRows } = await pool.query<{ id: string }>(
    "INSERT INTO projects (user_id, name) VALUES ($1, 'verify-lifecycle project') RETURNING id",
    [userId],
  );
  const projectId = projectRows[0].id;

  const edl = {
    version: 0,
    export: { aspect_ratio: "9:16" },
    tracks: [
      {
        id: "video-1",
        kind: "video",
        clips: [
          {
            id: "clip-1",
            media_id: mediaId ?? randomUUID(), // a random, never-seeded id on purpose for the failure-path tests
            in_point_sec: 0,
            out_point_sec: clipOutSec,
            start_time_sec: 0,
            effects: [],
            keyframes: [],
          },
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

async function pointClipAtRealMedia(projectId: string, mediaId: string): Promise<void> {
  const { rows } = await pool.query<{ id: string; edl: unknown }>(
    "SELECT id, edl FROM edl_versions WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1",
    [projectId],
  );
  const edl = rows[0].edl as { tracks: { clips: { media_id: string }[] }[] };
  edl.tracks[0].clips[0].media_id = mediaId;
  await pool.query("UPDATE edl_versions SET edl = $1 WHERE id = $2", [toJsonb(edl), rows[0].id]);
}

async function seedRenderJob(projectId: string, preview: boolean): Promise<string> {
  const { rows: projectRows } = await pool.query<{ current_edl_version_id: string }>(
    "SELECT current_edl_version_id FROM projects WHERE id = $1",
    [projectId],
  );
  const { rows } = await pool.query<{ id: string }>(
    "INSERT INTO render_jobs (project_id, edl_version_id, export_settings) VALUES ($1, $2, $3) RETURNING id",
    [projectId, projectRows[0].current_edl_version_id, JSON.stringify({ preview })],
  );
  return rows[0].id;
}

async function debit(userId: string, amount: number): Promise<void> {
  await pool.query("UPDATE users SET credits_balance = credits_balance - $1 WHERE id = $2", [amount, userId]);
}

async function getJob(id: string) {
  const { rows } = await pool.query(
    "SELECT status, stage, output_key, refunded_at, error_msg FROM render_jobs WHERE id = $1",
    [id],
  );
  return rows[0];
}

async function waitForStage(id: string, stage: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await getJob(id);
    if (job.stage === stage) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function fakeJob(renderJobId: string, attemptsMade: number, attempts: number): RenderJobLike {
  return { data: { render_job_id: renderJobId }, attemptsMade, opts: { attempts } };
}

async function main() {
  console.log("Building a 12s 1080x1920-ready source fixture (long enough for a real 'final'-quality encode to take real seconds)...");
  const tmpDir = mkdtempSync(join(tmpdir(), "verify-lifecycle-"));
  const sourcePath = join(tmpDir, "source.mp4");
  // compile.ts's filtergraph always references an `:a` stream (ADR-018's `[0:a]atrim=...` etc.)
  // — a video-only source (no audio input) makes ffmpeg's filtergraph-binding fail before it
  // ever gets to the encode, the same "matches no streams" shape every other verify script's
  // fixture avoids by pairing its color/testsrc video with a `sine=` lavfi audio source.
  execFileSync("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", "testsrc=size=1080x1920:duration=12:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
    "-pix_fmt", "yuv420p",
    "-shortest",
    sourcePath,
  ], { stdio: "pipe" });

  const mediaKey = `verify-lifecycle/${randomUUID()}.mp4`;
  await uploadFile(mediaKey, sourcePath);

  const userId = await seedUser(1000);
  // media rows are FK'd to a project — a dedicated throwaway "holder" project, not shared with
  // any of the per-test projects seeded below, since this one media row is reused across all of
  // them (there's no reason to re-upload the same 12s fixture per test).
  const { rows: holderRows } = await pool.query<{ id: string }>(
    "INSERT INTO projects (user_id, name) VALUES ($1, 'media-holder') RETURNING id",
    [userId],
  );
  const { rows: mediaRows } = await pool.query<{ id: string }>(
    "INSERT INTO media (project_id, storage_key, duration_sec, status) VALUES ($1, $2, 12, 'ready') RETURNING id",
    [holderRows[0].id, mediaKey],
  );
  const mediaId = mediaRows[0].id;

  // --- Test A: cancel a queued job before any work starts — must be near-instant. ---
  console.log("\n[A] Cancel a queued job (never picked up) — should finalize instantly, no ffmpeg run");
  {
    const projectId = await seedProjectAndEDL(userId, mediaId, 12);
    const jobId = await seedRenderJob(projectId, false);
    await debit(userId, RENDER_COST_CREDITS);
    const before = await creditsBalance(userId);
    await pool.query("UPDATE render_jobs SET cancel_requested = true WHERE id = $1", [jobId]);

    const startedAt = Date.now();
    await processRenderJob(fakeJob(jobId, 1, 3));
    const elapsedMs = Date.now() - startedAt;

    const job = await getJob(jobId);
    check("finalizes as cancelled", job.status === "cancelled", `status=${job.status}`);
    check("finalizes in well under a second (no encode attempted)", elapsedMs < 1000, `${elapsedMs}ms`);
    check("output_key stays null", job.output_key === null);
    const after = await creditsBalance(userId);
    check("refunds the full RENDER_COST_CREDITS", after === before + RENDER_COST_CREDITS, `before=${before} after=${after}`);
  }

  // --- Test B: full uncancelled render — baseline timing + proves nothing broke. ---
  console.log("\n[B] Full render, no cancellation — establishes a real baseline duration");
  let baselineMs = 0;
  {
    const projectId = await seedProjectAndEDL(userId, mediaId, 12);
    const jobId = await seedRenderJob(projectId, false);
    await debit(userId, RENDER_COST_CREDITS);

    const startedAt = Date.now();
    await processRenderJob(fakeJob(jobId, 1, 3));
    baselineMs = Date.now() - startedAt;

    const job = await getJob(jobId);
    check("completes successfully", job.status === "completed", `status=${job.status} error=${job.error_msg}`);
    check("output_key is set", typeof job.output_key === "string" && job.output_key.length > 0);
    console.log(`  (baseline full encode took ${baselineMs}ms)`);
  }

  // --- Test C: cancel DURING encode — the sharpest check: real early termination, not a status flip after the fact. ---
  console.log("\n[C] Cancel mid-encode — must actually kill ffmpeg early, not just relabel a finished render");
  {
    const projectId = await seedProjectAndEDL(userId, mediaId, 12);
    const jobId = await seedRenderJob(projectId, false);
    await debit(userId, RENDER_COST_CREDITS);
    const before = await creditsBalance(userId);

    const startedAt = Date.now();
    const runPromise = processRenderJob(fakeJob(jobId, 1, 3));
    const reachedEncoding = await waitForStage(jobId, "encoding", 15000);
    check("worker actually reaches the encoding stage before we cancel", reachedEncoding);

    await pool.query("UPDATE render_jobs SET cancel_requested = true WHERE id = $1", [jobId]);
    await runPromise; // must resolve cleanly (not throw) — cancellation isn't a failure
    const elapsedMs = Date.now() - startedAt;

    const job = await getJob(jobId);
    check("finalizes as cancelled", job.status === "cancelled", `status=${job.status}`);
    check("output_key stays null — never finished encoding, never uploaded", job.output_key === null);
    check(
      `stops meaningfully earlier than the full ${baselineMs}ms baseline`,
      elapsedMs < baselineMs * 0.85,
      `cancelled run took ${elapsedMs}ms`,
    );
    const after = await creditsBalance(userId);
    check("refunds the full RENDER_COST_CREDITS", after === before + RENDER_COST_CREDITS, `before=${before} after=${after}`);
  }

  // --- Test D: final-attempt failure — refunds and marks failed. ---
  console.log("\n[D] Final-attempt failure (bad media_id) — marks failed and refunds");
  let failedJobId = "";
  let failedProjectId = "";
  {
    failedProjectId = await seedProjectAndEDL(userId, null, 12); // null -> a random, never-seeded media_id
    failedJobId = await seedRenderJob(failedProjectId, false);
    await debit(userId, RENDER_COST_CREDITS);
    const before = await creditsBalance(userId);

    let threw = false;
    try {
      await processRenderJob(fakeJob(failedJobId, 1, 1)); // attemptsMade === attempts: this IS the final attempt
    } catch {
      threw = true;
    }
    check("processRenderJob rethrows (so BullMQ's own bookkeeping agrees the job failed)", threw);

    const job = await getJob(failedJobId);
    check("marks the job failed", job.status === "failed", `status=${job.status}`);
    check("records the real error", typeof job.error_msg === "string" && job.error_msg.includes("media not found"), job.error_msg);
    const after = await creditsBalance(userId);
    check("refunds on final-attempt failure", after === before + RENDER_COST_CREDITS, `before=${before} after=${after}`);
  }

  // --- Test E: non-final attempt failure — must NOT finalize or refund, must stay "processing". ---
  console.log("\n[E] Non-final-attempt failure — must stay processing, must NOT refund (BullMQ will retry)");
  {
    const projectId = await seedProjectAndEDL(userId, null, 12);
    const jobId = await seedRenderJob(projectId, false);
    await debit(userId, RENDER_COST_CREDITS);
    const before = await creditsBalance(userId);

    let threw = false;
    try {
      await processRenderJob(fakeJob(jobId, 1, 3)); // attemptsMade=1 of 3 — NOT final
    } catch {
      threw = true;
    }
    check("processRenderJob rethrows (so BullMQ schedules the retry)", threw);

    const job = await getJob(jobId);
    check("status stays 'processing', not overwritten to 'failed'", job.status === "processing", `status=${job.status}`);
    check("refunded_at stays null", job.refunded_at === null);
    const after = await creditsBalance(userId);
    check("credits are NOT refunded on a retryable attempt", after === before, `before=${before} after=${after}`);
  }

  // --- Test F: retry after a real failure — re-debits and, once the underlying issue is fixed, actually succeeds. ---
  console.log("\n[F] Retry a failed job after fixing the underlying EDL — re-debits and completes for real");
  {
    const before = await creditsBalance(userId);
    const retried = await retryRenderJobWithCredits(failedJobId, userId);
    check("retry resets the job to queued", retried.status === "queued", `status=${retried.status}`);
    const afterDebit = await creditsBalance(userId);
    check("retry re-debits RENDER_COST_CREDITS", afterDebit === before - RENDER_COST_CREDITS, `before=${before} after=${afterDebit}`);

    await pointClipAtRealMedia(failedProjectId, mediaId); // simulate the user fixing the actual problem
    await processRenderJob(fakeJob(failedJobId, 1, 3));

    const job = await getJob(failedJobId);
    check("the retried render completes successfully this time", job.status === "completed", `status=${job.status} error=${job.error_msg}`);
    check("output_key is set on the retried success", typeof job.output_key === "string" && job.output_key.length > 0);
  }

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  await pool.end();
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
