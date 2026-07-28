import { randomUUID } from "node:crypto";
import { emptyEDL } from "@reels/edl-schema";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { upsertInstagramConnection } from "../../repositories/instagram_connections.js";
import {
  MAX_REELS_DURATION_SEC,
  NotConnectedError,
  PublishRequestError,
  RateLimitExceededError,
  RATE_LIMIT_WINDOW_POSTS,
  requestPublish,
} from "./publish.js";
import { StubInstagramClient } from "./instagram-client.js";

// Integration test — requires a real Postgres (per TESTING.md, never mocked) and Redis (the
// happy-path case enqueues a real BullMQ job).

async function seedUser(): Promise<string> {
  const { rows } = await pool.query("INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 0) RETURNING id", [
    `${randomUUID()}@test.local`,
  ]);
  return rows[0].id;
}

async function seedProject(userId: string): Promise<string> {
  const { rows: projectRows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'publish-test') RETURNING id", [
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

async function seedCompletedRenderJob(projectId: string, durationSec: number): Promise<string> {
  const { rows: project } = await pool.query("SELECT current_edl_version_id FROM projects WHERE id = $1", [projectId]);
  const { rows } = await pool.query(
    `INSERT INTO render_jobs (project_id, edl_version_id, status, export_settings, output_key, duration_sec)
     VALUES ($1, $2, 'completed', '{}', 'renders/test.mp4', $3) RETURNING id`,
    [projectId, project[0].current_edl_version_id, durationSec],
  );
  return rows[0].id;
}

async function connectStubAccount(userId: string): Promise<void> {
  await upsertInstagramConnection({
    userId,
    igBusinessAccountId: "ig-1",
    igPageId: "page-1",
    accessToken: "stub-token",
    tokenExpiresAt: new Date(Date.now() + 3600_000),
  });
}

describe("requestPublish", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("rejects with NotConnectedError when the user has no instagram_connections row", async () => {
    const userId = await seedUser();
    const projectId = await seedProject(userId);
    const renderJobId = await seedCompletedRenderJob(projectId, 20);

    await expect(requestPublish({ userId, renderJobId, client: new StubInstagramClient() })).rejects.toBeInstanceOf(
      NotConnectedError,
    );
  });

  it("rejects with PublishRequestError when the render isn't completed yet", async () => {
    const userId = await seedUser();
    await connectStubAccount(userId);
    const projectId = await seedProject(userId);
    const { rows } = await pool.query(
      `INSERT INTO render_jobs (project_id, edl_version_id, status, export_settings)
       SELECT id, current_edl_version_id, 'queued', '{}' FROM projects WHERE id = $1 RETURNING id`,
      [projectId],
    );

    await expect(
      requestPublish({ userId, renderJobId: rows[0].id, client: new StubInstagramClient() }),
    ).rejects.toBeInstanceOf(PublishRequestError);
  });

  it("rejects with PublishRequestError when the render exceeds the Reels duration limit (SRD §9)", async () => {
    const userId = await seedUser();
    await connectStubAccount(userId);
    const projectId = await seedProject(userId);
    const renderJobId = await seedCompletedRenderJob(projectId, MAX_REELS_DURATION_SEC + 30);

    await expect(
      requestPublish({ userId, renderJobId, client: new StubInstagramClient() }),
    ).rejects.toBeInstanceOf(PublishRequestError);
  });

  it("rejects with RateLimitExceededError at the 100-posts-per-24h cap (SRD §9)", async () => {
    const userId = await seedUser();
    await connectStubAccount(userId);
    const projectId = await seedProject(userId);
    const renderJobId = await seedCompletedRenderJob(projectId, 20);

    // Seed RATE_LIMIT_WINDOW_POSTS already-published jobs in the last 24h for this user.
    for (let i = 0; i < RATE_LIMIT_WINDOW_POSTS; i++) {
      await pool.query(
        `INSERT INTO publish_jobs (render_job_id, user_id, status, ig_container_id, ig_media_id) VALUES ($1, $2, 'published', 'c', 'm')`,
        [renderJobId, userId],
      );
    }

    await expect(
      requestPublish({ userId, renderJobId, client: new StubInstagramClient() }),
    ).rejects.toBeInstanceOf(RateLimitExceededError);
  });

  it("creates a container_created publish_jobs row and enqueues a publish job on the happy path", async () => {
    const userId = await seedUser();
    await connectStubAccount(userId);
    const projectId = await seedProject(userId);
    const renderJobId = await seedCompletedRenderJob(projectId, 20);

    const publishJob = await requestPublish({ userId, renderJobId, caption: "hello world", client: new StubInstagramClient() });

    expect(publishJob.status).toBe("container_created");
    expect(publishJob.ig_container_id).toMatch(/^stub-container-/);
    expect(publishJob.caption).toBe("hello world");

    const { rows } = await pool.query("SELECT * FROM publish_jobs WHERE id = $1", [publishJob.id]);
    expect(rows).toHaveLength(1);
  });
});
