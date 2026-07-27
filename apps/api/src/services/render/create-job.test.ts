import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { emptyEDL } from "@reels/edl-schema";
import { pool } from "../../db/pool.js";
import { createRenderJobWithCredits, InsufficientCreditsError, NoEDLError } from "./create-job.js";

// Integration test — requires a real Postgres reachable at DATABASE_URL, migrated
// (`docker compose up -d postgres && npm run migrate --workspace apps/api`). Per TESTING.md,
// the database is never mocked here: row-locking and transaction rollback behavior (ADR-008)
// are exactly what a mock would fail to catch.

async function seedUser(creditsBalance: number): Promise<string> {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', $2) RETURNING id",
    [`${randomUUID()}@test.local`, creditsBalance],
  );
  return rows[0].id;
}

async function seedProjectWithEDL(userId: string): Promise<string> {
  const { rows: projectRows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'test') RETURNING id", [
    userId,
  ]);
  const projectId = projectRows[0].id;
  const { rows: versionRows } = await pool.query(
    "INSERT INTO edl_versions (project_id, edl, created_by) VALUES ($1, $2, 'user') RETURNING id",
    [projectId, emptyEDL()],
  );
  await pool.query("UPDATE projects SET current_edl_version_id = $1 WHERE id = $2", [versionRows[0].id, projectId]);
  return projectId;
}

describe("createRenderJobWithCredits", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("debits credits and creates a render_jobs row atomically (TestRender_CreditsDebitedOnComplete precursor)", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProjectWithEDL(userId);

    const job = await createRenderJobWithCredits({ projectId, userId, exportSettings: {} });

    expect(job.status).toBe("queued");
    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(90); // RENDER_COST_CREDITS = 10

    const ledger = await pool.query("SELECT * FROM credits_ledger WHERE ref_id = $1", [job.id]);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].delta).toBe(-10);
  });

  it("rejects with InsufficientCreditsError and creates no render_jobs row (TestPostRender_InsufficientCredits_402)", async () => {
    const userId = await seedUser(1); // below RENDER_COST_CREDITS
    const projectId = await seedProjectWithEDL(userId);

    await expect(createRenderJobWithCredits({ projectId, userId, exportSettings: {} })).rejects.toBeInstanceOf(
      InsufficientCreditsError,
    );

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(1); // untouched — rollback, not partial debit

    const jobs = await pool.query("SELECT * FROM render_jobs WHERE project_id = $1", [projectId]);
    expect(jobs.rows).toHaveLength(0);
  });

  it("debits the cheaper PREVIEW_RENDER_COST_CREDITS when export_settings.preview is true", async () => {
    const userId = await seedUser(100);
    const projectId = await seedProjectWithEDL(userId);

    await createRenderJobWithCredits({ projectId, userId, exportSettings: { preview: true } });

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(98); // PREVIEW_RENDER_COST_CREDITS = 2, not 10
  });

  it("rejects with NoEDLError when the project has no EDL yet", async () => {
    const userId = await seedUser(100);
    const { rows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'no-edl') RETURNING id", [userId]);

    await expect(
      createRenderJobWithCredits({ projectId: rows[0].id, userId, exportSettings: {} }),
    ).rejects.toBeInstanceOf(NoEDLError);
  });
});
