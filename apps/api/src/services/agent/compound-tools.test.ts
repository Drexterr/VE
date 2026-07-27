import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { createProjectWithDefaultTimeline, DEFAULT_CAPTION_TRACK_ID, DEFAULT_VIDEO_TRACK_ID } from "../projects/create.js";
import { performOperation } from "../edl/mutate.js";
import { CompoundToolError, expandCompoundTool, snapToNearestBeat } from "./compound-tools.js";

describe("snapToNearestBeat", () => {
  it("returns the closest beat time", () => {
    expect(snapToNearestBeat(1.1, [0, 1, 2, 3])).toBe(1);
    expect(snapToNearestBeat(1.6, [0, 1, 2, 3])).toBe(2);
  });

  it("returns the input unchanged when there are no beats", () => {
    expect(snapToNearestBeat(1.1, [])).toBe(1.1);
  });

  it("picks the first closest beat on an exact tie", () => {
    expect(snapToNearestBeat(1.5, [1, 2])).toBe(1);
  });
});

// Integration tests — requires a real Postgres reachable at DATABASE_URL, migrated (per
// TESTING.md, never mocked). Compound tools read media_analysis, which only exists in the DB.

async function seedUserAndProject() {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 1000) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  const userId = rows[0].id;
  const project = await createProjectWithDefaultTimeline(userId, "compound-tool-test");
  return { userId, project };
}

async function seedMediaWithAnalysis(projectId: string, transcript: unknown, beats: unknown) {
  const { rows } = await pool.query(
    "INSERT INTO media (project_id, storage_key, duration_sec, status) VALUES ($1, $2, 10, 'ready') RETURNING id",
    [projectId, `${projectId}/fixture.mp4`],
  );
  const mediaId = rows[0].id;
  await pool.query(
    "INSERT INTO media_analysis (media_id, transcript, scenes, tags, beats, faces) VALUES ($1, $2, '[]', '[]', $3, '[]')",
    [mediaId, JSON.stringify(transcript), beats ? JSON.stringify(beats) : null],
  );
  return mediaId;
}

afterAll(async () => {
  await pool.end();
});

describe("expandCompoundTool: add_caption_track", () => {
  it("builds caption clips from the transcript and applies each through performOperation", async () => {
    const { project } = await seedUserAndProject();
    const mediaId = await seedMediaWithAnalysis(
      project.id,
      [
        { word: "hey", start_sec: 0, end_sec: 0.3 },
        { word: "there", start_sec: 0.4, end_sec: 0.7 },
      ],
      null,
    );

    const results = await expandCompoundTool(
      project.id,
      "add_caption_track",
      { track_id: DEFAULT_CAPTION_TRACK_ID, media_id: mediaId, style_preset: "bold_pop_on" },
      "auto-captioning",
    );

    expect(results.length).toBeGreaterThan(0);
    const captionTrack = results[results.length - 1].edl.tracks.find((t) => t.id === DEFAULT_CAPTION_TRACK_ID);
    expect(captionTrack?.clips.length).toBeGreaterThan(0);

    const ops = await pool.query("SELECT tool, reasoning FROM edl_operations WHERE project_id = $1 AND actor = 'agent'", [
      project.id,
    ]);
    expect(ops.rows.every((r) => r.tool === "add_text_overlay" && r.reasoning === "auto-captioning")).toBe(true);
  });

  it("rejects with CompoundToolError when the media has no transcript", async () => {
    const { project } = await seedUserAndProject();
    const mediaId = await seedMediaWithAnalysis(project.id, [], null);

    await expect(
      expandCompoundTool(
        project.id,
        "add_caption_track",
        { track_id: DEFAULT_CAPTION_TRACK_ID, media_id: mediaId, style_preset: "bold_pop_on" },
        undefined,
      ),
    ).rejects.toBeInstanceOf(CompoundToolError);
  });
});

describe("expandCompoundTool: sync_cuts_to_beat", () => {
  it("snaps every clip on the track to the nearest beat", async () => {
    const { project } = await seedUserAndProject();
    const mediaId = await seedMediaWithAnalysis(project.id, [], { beat_times_sec: [0, 1, 2, 3], tempo_bpm: 60 });

    // seed two clips on the video track, off-beat
    await performOperation({
      projectId: project.id,
      actor: "user",
      rawOperation: {
        tool: "add_clip_to_timeline",
        track_id: DEFAULT_VIDEO_TRACK_ID,
        clip: { id: "c1", media_id: mediaId, in_point_sec: 0, out_point_sec: 1, start_time_sec: 0.4, effects: [], keyframes: [] },
      },
    });
    await performOperation({
      projectId: project.id,
      actor: "user",
      rawOperation: {
        tool: "add_clip_to_timeline",
        track_id: DEFAULT_VIDEO_TRACK_ID,
        clip: { id: "c2", media_id: mediaId, in_point_sec: 0, out_point_sec: 1, start_time_sec: 1.6, effects: [], keyframes: [] },
      },
    });

    const results = await expandCompoundTool(
      project.id,
      "sync_cuts_to_beat",
      { track_id: DEFAULT_VIDEO_TRACK_ID, media_id: mediaId },
      "syncing to beat",
    );

    expect(results).toHaveLength(2); // both clips were off-beat, both got a move_clip
    const finalEdl = results[results.length - 1].edl;
    const videoTrack = finalEdl.tracks.find((t) => t.id === DEFAULT_VIDEO_TRACK_ID);
    const starts = videoTrack?.clips.map((c) => c.start_time_sec).sort();
    expect(starts).toEqual([0, 2]);
  });

  it("rejects with CompoundToolError when the media has no beat grid", async () => {
    const { project } = await seedUserAndProject();
    const mediaId = await seedMediaWithAnalysis(project.id, [], null);

    await expect(
      expandCompoundTool(project.id, "sync_cuts_to_beat", { track_id: DEFAULT_VIDEO_TRACK_ID, media_id: mediaId }, undefined),
    ).rejects.toBeInstanceOf(CompoundToolError);
  });
});
