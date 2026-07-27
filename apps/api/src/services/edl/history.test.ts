import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { createProjectWithDefaultTimeline, DEFAULT_CAPTION_TRACK_ID } from "../projects/create.js";
import { performOperation } from "./mutate.js";
import { getHistory, revertToVersion, VersionNotFoundError } from "./history.js";

// Integration test — requires a real Postgres reachable at DATABASE_URL, migrated (per
// TESTING.md, never mocked).

async function seedProject() {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 100) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  return createProjectWithDefaultTimeline(rows[0].id, "history-test");
}

describe("getHistory / revertToVersion", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("lists every immutable version in chronological order", async () => {
    const project = await seedProject();
    await performOperation({
      projectId: project.id,
      actor: "user",
      rawOperation: {
        tool: "add_text_overlay",
        track_id: DEFAULT_CAPTION_TRACK_ID,
        clip: { id: "c1", media_id: null, in_point_sec: 0, out_point_sec: 1, start_time_sec: 0, effects: [], keyframes: [] },
      },
    });

    const history = await getHistory(project.id);
    expect(history.length).toBeGreaterThanOrEqual(2); // init_project + the add_text_overlay
    const timestamps = history.map((h) => new Date(h.created_at).getTime());
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  });

  it("revert repoints current_edl_version_id without creating a new version row", async () => {
    const project = await seedProject();
    const before = await getHistory(project.id);
    const firstVersionId = before[0].id;

    await performOperation({
      projectId: project.id,
      actor: "user",
      rawOperation: {
        tool: "add_text_overlay",
        track_id: DEFAULT_CAPTION_TRACK_ID,
        clip: { id: "c2", media_id: null, in_point_sec: 0, out_point_sec: 1, start_time_sec: 0, effects: [], keyframes: [] },
      },
    });
    const afterAdd = await getHistory(project.id);
    expect(afterAdd).toHaveLength(2);

    const revertedEdl = await revertToVersion(project.id, firstVersionId);
    const captionTrack = revertedEdl.tracks.find((t) => t.id === DEFAULT_CAPTION_TRACK_ID);
    expect(captionTrack?.clips).toHaveLength(0); // back to the empty init state

    const { rows } = await pool.query("SELECT current_edl_version_id FROM projects WHERE id = $1", [project.id]);
    expect(rows[0].current_edl_version_id).toBe(firstVersionId);

    // no new edl_versions row was created by reverting
    const afterRevert = await getHistory(project.id);
    expect(afterRevert).toHaveLength(2);
  });

  it("rejects reverting to a version id from a different project", async () => {
    const projectA = await seedProject();
    const projectB = await seedProject();
    const historyB = await getHistory(projectB.id);

    await expect(revertToVersion(projectA.id, historyB[0].id)).rejects.toBeInstanceOf(VersionNotFoundError);
  });
});
