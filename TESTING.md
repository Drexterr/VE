# Reels AI Editor — Testing Strategy

## Current State

Pre-implementation. This document defines the testing plan to build alongside Phase 0-4 of
`ROADMAP.md`; update the coverage table below as suites land.

| Package | Coverage | Notes |
|---|---|---|
| `packages/edl-schema` | — | pure validation logic, should reach ~100% early |
| `apps/api/src/services/edl` | — | EDL mutation engine — highest-priority target, see Priority 1 |
| `apps/api/src/services/agent` | — | tool-calling loop, needs a mock Claude client |
| `apps/api/src/services/render` | — | EDL → FFmpeg compiler |
| `services/ml/pipelines` | — | ASR/scene/beat/face detection, needs golden-output fixtures |
| `apps/api/src/repositories` | — | needs real Postgres — integration tier, see Test Database |

Run backend tests: `pnpm --filter api test`
Run ML sidecar tests: `pytest services/ml`

---

## Priority 1 — EDL Integrity (Data-Loss-Critical)

This is the highest-priority test target. A bug here loses or corrupts a user's edit — the
closest thing this project has to Ode's crisis-detection stakes: not physical safety, but it is
the failure mode that destroys trust in the product fastest (per NFR-3, FR-10).

```
TestEDL_ToolCall_ValidatesBeforeApply       // malformed tool args rejected, EDL unchanged
TestEDL_ToolCall_RejectedCallNeverPersisted // no edl_versions row written on validation failure
TestEDL_Mutation_ProducesNewVersion         // every accepted tool call → new edl_versions row
TestEDL_Operations_LoggedWithReasoning      // edl_operations row written per tool call, agent AND manual (ADR-005)
TestEDL_Revert_RestoresExactPriorState      // pointing current_edl_version_id at an old version round-trips exactly
TestEDL_ConcurrentEdits_NoLostUpdate        // agent turn + manual edit racing don't silently drop one
TestEDL_ManualAndAgentPath_SameValidation   // timeline UI operations go through identical schema validation as agent tool calls (ADR-010)
```

---

## Priority 2 — Ingestion Pipeline (`services/ml/pipelines`)

The entire product's understanding of footage runs through this. Use golden fixture clips
(short, checked-in, silent-friendly) with known expected output ranges — not exact-match on ML
output, since models drift; assert structural properties instead (e.g., "at least one scene
boundary detected," "transcript word count within expected range").

```
TestASR_WordLevelTimestamps            // every word has start/end, monotonically increasing
TestASR_EmptyAudio_NoPanic             // silent/near-silent clip → empty transcript, no crash
TestSceneDetect_FindsObviousCut        // fixture with a hard cut → boundary detected near the cut
TestSceneDetect_StaticClip_NoFalsePositives // single continuous shot → zero or one boundary
TestBeatDetect_KnownBPMFixture         // fixture with known tempo → detected tempo within tolerance
TestBeatDetect_NoAudioTrack_ReturnsNull // video-only media → beats field NULL, not an error
TestFaceDetect_SingleFace_TracksAcrossFrames // fixture with one face → track_id stable across the clip
TestVisionTags_TalkingHeadVsAction     // fixture pair → correct rough classification
TestIngest_PipelineFailure_MarksMediaFailed // any pipeline stage throwing → media.status=failed, error_msg set, no partial media_analysis row left dangling
```

---

## Priority 3 — Agent Tool-Calling Loop (`apps/api/src/services/agent`)

Use a mock Claude client (interface-injected, same pattern as Ode's `AIClient` mock).

```
TestAgent_PromptToToolCalls            // given prompt + fixture media_analysis, produces a valid tool-call sequence
TestAgent_InvalidToolCall_RetriedNotApplied // model emits malformed args → rejected back to model, not silently dropped or half-applied
TestAgent_MaxTurns_Enforced            // runaway tool-call loop terminates, doesn't burn unbounded credits
TestAgent_ReasoningCaptured            // each tool call's stated reasoning lands in edl_operations.reasoning
TestAgent_RefinementTurn_IncrementalNotFullRebuild // follow-up note ("make intro faster") produces a delta, not a full new timeline from scratch (FR-11, Phase 2)
TestAgent_CreditCheckBeforeTurn        // insufficient credits → agent turn rejected before any Claude call is made (ADR-008)
TestAgent_ReferenceProfile_NeverLeaksSourceMedia // Phase 3: applying a reference profile never reads/writes anything but structural_profile JSON (ADR-002)
```

---

## Priority 4 — Render Engine (`apps/api/src/services/render`)

```
TestRenderCompile_EDLToFilterGraph     // known small EDL → expected FFmpeg filter graph shape
TestRenderCompile_KeyframesInterpolated // zoom/pan keyframes produce continuous, not stepped, transform values
TestRenderCompile_ChromaKey_AppliesFilter // chroma_key settings on a clip → colorkey/chromakey filter present with matching params
TestRender_OutputMatchesReelsSpec      // rendered output: 9:16 aspect, resolution/bitrate/duration within platform limits (FR-9)
TestRender_FailedJob_MarksStatusFailed // FFmpeg error → render_jobs.status=failed, error_msg set, no partial output_key
TestRender_CreditsDebitedOnComplete    // successful render → credits_ledger row written (NFR-2, ADR-008)
TestRender_AICutout_SeparatelyCredited // apply_ai_background_removal in the EDL → distinct ledger entry from the base render (ADR-009)
```

---

## Priority 5 — HTTP Handlers (Integration Tests)

Use a real test Postgres + Redis (see Test Database below), not mocks.

**Route-wiring sanity is its own thing, not covered by calling service functions directly.**
Found live (`apps/api/src/app.test.ts`): `POST /projects/:projectId/renders` was actually
registered as `POST /:projectId/renders` — a mount-path/route-pattern mismatch — so every real
call 404'd. `create-job.test.ts` (which calls `createRenderJobWithCredits()` directly) passed
the whole time because it never went through Express routing at all. A test that calls the
service layer proves the service layer works; only a test that sends a real HTTP request through
the real `app` object proves the *route* is wired to that service layer. Keep both: service-level
tests for business logic, `app.test.ts`-style supertest requests (one per documented endpoint,
asserting the response isn't Express's default `Cannot GET/POST ...` 404 page) as a cheap,
permanent guard against this exact class of bug recurring on any future route.

```
TestPresign_ReturnsUploadURL           // POST /media/presign → 200 with upload_url and media_key
TestCreateMedia_QueuesIngestJob        // POST /media → 201, DB row exists, ingest job enqueued
TestGetMedia_WrongProject_404          // media exists but belongs to a different project → 404
TestPostEdit_AgentUnreachable_ReturnsError // Claude API error → 5xx, no partial edl_versions row committed
TestPatchEDL_ManualEdit_AppliesAndLogs // PATCH /projects/:id/edl → new version, edl_operations row with actor='user'
TestGetEDL_ReturnsCurrentVersion       // GET reflects current_edl_version_id, not just the latest by created_at
TestPostRender_InsufficientCredits_402 // insufficient balance → 402, no render_jobs row created
TestAuth_InvalidJWT                    // missing/malformed Authorization → 401
TestRouteWiring_EveryEndpointMatchesItsPath // supertest against the real app, per route — see app.test.ts
```

---

## Priority 6 — Reference-Video Replication (Phase 3, Legal-Boundary-Critical)

Same severity bar as Priority 1 — a bug here is a legal exposure, not just a UX bug (ADR-002).

```
TestReference_NeverPersistsSourceMedia       // after analysis, no storage object or DB row contains reference video bytes/audio
TestReference_OfficialMetadataOnlyPath       // analysis only proceeds via oEmbed/official API fetch; no generic HTTP scrape fallback exists in the code path
TestReference_UnsupportedURL_FailsClosed     // URL with no official metadata route → job fails explicitly, does not fall back to scraping
TestReference_ProfileContainsNoRawFrames     // structural_profile JSON contains only offsets/curves/timing, never frame data or audio samples
```

---

## Priority 7 — Presets (ADR-006)

```
TestPreset_ApplyIsDataOnly             // adding a new preset row requires zero code deploy to become usable
TestPreset_ApplyProducesValidEDL       // applying any seeded preset to fixture media → passes EDL schema validation
TestPreset_UnknownPresetId_404
```

---

## Priority 8 — Publishing (Phase 4)

```
TestPublish_ContainerCreated_PollsUntilReady  // container creation → status polling loop terminates on ready, doesn't poll forever
TestPublish_RateLimit_RespectsCap             // 100 posts/24h cap enforced before attempting a publish call
TestPublish_AccountIneligible_ClearError      // non-Business account → clear, actionable error, not a raw API passthrough
```

---

## Test Infrastructure

### Test Database

Never mock the database or the queue in integration tests — a mocked DB/queue test can pass
while the real interaction (e.g., BullMQ job payload shape, Postgres JSONB query semantics) is
broken. This mirrors the lesson Ode's testing doc already learned the hard way, and it's already
paid off here: the current DB-integration suites (`create-job.test.ts`, `apply.test.ts`,
`app.test.ts`) caught a real bug — passing a JS array as a raw `pg` query parameter for a jsonb
column serializes as a Postgres array literal, not JSON, and silently corrupts the value. A
mocked pg client would never have caught that.

**Current mechanism**: tests connect directly to `DATABASE_URL` / `REDIS_URL`, assuming
`docker compose up -d` is already running (`apps/api` has no test-time bootstrap of its own —
run `npm run migrate --workspace apps/api` once against the compose stack first). None of these
suites truncate between runs yet, so repeated local runs accumulate rows; either truncate
manually (`TRUNCATE ... RESTART IDENTITY CASCADE`) or move to per-test transactions/
`testcontainers` (Node: `testcontainers` npm package; Python: `testcontainers-python`) for
proper isolation — tracked as a gap, not yet built.

**Port conflict note**: `docker-compose.yml` maps Postgres to host port **55432**, not 5432 —
a native/system Postgres install commonly already owns 5432 on a dev machine, and the failure
mode is easy to misdiagnose (you get "password authentication failed," which looks like a
credentials bug, not a "you're talking to the wrong Postgres entirely" bug).

**ML sidecar dependency (Phase 3)**: `apps/api/src/services/reference/analyze.test.ts`'s
happy-path case is the first TS test that needs `services/ml` actually running (`python main.py`,
default `http://localhost:8000`) plus a local HTTP server serving `services/ml/tests/fixtures/`
(e.g. `python -m http.server 8899` from that directory) — it exercises a real
resolve-then-analyze-then-discard round trip end-to-end (Priority 6's severity bar means this one
specifically should not be faked with a mocked HTTP call). If the sidecar isn't running, this one
test fails with a connection error; every other suite is unaffected.

```ts
async function setupTestDB(): Promise<Pool> {
  // start Postgres container, run migrations, return pool
  // afterEach: truncate tables
}
```

### Mock Interfaces

```ts
// services/agent/claude-client.ts
interface AgentClient {
  planTurn(input: AgentTurnInput): Promise<ToolCall[]>
}

// services/render/ffmpeg-client.ts
interface RenderExecutor {
  compileAndRun(edl: EDL, exportSettings: ExportSettings): Promise<{ outputKey: string }>
}
```

```python
# services/ml/pipelines/interfaces.py — allows swapping real models for deterministic fixtures in CI
class TranscriptionClient(Protocol):
    def transcribe(self, audio_path: str) -> Transcript: ...
```

### Golden Fixtures

Short (2-5s), small, checked-in video/audio fixtures for the ML pipelines, covering: a hard cut,
a static single-shot clip, a clip with a clear beat, a clip with one visible face, a silent
clip. Assert structural properties, not exact model output — ML libraries update and drift.

---

## CI Requirements

Before any PR is merged:
- `pnpm test` (all TS packages) and `pytest services/ml` must pass
- EDL integrity tests (Priority 1) must pass — blocking, no merges if these fail
- Reference-replication legal-boundary tests (Priority 6) must pass once Phase 3 lands —
  blocking, same severity as Priority 1
- Coverage for `apps/api/src/services/edl` must be ≥ 90%
- `pnpm typecheck` / `mypy services/ml` must pass
