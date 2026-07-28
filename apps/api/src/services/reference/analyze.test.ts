import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { createProjectWithDefaultTimeline } from "../projects/create.js";
import { analyzeReferenceUrl, ReferenceAnalysisError } from "./analyze.js";
import { InstagramOEmbedClient, StubReferenceMetadataClient } from "./metadata-client.js";

// Integration test — requires a real Postgres (per TESTING.md, never mocked) AND the real ML
// sidecar running at ML_SIDECAR_URL (default http://localhost:8000), since Priority 6's
// legal-boundary tests are exactly the ones that must not be faked with a mocked HTTP call: the
// guarantee we're proving is about what a REAL analysis pipeline does and doesn't persist.

async function seedUser(): Promise<string> {
  const { rows } = await pool.query("INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 100) RETURNING id", [
    `${randomUUID()}@test.local`,
  ]);
  return rows[0].id;
}

describe("analyzeReferenceUrl", () => {
  afterAll(async () => {
    await pool.end();
  });

  // TestReference_UnsupportedURL_FailsClosed / TestReference_OfficialMetadataOnlyPath
  it("fails closed and writes no reference_profiles row when no official metadata route exists for the URL", async () => {
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "ref-test-unsupported");

    await expect(
      analyzeReferenceUrl({
        projectId: project.id,
        sourceUrl: "https://example.com/definitely-not-instagram",
        client: new InstagramOEmbedClient("fake-token"),
      }),
    ).rejects.toBeInstanceOf(ReferenceAnalysisError);

    const { rows } = await pool.query("SELECT id FROM reference_profiles WHERE project_id = $1", [project.id]);
    expect(rows).toHaveLength(0); // no fallback path ran and left a row behind
  });

  // TestReference_NeverPersistsSourceMedia / TestReference_ProfileContainsNoRawFrames
  it("persists only an abstracted structural profile, never raw frame/audio data, for a real end-to-end analysis", { timeout: 20000 }, async () => {
    // A real network round-trip + ffmpeg/scenedetect/librosa analysis, not mocked — vitest's
    // default 5s budget is tight for that under full-suite concurrent load even though it's
    // comfortably ~1.3s in isolation (confirmed live: this test flaked at exactly 5000ms when
    // the whole suite ran together, never when run alone).
    const userId = await seedUser();
    const project = await createProjectWithDefaultTimeline(userId, "ref-test-happy-path");

    const fixtureUrl = process.env.REFERENCE_TEST_FIXTURE_URL ?? "http://localhost:8899/two_shot_cut.mp4";
    const profile = await analyzeReferenceUrl({
      projectId: project.id,
      sourceUrl: "https://instagram.com/reel/whatever",
      client: new StubReferenceMetadataClient(fixtureUrl),
    });

    expect(profile.status).toBe("ready");
    const structuralProfile = profile.structural_profile as Record<string, unknown>;

    // Exactly the abstracted structural fields — nothing frame/audio-shaped snuck in.
    expect(Object.keys(structuralProfile).sort()).toEqual(
      ["beat_grid", "cut_timing_offsets_sec", "duration_sec", "pacing_curve", "text_overlay_timing_pattern", "transitions"].sort(),
    );
    expect(Array.isArray(structuralProfile.cut_timing_offsets_sec)).toBe(true);
    expect(typeof structuralProfile.duration_sec).toBe("number");
    // A structural profile is small (offsets/curves), not media-sized — a raw frame or audio
    // buffer smuggled in as e.g. a base64 string would blow this budget immediately.
    expect(JSON.stringify(structuralProfile).length).toBeLessThan(5000);

    const { rows } = await pool.query("SELECT source_url FROM reference_profiles WHERE id = $1", [profile.id]);
    expect(rows[0].source_url).toBe("https://instagram.com/reel/whatever"); // the URL, not the media, is what's stored
  });
});
