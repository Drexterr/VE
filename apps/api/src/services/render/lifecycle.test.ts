import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { emptyEDL } from "@reels/edl-schema";
import { pool } from "../../db/pool.js";
import { finalizeRenderJob } from "./lifecycle.js";

// Integration test — requires a real Postgres reachable at DATABASE_URL, migrated. Per
// TESTING.md, the refund guard (refunded_at IS NULL) is exactly the kind of "does the atomic
// UPDATE...WHERE actually behave atomically" behavior a mock can't prove.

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
    "INSERT INTO render_jobs (project_id, edl_version_id, status, export_settings) VALUES ($1, $2, $3, $4) RETURNING id",
    [projectId, versionRows[0].id, status, JSON.stringify({ preview })],
  );
  return rows[0].id;
}

describe("finalizeRenderJob (ADR-024)", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("refunds RENDER_COST_CREDITS and marks the job cancelled", async () => {
    const userId = await seedUser(50);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "processing");
    // Debit happened at creation time, in the real flow — simulate it directly here since this
    // test is exercising finalize, not creation.
    await pool.query("UPDATE users SET credits_balance = credits_balance - 10 WHERE id = $1", [userId]);

    await finalizeRenderJob(jobId, "cancelled", null);

    const { rows: userRows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(userRows[0].credits_balance).toBe(50); // 50 - 10 (debit) + 10 (refund) = back to 50

    const { rows: jobRows } = await pool.query("SELECT status, refunded_at, error_msg FROM render_jobs WHERE id = $1", [jobId]);
    expect(jobRows[0].status).toBe("cancelled");
    expect(jobRows[0].refunded_at).not.toBeNull();
    expect(jobRows[0].error_msg).toBeNull();

    const ledger = await pool.query("SELECT * FROM credits_ledger WHERE ref_id = $1 AND reason = 'render_refund'", [jobId]);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].delta).toBe(10);
  });

  it("refunds the cheaper PREVIEW_RENDER_COST_CREDITS for a preview job", async () => {
    const userId = await seedUser(50);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "processing", true);
    await pool.query("UPDATE users SET credits_balance = credits_balance - 2 WHERE id = $1", [userId]);

    await finalizeRenderJob(jobId, "failed", "ffmpeg exited with code 1");

    const { rows: userRows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(userRows[0].credits_balance).toBe(50);

    const { rows: jobRows } = await pool.query("SELECT status, error_msg FROM render_jobs WHERE id = $1", [jobId]);
    expect(jobRows[0].status).toBe("failed");
    expect(jobRows[0].error_msg).toBe("ffmpeg exited with code 1");
  });

  it("refunds exactly once — a second call for the same job is a no-op, not a double credit", async () => {
    const userId = await seedUser(50);
    const projectId = await seedProject(userId);
    const jobId = await seedRenderJob(projectId, "processing");
    await pool.query("UPDATE users SET credits_balance = credits_balance - 10 WHERE id = $1", [userId]);

    await finalizeRenderJob(jobId, "cancelled", null);
    await finalizeRenderJob(jobId, "cancelled", null); // simulates a stalled-job re-run hitting the same checkpoint twice

    const { rows: userRows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(userRows[0].credits_balance).toBe(50); // not 60 — the second call must not refund again

    const ledger = await pool.query("SELECT * FROM credits_ledger WHERE ref_id = $1 AND reason = 'render_refund'", [jobId]);
    expect(ledger.rows).toHaveLength(1);
  });
});
