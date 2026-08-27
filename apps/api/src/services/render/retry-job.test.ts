import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { emptyEDL } from "@reels/edl-schema";
import { pool } from "../../db/pool.js";
import { InsufficientCreditsError, NotRetryableError, retryRenderJobWithCredits } from "./retry-job.js";

// Integration test — requires a real Postgres + Redis (retryRenderJobWithCredits enqueues onto
// the real `render` BullMQ queue, same as createRenderJobWithCredits does — nothing here mocks
// the queue, matching create-job.test.ts's existing pattern).

async function seedUser(creditsBalance: number): Promise<string> {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', $2) RETURNING id",
    [`${randomUUID()}@test.local`, creditsBalance],
  );
  return rows[0].id;
}

async function seedProject(userId: string): Promise<string> {
  const { rows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'test') RETURNING id", [userId]);
  return rows[0].id;
}

async function seedRenderJob(projectId: string, status: string, preview = false): Promise<string> {
  const { rows: versionRows } = await pool.query(
    "INSERT INTO edl_versions (project_id, edl, created_by) VALUES ($1, $2, 'user') RETURNING id",
    [projectId, emptyEDL()],
  );
  const { rows } = await pool.query(
    `INSERT INTO render_jobs (project_id, edl_version_id, status, export_settings, error_msg, progress, stage, refunded_at)
     VALUES ($1, $2, $3, $4, 'boom', 100, 'encoding', now()) RETURNING id`,
    [projectId, versionRows[0].id, status, JSON.stringify({ preview })],
  );
  return rows[0].id;
}

describe("retryRenderJobWithCredits (ADR-024)", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("re-debits credits and resets the job to queued with a clean slate", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "failed");

    const job = await retryRenderJobWithCredits(jobId, userId);

    expect(job.status).toBe("queued");
    expect(job.error_msg).toBeNull();
    expect(job.progress).toBe(0);
    expect(job.stage).toBeNull();
    expect(job.refunded_at).toBeNull();

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(90); // RENDER_COST_CREDITS = 10, debited again

    const ledger = await pool.query("SELECT * FROM credits_ledger WHERE ref_id = $1 AND reason = 'render'", [jobId]);
    expect(ledger.rows).toHaveLength(1); // exactly one fresh debit for this retry
  });

  it("re-debits the cheaper preview cost for a preview job's retry", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "failed", true);

    await retryRenderJobWithCredits(jobId, userId);

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(98); // PREVIEW_RENDER_COST_CREDITS = 2
  });

  it("rejects with NotRetryableError for a job that isn't failed, and debits nothing", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "completed");

    await expect(retryRenderJobWithCredits(jobId, userId)).rejects.toBeInstanceOf(NotRetryableError);

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(100); // untouched
  });

  it("rejects with NotRetryableError for a cancelled job — cancellation was deliberate, not an error", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "cancelled");

    await expect(retryRenderJobWithCredits(jobId, userId)).rejects.toBeInstanceOf(NotRetryableError);
  });

  it("rejects with InsufficientCreditsError and leaves the job untouched (still failed)", async () => {
    const userId = await seedUser(1); // below RENDER_COST_CREDITS
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "failed");

    await expect(retryRenderJobWithCredits(jobId, userId)).rejects.toBeInstanceOf(InsufficientCreditsError);

    const { rows } = await pool.query("SELECT status, credits_balance FROM render_jobs JOIN users ON users.id = $2 WHERE render_jobs.id = $1", [
      jobId,
      userId,
    ]);
    expect(rows[0].status).toBe("failed"); // rolled back, not left half-reset
    expect(rows[0].credits_balance).toBe(1);
  });

  it("a second concurrent-style retry on the same job fails once the first has already flipped it to queued", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "failed");

    await retryRenderJobWithCredits(jobId, userId);
    await expect(retryRenderJobWithCredits(jobId, userId)).rejects.toBeInstanceOf(NotRetryableError);

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(90); // only the first retry's debit took effect
  });
});
