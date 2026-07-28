import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { createProjectWithDefaultTimeline } from "../projects/create.js";
import { applyPreset, NoReadyMediaError, PresetNotFoundError } from "./apply.js";

// Integration test — requires a real Postgres reachable at DATABASE_URL, migrated AND seeded
// (`docker compose up -d postgres && npm run migrate --workspace apps/api`, which applies
// migrations/000002_seed_presets.sql). Per TESTING.md: the DB is never mocked here.

async function seedUser(): Promise<string> {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 1000) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  return rows[0].id;
}

async function seedReadyMedia(projectId: string, scenes: unknown, transcript: unknown, durationSec: number) {
  const { rows } = await pool.query(
    "INSERT INTO media (project_id, storage_key, duration_sec, status) VALUES ($1, $2, $3, 'ready') RETURNING id",
    [projectId, `${projectId}/fixture.mp4`, durationSec],
  );
  const mediaId = rows[0].id;
  await pool.query(
    "INSERT INTO media_analysis (media_id, transcript, scenes, tags, beats, faces) VALUES ($1, $2, $3, '[]', null, '[]')",
    [mediaId, JSON.stringify(transcript), JSON.stringify(scenes)],
  );
  return mediaId;
}

describe("applyPreset", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("rejects an unknown preset id", async () => {
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "test");
    await expect(applyPreset({ projectId: project.id, presetId: "does_not_exist" })).rejects.toBeInstanceOf(
      PresetNotFoundError,
    );
  });

  it("rejects when the project has no ready media", async () => {
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "test");
    await expect(applyPreset({ projectId: project.id, presetId: "quick_hook_15s" })).rejects.toBeInstanceOf(
      NoReadyMediaError,
    );
  });

  it("builds highlight clips + captions and logs every step to edl_operations (ADR-005/ADR-010)", async () => {
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "test");
    await seedReadyMedia(
      project.id,
      [
        { start_sec: 0, end_sec: 10 },
        { start_sec: 10, end_sec: 20 },
      ],
      [
        { word: "hey", start_sec: 11, end_sec: 11.3 },
        { word: "everyone", start_sec: 11.4, end_sec: 11.9 },
      ],
      20,
    );

    const result = await applyPreset({ projectId: project.id, presetId: "quick_hook_15s" });
    expect(result.edlVersionId).toBeTruthy();

    const { rows: edlRows } = await pool.query("SELECT edl FROM edl_versions WHERE id = $1", [result.edlVersionId]);
    const edl = edlRows[0].edl;
    const videoTrack = edl.tracks.find((t: { kind: string }) => t.kind === "video");
    const captionTrack = edl.tracks.find((t: { kind: string }) => t.kind === "caption");
    expect(videoTrack.clips.length).toBeGreaterThan(0);
    expect(captionTrack.clips.length).toBeGreaterThan(0);

    const ops = await pool.query("SELECT tool, reasoning FROM edl_operations WHERE project_id = $1 ORDER BY created_at", [
      project.id,
    ]);
    // one row per clip added (init_project + N add_clip_to_timeline + M add_text_overlay), each with reasoning
    expect(ops.rows.length).toBeGreaterThan(1);
    expect(ops.rows.every((r) => r.tool === "init_project" || typeof r.reasoning === "string")).toBe(true);
  });

  it("applies a pacing preset's referenced transition_pack between highlight clips (ADR-006 composability)", async () => {
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "test-transitions");
    await seedReadyMedia(
      project.id,
      [
        { start_sec: 0, end_sec: 10 },
        { start_sec: 10, end_sec: 20 },
        { start_sec: 20, end_sec: 30 },
      ],
      [],
      30,
    );

    const result = await applyPreset({ projectId: project.id, presetId: "smooth_story_30s" });
    const { rows: edlRows } = await pool.query("SELECT edl FROM edl_versions WHERE id = $1", [result.edlVersionId]);
    const videoTrack = edlRows[0].edl.tracks.find((t: { kind: string }) => t.kind === "video");

    expect(videoTrack.clips.length).toBeGreaterThan(1);
    expect(videoTrack.clips[0].transitions).toBeUndefined(); // first clip never gets a transitions.in
    for (const clip of videoTrack.clips.slice(1)) {
      expect(clip.transitions.in).toEqual({ type: "crossfade", duration_sec: 0.4 }); // crossfade_pack's config
    }
  });
});
