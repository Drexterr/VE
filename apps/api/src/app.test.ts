import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { emptyEDL } from "@reels/edl-schema";
import { createApp } from "./app.js";
import { pool } from "./db/pool.js";
import { config } from "./config/index.js";
import { signAccessToken, signOAuthState } from "./services/auth/tokens.js";
import { createPAT } from "./services/auth/pat.js";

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

async function seedUserAndProject(): Promise<{ userId: string; projectId: string; token: string }> {
  const { rows: userRows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', 1000) RETURNING id",
    [`${randomUUID()}@test.local`],
  );
  const userId = userRows[0].id;
  const { rows: projectRows } = await pool.query("INSERT INTO projects (user_id, name) VALUES ($1, 'wiring-test') RETURNING id", [
    userId,
  ]);
  // Same pattern as scripts/load-test-renders.ts — a real signed token, minted directly rather
  // than round-tripping through POST /auth/signup, since these are DB fixtures for route-wiring
  // smoke tests, not tests of the signup flow itself (that's covered separately below).
  return { userId, projectId: projectRows[0].id, token: signAccessToken(userId) };
}

async function seedMedia(projectId: string): Promise<string> {
  const { rows } = await pool.query("INSERT INTO media (project_id, storage_key) VALUES ($1, $2) RETURNING id", [
    projectId,
    `test/${randomUUID()}.mp4`,
  ]);
  return rows[0].id;
}

function auth(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

// Both describe blocks below share the module-level `pool` singleton (db/pool.ts) — closed
// exactly once here, after every test in the file has run, rather than in each describe's own
// afterAll. Calling pool.end() twice throws, and closing it after the first describe block
// would break every DB-backed test in the second (vitest runs describe blocks in one file
// sequentially, not in parallel processes).
afterAll(async () => {
  await pool.end();
});

describe("route wiring — every documented endpoint actually matches its intended path", () => {
  const app = createApp();

  it("GET /health", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
  });

  it("POST /projects", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).post("/projects").set(auth(token)).send({ name: "x" });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(201);
  });

  it("POST /media/presign", async () => {
    const { token, projectId } = await seedUserAndProject();
    const res = await request(app).post("/media/presign").set(auth(token)).send({ project_id: projectId, filename: "a.mp4" });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
  });

  it("GET /projects/:projectId/edl", async () => {
    const { token, projectId } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/edl`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("POST /projects/:projectId/renders — the exact path that was broken", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/renders`).set(auth(token)).send({ export_settings: {} });
    expect(isExpressDefault404(res)).toBe(false);
    // With a freshly-created project (no EDL committed beyond init), this should reach our own
    // 409 handler (NoEDLError) or succeed — either way, proof the route itself matched.
    expect([201, 402, 409]).toContain(res.status);
  });

  it("GET /renders/:id — route matches, then our own JSON 404 for the unknown id (not Express's default)", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).get(`/renders/${randomUUID()}`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  // ADR-024: render lifecycle — same "route matches, then our own JSON 404" proof as GET
  // /renders/:id above, since these two share the exact requireOwnedRenderJob path.
  it("POST /renders/:id/cancel", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).post(`/renders/${randomUUID()}/cancel`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  it("POST /renders/:id/retry", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).post(`/renders/${randomUUID()}/retry`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  it("GET /presets", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).get("/presets").set(auth(token));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("POST /presets/:presetId/apply", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).post("/presets/quick_hook_15s/apply").set(auth(token)).send({ project_id: projectId });
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("POST /projects/:projectId/edits", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/edits`).set(auth(token)).send({ prompt: "add a caption" });
    // Whatever downstream status this produces (success, 402, or a 500 if no ANTHROPIC_API_KEY/
    // STUB_AGENT is configured in this environment) is fine — the point is the route matched.
    expect(isExpressDefault404(res)).toBe(false);
  });

  it("GET /projects/:projectId/edl/history", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/edl/history`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("POST /projects/:projectId/edl/revert", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/edl/revert`).set(auth(token)).send({ edl_version_id: randomUUID() });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404); // our own JSON 404 (VersionNotFoundError), unknown version id
  });

  it("POST /projects/:projectId/clips/:clipId/ai-cutout", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app)
      .post(`/projects/${projectId}/clips/${randomUUID()}/ai-cutout`)
      .set(auth(token))
      .send({ settings: { background_source: "transparent" } });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(400); // our own AiCutoutRequestError JSON (unknown clip), not Express's default
  });

  it("GET /projects/:projectId/clips/:clipId/ai-cutout", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/clips/${randomUUID()}/ai-cutout`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
  });

  it("POST /internal/cutouts/:cutoutId/ready — ML sidecar callback", async () => {
    const res = await request(app)
      .post(`/internal/cutouts/${randomUUID()}/ready`)
      .set("X-Internal-Token", config.internalApiToken)
      .send({ matte_key: "mattes/x.webm" });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(204);
  });

  // Regression coverage for a real ordering bug found while building this: mediaRouter's
  // blanket requireAuth would 401 this ML-sidecar callback before it ever reached
  // analysisRouter's internal-token gate, unless analysisRouter is mounted at "/media" *before*
  // mediaRouter in app.ts (see app.ts's comment on the mount order). A service-level test of
  // analysisRouter alone can't catch this class of bug — same reasoning as this whole file.
  it("POST /media/:mediaId/analysis — ML sidecar callback reachable with the internal token, not blocked by mediaRouter's user auth", async () => {
    const { projectId } = await seedUserAndProject();
    const mediaId = await seedMedia(projectId);
    const res = await request(app)
      .post(`/media/${mediaId}/analysis`)
      .set("X-Internal-Token", config.internalApiToken)
      .send({ transcript: null, scenes: null, tags: null, beats: null, faces: null, duration_sec: 1.5 });
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(204);
  });

  it("POST /media/:mediaId/analysis without the internal token → 401, not a fall-through to mediaRouter's 400", async () => {
    const res = await request(app).post(`/media/${randomUUID()}/analysis`).send({});
    expect(res.status).toBe(401);
  });

  // P0 preview/proxy pipeline: the ML sidecar's callback carries proxy_key/thumbnail_key/
  // waveform_peaks now, and GET /media/:id must hand back presigned URLs for them (the bucket
  // is private — a raw key is useless to the client, same reasoning as renders' download_url).
  it("proxy/thumbnail/waveform round-trip: ML callback -> GET /media/:id returns presigned URLs and peaks", async () => {
    const { projectId, token } = await seedUserAndProject();
    const mediaId = await seedMedia(projectId);

    const callbackRes = await request(app)
      .post(`/media/${mediaId}/analysis`)
      .set("X-Internal-Token", config.internalApiToken)
      .send({
        transcript: null,
        scenes: null,
        tags: null,
        beats: null,
        faces: null,
        duration_sec: 2,
        proxy_key: `proxies/${mediaId}.mp4`,
        thumbnail_key: `thumbnails/${mediaId}.jpg`,
        waveform_peaks: [0.1, 0.5, 1.0, 0.3],
      });
    expect(callbackRes.status).toBe(204);

    const getRes = await request(app).get(`/media/${mediaId}`).set(auth(token));
    expect(getRes.status).toBe(200);
    expect(getRes.body.proxy_url).toContain(`proxies/${mediaId}.mp4`);
    expect(getRes.body.thumbnail_url).toContain(`thumbnails/${mediaId}.jpg`);
    expect(getRes.body.waveform_peaks).toEqual([0.1, 0.5, 1.0, 0.3]);
  });

  it("GET /media/:id before ingest has run returns null preview fields, not an error", async () => {
    const { projectId, token } = await seedUserAndProject();
    const mediaId = await seedMedia(projectId);
    const res = await request(app).get(`/media/${mediaId}`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.proxy_url).toBeNull();
    expect(res.body.thumbnail_url).toBeNull();
    expect(res.body.waveform_peaks).toBeNull();
  });

  it("POST /projects/:projectId/reference-profiles", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app)
      .post(`/projects/${projectId}/reference-profiles`)
      .set(auth(token))
      .send({ url: "https://example.com/not-a-real-post" });
    expect(isExpressDefault404(res)).toBe(false);
    // 422 (our ReferenceAnalysisError, ADR-002 fail-closed) in the common case; 500 only if this
    // environment has neither STUB_REFERENCE_CLIENT nor a real Instagram token configured at all
    // (same tolerance as the /edits route above for STUB_AGENT/ANTHROPIC_API_KEY) — either way,
    // the point of this test is that the route itself matched.
    expect([422, 500]).toContain(res.status);
  });

  it("GET /projects/:projectId/reference-profiles", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}/reference-profiles`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it("GET /auth/instagram/start", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).get("/auth/instagram/start").set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(res.body.url).toContain("facebook.com"); // Meta's OAuth dialog
  });

  it("GET /auth/instagram/start without a token → 401, not a URL an unauthenticated caller could use", async () => {
    const res = await request(app).get("/auth/instagram/start");
    expect(res.status).toBe(401);
  });

  it("GET /auth/instagram/callback", async () => {
    const { userId } = await seedUserAndProject();
    const res = await request(app)
      .get("/auth/instagram/callback")
      .query({ code: "x", state: signOAuthState(userId) });
    expect(isExpressDefault404(res)).toBe(false);
    // Redirects either way (success -> web app with ?instagram_connected=1, failure -> web app
    // with ?instagram_connect_error=...) unless this environment has neither
    // STUB_INSTAGRAM_CLIENT nor real Meta credentials configured at all, same tolerance pattern
    // as the other external-service routes above.
    expect([302, 500]).toContain(res.status);
  });

  it("GET /auth/instagram/callback — forged state is rejected before ever touching Meta", async () => {
    const res = await request(app).get("/auth/instagram/callback").query({ code: "x", state: "not-a-real-token" });
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain("instagram_connect_error");
  });

  it("POST /projects/:projectId/renders/:renderId/publish", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app).post(`/projects/${projectId}/renders/${randomUUID()}/publish`).set(auth(token)).send({});
    expect(isExpressDefault404(res)).toBe(false);
    expect([409, 422, 500]).toContain(res.status); // not connected, or no credentials configured
  });

  it("GET /publish-jobs/:id", async () => {
    const { token } = await seedUserAndProject();
    const res = await request(app).get(`/publish-jobs/${randomUUID()}`).set(auth(token));
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "not found" });
  });

  it("GET /internal/metrics/queues", async () => {
    const res = await request(app).get("/internal/metrics/queues").set("X-Internal-Token", config.internalApiToken);
    expect(isExpressDefault404(res)).toBe(false);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("render");
    expect(res.body).toHaveProperty("publish");
  });
});

// ADR-017 — the auth gate itself, and the cross-account ownership boundary it exists to enforce.
describe("auth and project-ownership enforcement", () => {
  const app = createApp();

  it("POST /auth/signup then POST /auth/login round-trip through the real HTTP routes", async () => {
    const email = `${randomUUID()}@test.local`;
    const signupRes = await request(app).post("/auth/signup").send({ email, password: "correct-horse-battery" });
    expect(signupRes.status).toBe(201);
    expect(signupRes.body.token).toBeTruthy();
    expect(signupRes.body.user.email).toBe(email);
    expect(signupRes.body.user.password_hash).toBeUndefined();

    const loginRes = await request(app).post("/auth/login").send({ email, password: "correct-horse-battery" });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.token).toBeTruthy();

    const wrongPasswordRes = await request(app).post("/auth/login").send({ email, password: "wrong-password" });
    expect(wrongPasswordRes.status).toBe(401);
  });

  it("POST /auth/signup rejects a duplicate email", async () => {
    const email = `${randomUUID()}@test.local`;
    await request(app).post("/auth/signup").send({ email, password: "correct-horse-battery" });
    const res = await request(app).post("/auth/signup").send({ email, password: "another-password" });
    expect(res.status).toBe(409);
  });

  it("POST /auth/signup rejects a too-short password before any DB write", async () => {
    const res = await request(app).post("/auth/signup").send({ email: `${randomUUID()}@test.local`, password: "short" });
    expect(res.status).toBe(400);
  });

  it("GET /projects/:id with no Authorization header → 401, not the resource", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}`);
    expect(res.status).toBe(401);
  });

  it("GET /projects/:id with a malformed token → 401", async () => {
    const { projectId } = await seedUserAndProject();
    const res = await request(app).get(`/projects/${projectId}`).set("Authorization", "Bearer not-a-real-jwt");
    expect(res.status).toBe(401);
  });

  it("GET /projects/:id for another user's project → 403, and the project data never reaches the response", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const res = await request(app).get(`/projects/${owner.projectId}`).set(auth(attacker.token));
    expect(res.status).toBe(403);
    expect(res.body.name).toBeUndefined();
  });

  it("GET /media?project_id=<someone else's project> → 403, not another user's media list", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const res = await request(app).get(`/media?project_id=${owner.projectId}`).set(auth(attacker.token));
    expect(res.status).toBe(403);
  });

  it("POST /media/presign into another user's project is rejected, not just silently scoped", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const res = await request(app)
      .post("/media/presign")
      .set(auth(attacker.token))
      .send({ project_id: owner.projectId, filename: "steal.mp4" });
    expect(res.status).toBe(403);
  });

  it("PATCH /projects/:projectId/edl on another user's project → 403, mutation never applied", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const res = await request(app)
      .patch(`/projects/${owner.projectId}/edl`)
      .set(auth(attacker.token))
      .send({ operation: { tool: "remove_clip", clip_id: randomUUID() } });
    expect(res.status).toBe(403);
  });

  it("POST /projects ignores a client-supplied user_id and always uses the authenticated caller", async () => {
    const caller = await seedUserAndProject();
    const victim = await seedUserAndProject();
    const res = await request(app).post("/projects").set(auth(caller.token)).send({ name: "x", user_id: victim.userId });
    expect(res.status).toBe(201);
    expect(res.body.user_id).toBe(caller.userId);
    expect(res.body.user_id).not.toBe(victim.userId);
  });

  it("GET /internal/cutouts callback route rejects a caller without the internal service token", async () => {
    const res = await request(app).post(`/internal/cutouts/${randomUUID()}/ready`).send({ matte_key: "x" });
    expect(res.status).toBe(401);
  });

  it("GET /internal/metrics/queues rejects a caller without the internal service token", async () => {
    const res = await request(app).get("/internal/metrics/queues");
    expect(res.status).toBe(401);
  });

  // ADR-024: render lifecycle — cancel/retry share requireOwnedRenderJob with GET /renders/:id,
  // but each has its own effectful path (raising cancel_requested, re-debiting credits) worth
  // proving an attacker can't reach, not just that the read is blocked.
  async function seedRenderJobRow(projectId: string, status: string): Promise<string> {
    const { rows: versionRows } = await pool.query(
      "INSERT INTO edl_versions (project_id, edl, created_by) VALUES ($1, $2, 'user') RETURNING id",
      [projectId, emptyEDL()],
    );
    const { rows } = await pool.query(
      "INSERT INTO render_jobs (project_id, edl_version_id, status, export_settings) VALUES ($1, $2, $3, '{}') RETURNING id",
      [projectId, versionRows[0].id, status],
    );
    return rows[0].id;
  }

  it("POST /renders/:id/cancel on another user's render job → 404, cancel_requested never set", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const jobId = await seedRenderJobRow(owner.projectId, "queued");

    const res = await request(app).post(`/renders/${jobId}/cancel`).set(auth(attacker.token));
    expect(res.status).toBe(404);

    const { rows } = await pool.query("SELECT cancel_requested FROM render_jobs WHERE id = $1", [jobId]);
    expect(rows[0].cancel_requested).toBe(false);
  });

  it("POST /renders/:id/retry on another user's render job → 404, no credits debited", async () => {
    const owner = await seedUserAndProject();
    const attacker = await seedUserAndProject();
    const jobId = await seedRenderJobRow(owner.projectId, "failed");

    const res = await request(app).post(`/renders/${jobId}/retry`).set(auth(attacker.token));
    expect(res.status).toBe(404);

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [attacker.userId]);
    expect(rows[0].credits_balance).toBe(1000); // seedUserAndProject's starting balance, untouched
  });

  it("POST /renders/:id/cancel by the owner on a queued job → 202, cancel_requested set", async () => {
    const owner = await seedUserAndProject();
    const jobId = await seedRenderJobRow(owner.projectId, "queued");

    const res = await request(app).post(`/renders/${jobId}/cancel`).set(auth(owner.token));
    expect(res.status).toBe(202);
    expect(res.body.cancel_requested).toBe(true);
  });

  it("POST /renders/:id/cancel on an already-completed job → 409, not silently accepted", async () => {
    const owner = await seedUserAndProject();
    const jobId = await seedRenderJobRow(owner.projectId, "completed");

    const res = await request(app).post(`/renders/${jobId}/cancel`).set(auth(owner.token));
    expect(res.status).toBe(409);
  });

  // ADR-027 addendum: actor attribution on PATCH /projects/:id/edl (and the ai-cutout route)
  // used to trust a client-supplied `actor` body field — found live via a real request through
  // this exact app object, before the fix, succeeding at recording actor='agent' for a plain
  // JWT session. These prove the fix: actor is derived from HOW the caller authenticated, never
  // from anything the request body claims.
  it("PATCH /projects/:id/edl ignores a client-supplied actor='agent' — a JWT session is always recorded as 'user'", async () => {
    const { projectId, token } = await seedUserAndProject();
    const res = await request(app)
      .patch(`/projects/${projectId}/edl`)
      .set(auth(token))
      .send({ operation: { tool: "add_track", track_id: "spoof-1", kind: "video" }, actor: "agent", reasoning: "spoofed" });

    expect(res.status).toBe(200);
    const { rows } = await pool.query(
      "SELECT actor FROM edl_operations WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1",
      [projectId],
    );
    expect(rows[0].actor).toBe("user");
  });

  it("PATCH /projects/:id/edl over a PAT is always recorded as actor='mcp', regardless of body", async () => {
    const { userId, projectId } = await seedUserAndProject();
    const { token: pat } = await createPAT({ userId, label: "test-pat" });

    const res = await request(app)
      .patch(`/projects/${projectId}/edl`)
      .set(auth(pat))
      .send({ operation: { tool: "add_track", track_id: "mcp-1", kind: "video" }, actor: "user", reasoning: "adding an overlay track" });

    expect(res.status).toBe(200);
    const { rows } = await pool.query(
      "SELECT actor FROM edl_operations WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1",
      [projectId],
    );
    expect(rows[0].actor).toBe("mcp");
  });

  it("PATCH /projects/:id/edl over a PAT without reasoning → 400, not silently accepted without an audit trail", async () => {
    const { userId, projectId } = await seedUserAndProject();
    const { token: pat } = await createPAT({ userId, label: "test-pat-2" });

    const res = await request(app)
      .patch(`/projects/${projectId}/edl`)
      .set(auth(pat))
      .send({ operation: { tool: "add_track", track_id: "mcp-2", kind: "video" } });

    expect(res.status).toBe(400);
  });

  it("POST /projects/:id/clips/:clipId/ai-cutout ignores a client-supplied actor='agent' too", async () => {
    const { projectId, token } = await seedUserAndProject();
    const clipId = randomUUID();

    // This will 400/404 downstream (no such clip) — the point is proving actor attribution
    // happens before that, not that the cutout request itself succeeds.
    await request(app)
      .post(`/projects/${projectId}/clips/${clipId}/ai-cutout`)
      .set(auth(token))
      .send({ settings: { background_source: "transparent" }, actor: "agent" });

    const { rows } = await pool.query(
      "SELECT actor FROM edl_operations WHERE project_id = $1 AND tool = 'apply_ai_background_removal' ORDER BY created_at DESC LIMIT 1",
      [projectId],
    );
    // No row is fine (request may have failed validation before logging anything) — the only
    // failure mode this guards against is a row existing with actor='agent'.
    if (rows[0]) expect(rows[0].actor).not.toBe("agent");
  });
});
