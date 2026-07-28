import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { pool } from "./db/pool.js";

// Route-wiring regression test. Found live: POST /projects/:projectId/renders was actually
// registered as POST /:projectId/renders (renders.ts's route pattern didn't include the
// "/projects" prefix its mount-at-"/" setup needed), so every call 404'd with Express's default
// "Cannot POST ..." page — but every *service-level* test (create-job.test.ts) called
// createRenderJobWithCredits() directly and never touched Express routing at all, so it never
// caught this. Only a real HTTP request through the real app object can.
//
// Requires a real Postgres reachable at DATABASE_URL, migrated (per TESTING.md, never mocked).

function isExpressDefault404(res: request.Response): boolean {
  return res.status === 404 && typeof res.text === "string" && res.text.includes("Cannot ");
}

async function seedUserAndProject(): Promise<{ userId: string; projectId: string }> {
  const { rows: userRows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 1000) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  const userId = userRows[0].id;
  const { rows: projectRows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'wiring-test') RETURNING id", [
    userId,
  ]);
  return { userId, projectId: projectRows[0].id };
}

describe("route wiring — every documented endpoint actually matches its intended path", () => {
  const app = createApp();

  afterAll(async () => {
    await pool.end();
  });

  it("GET /health", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
  });

  it("POST /projects", async () => {
    const res = await request(app).post("/projects").send({ user_id: randomUUID(), name: "x" });
    // 500 (FK violation on a fake user_id) is fine here — the point is the route matched at all,
    // not that this specific request succeeds.
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("POST /media/presign", async () => {
    const res = await request(app).post("/media/presign").send({ project_id: "x", filename: "a.mp4" });
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("GET /projects/:projectId/edl", async () => {
    const res = await request(app).get(`/projects/${randomUUID()}/edl`);
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("POST /projects/:projectId/renders — the exact path that was broken", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/renders`).send({ export_settings: {} });
    expect(isExpressDefault404(res)).toBe(false);
    // With a freshly-created project (no EDL committed beyond init), this should reach our own
    // 409 handler (NoEDLError) or succeed — either way, proof the route itself matched.
    expect([201, 402, 409]).toContain(res.status);
  });

  it("GET /renders/:id — route matches, then our own JSON 404 for the unknown id (not Express's default)", async () => {
    const res = await request(app).get(`/renders/${randomUUID()}`);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  it("GET /presets", async () => {
    const res = await request(app).get("/presets");
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("POST /presets/:presetId/apply", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post("/presets/quick_hook_15s/apply").send({ project_id: projectId });
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("POST /projects/:projectId/edits", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/edits`).send({ prompt: "add a caption" });
    // Whatever downstream status this produces (success, 402, or a 500 if no ANTHROPIC_API_KEY/
    // STUB_AGENT is configured in this environment) is fine — the point is the route matched.
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("GET /projects/:projectId/edl/history", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/edl/history`);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("POST /projects/:projectId/edl/revert", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/edl/revert`).send({ edl_version_id: randomUUID() });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404); // our own JSON 404 (VersionNotFoundError), unknown version id
  });

  it("POST /projects/:projectId/clips/:clipId/ai-cutout", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app)
      .post(`/projects/${projectId}/clips/${randomUUID()}/ai-cutout`)
      .send({ settings: { background_source: "transparent" } });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(400); // our own AiCutoutRequestError JSON (unknown clip), not Express's default
  });

  it("GET /projects/:projectId/clips/:clipId/ai-cutout", async () => {
    const res = await request(app).get(`/projects/${randomUUID()}/clips/${randomUUID()}/ai-cutout`);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it("POST /internal/cutouts/:cutoutId/ready — ML sidecar callback", async () => {
    const res = await request(app).post(`/internal/cutouts/${randomUUID()}/ready`).send({ matte_key: "mattes/x.webm" });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(204);
  });

  it("POST /projects/:projectId/reference-profiles", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/reference-profiles`).send({ url: "https://example.com/not-a-real-post" });
    expect(isExpressDefault404(res)).toBe(false);
    // 422 (our ReferenceAnalysisError, ADR-002 fail-closed) in the common case; 500 only if this
    // environment has neither STUB_REFERENCE_CLIENT nor a real Instagram token configured at all
    // (same tolerance as the /edits route above for STUB_AGENT/ANTHROPIC_API_KEY) — either way,
    // the point of this test is that the route itself matched.
    expect([422, 500]).toContain(res.status);
  });

  it("GET /projects/:projectId/reference-profiles", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/reference-profiles`);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("GET /auth/instagram/start", async () => {
    const res = await request(app).get("/auth/instagram/start").query({ user_id: randomUUID() });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(302); // redirects to Meta's OAuth dialog
    expect(res.headers.location).toContain("facebook.com");
  });

  it("GET /auth/instagram/callback", async () => {
    const res = await request(app).get("/auth/instagram/callback").query({ code: "x", state: randomUUID() });
    expect(isExpressDefault404(res)).toBe(false);
    // Redirects either way (success -> web app with ?instagram_connected=1, failure -> web app
    // with ?instagram_connect_error=...) unless this environment has neither
    // STUB_INSTAGRAM_CLIENT nor real Meta credentials configured at all, same tolerance pattern
    // as the other external-service routes above.
    expect([302, 500]).toContain(res.status);
  });

  it("POST /projects/:projectId/renders/:renderId/publish", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/renders/${randomUUID()}/publish`).send({});
    expect(isExpressDefault404(res)).toBe(false);
    expect([409, 422, 500]).toContain(res.status); // not connected, or no credentials configured
  });

  it("GET /publish-jobs/:id", async () => {
    const res = await request(app).get(`/publish-jobs/${randomUUID()}`);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  it("GET /internal/metrics/queues", async () => {
    const res = await request(app).get("/internal/metrics/queues");
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("render");
    expect(res.body).toHaveProperty("publish");
  });
});
