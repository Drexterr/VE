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
| `apps/api/src/services/auth`, `middleware/require-*` | integration tier, `app.test.ts` | ADR-017 — see Priority 9 below. Not yet covered here: `require-project-owner`/`require-internal-service` exercised only through `app.test.ts`'s HTTP-level tests, no isolated unit test of the middleware functions themselves |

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
TestVisionTags_TalkingHeadVsAction     // fixture pair → correct rough classification — now real, see ADR-020's test_vision_tags.py (was a stub returning "b_roll" unconditionally until then)
TestIngest_PipelineFailure_MarksMediaFailed // any pipeline stage throwing → media.status=failed, error_msg set, no partial media_analysis row left dangling
```

**ADR-020 (real visual tagging)** — `services/ml/tests/test_vision_tags.py` covers all 4
categories (talking_head/action/b_roll/static) against real fixtures (two new: `high_motion.mp4`,
`moderate_motion.mp4` — no existing fixture covered "some motion, no face" or "lots of motion"),
plus a same-clip-two-fake-face-windows test proving one clip's two scenes get two different tags
— the literal regression this exists to fix. `apps/api/src/services/agent/prompts.test.ts`
proves the built agent prompt string actually contains the tags, not just that the field exists
in the DB — a working classifier whose output the agent's prompt-builder never read would have
been just as useless as the stub it replaced. End-to-end: a real two-scene video (static red,
then continuously-changing mandelbrot) pushed through the actual ingest pipeline against a live
Postgres/Redis/MinIO stack produced `static` then `action`, matching its real scene boundaries.

**ADR-019 (preview/proxy pipeline)** — `services/ml/tests/test_proxy.py`, same real-ffmpeg-
against-checked-in-fixtures style as the rest of this priority:

```
TestProxy_GeneratesDownscaledAspectPreservingVideo // proxy's longest dimension ≤ PROXY_MAX_DIMENSION, never a fixed 9:16 canvas
TestProxy_ThumbnailIsAValidSingleFrame
TestProxy_WaveformPeaksNormalizedToLoudestBucket   // max(peaks) == 1.0 for real audio
TestProxy_NoAudio_ReturnsNoneNotEmptyList          // mirrors detect_beats' has_audio contract
```

`apps/web/components/timeline/geometry.test.ts`'s `sliceWaveformPeaks` tests cover the pure
resampling math (slicing a media item's full-duration peaks array down to a clip's trimmed
window) on the frontend side — no DOM/browser needed, matches this file's existing pattern for
`computeMove`/`computeTrimLeft`/etc.

Verified live end-to-end (not just the pipeline in isolation): a real video pushed through
presign → upload → `POST /media` → ingest queue → consumer → callback, against a real running
Postgres/Redis/MinIO stack, reached `status: "ready"` with a correct probed `duration_sec`, 201
real waveform peak values, and both `proxy_url`/`thumbnail_url` independently fetched (200,
real byte counts) — proving the presigned URLs point at real, complete files in storage, not
just that the response body has non-null fields.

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

**ADR-018 (multi-track compositing) — filtergraph-shape tests in `compile.test.ts`** (same
pure-string-assertion pattern as the tests above, see `describe("compileEDL: multi-track video
compositing (ADR-018)")`):

```
TestMultiTrack_OnlyBaseTrackConcatenates    // a second video track's clips never reach the concat/transition chain
TestMultiTrack_OverlayPtsShiftAndEnableGate // overlay clip's pts shifted to start_time_sec, enable='between(t,start,end)' gates visibility
TestMultiTrack_OverlayNoShortest            // overlay-onto-base never gets shortest=1 (would truncate the whole base track)
TestMultiTrack_OverlayKeyframesPositionPIP  // keyframed overlay clip positions via overlay x/y, still time-gated
TestMultiTrack_OverlayAudioMixed            // overlay clip's audio mixed in via amix, delayed to start_time_sec
TestMultiTrack_ChromaKeyOverlayShowsBase    // chroma-keyed overlay clip composites onto the base track, not a solid color
TestMultiTrack_ZOrderIsArrayOrder           // a third video track overlays onto the second's own result, not independently onto the base
```

A filtergraph string being well-formed doesn't prove ffmpeg actually accepts and renders it
correctly — `scripts/verify-multitrack-render.ts` (`npm run verify:multitrack --workspace
apps/api`) closes that gap the same way `load-test-renders.ts` does for throughput: a script, not
a vitest suite, because it shells out to real ffmpeg/ffprobe and takes real wall-clock time. It
renders a real red base clip + a real blue PIP overlay clip, then samples actual output pixels at
three timestamps to confirm the overlay is invisible outside its time window and visible, in the
right position, inside it — genuine "verified live" proof, not a plausible-looking filtergraph.

`workers/render-worker-media.ts`'s `clipsNeedingMediaDownload`/`clipsWithAiCutout`/
`clipsWithSubjectTrack` are unit tested directly (`render-worker-media.test.ts`) — pulled out of
the worker specifically so this class of bug (worker only resolving the base track's media, same
mistake `compile.ts` itself originally made) has a fast regression test that doesn't need a live
Redis/BullMQ/Postgres stack.

**ADR-021 (`track_subject` render support)** — `services/render/subject-track.test.ts` (8 pure
tests, no ffmpeg/DB needed: centering math, edge-of-frame clamping, unknown-track and
no-detections-in-range error cases, clip-local time conversion, explicit-keyframe-wins-over-
synthesized-one) plus `compile.test.ts`'s filtergraph-shape tests:

```
TestSubjectTrack_CentersPointAtHalfTheZoomOverflow   // dead-center face -> pan = -(scaledSize - canvasSize)/2 on both axes
TestSubjectTrack_ClampsNearFrameEdges                // a subject near the source frame's edge doesn't pan the crop past the canvas bounds
TestSubjectTrack_UnknownTrack_Throws
TestSubjectTrack_NoDetectionsInClipRange_Throws
TestSubjectTrack_ExplicitKeyframeWinsPerProperty      // an author's own position_x keyframe isn't overridden by the synthesized one
TestCompile_SubjectTrackedClip_UsesKeyframeOverlayPath
TestCompile_SubjectTrack_MissingDimensions_ThrowsClearError
```

Same "a filtergraph string being well-formed doesn't prove ffmpeg actually accepts and renders it
correctly" gap ADR-018/019 exist to close: `scripts/verify-subject-track-render.ts`
(`npm run verify:subject-track --workspace apps/api`) builds a source clip with a marker moving
across the frame, a fabricated face track matching its known trajectory exactly, renders through
the real pipeline, and samples the *rendered output* at 5 timestamps to confirm the marker stays
centered — plus a sanity check confirming the untracked baseline does NOT stay centered, so a
passing tracked case isn't vacuous. Building this script caught two of its own bugs before it
caught anything in the production code: `drawbox`'s time-varying `x=` expression silently
produced a fully black frame in the ffmpeg build available here (switched to a moving `overlay`
instead, matching ADR-018's script), and sampling exactly at a clip's last frame boundary via
`ffmpeg -ss` is an unreliable seek target (moved the last sample to 3.9s on a 4.0s clip).

**ADR-022 (true variable-speed ramps)** — `effects.test.ts` (segment-building math) and three
new `compile.test.ts` cases:

```
TestSpeedRamp_MultiBreakpointCurve_ProducesDifferentSpeedSegments  // NOT one flattened average
TestSpeedRamp_SingleCurvePoint_StillOneConstantSegment             // backward-compatible degenerate case
TestSpeedRamp_RampedDuration_DrivesNextClipCrossfadeOffset         // catches the exact pre-existing duration-propagation bug — asserts the literal offset= value
```

Same real-ffmpeg gap ADR-018/019/021 exist to close: `scripts/verify-speed-ramp-render.ts`
(`npm run verify:speed-ramp --workspace apps/api`) renders a real 4-color-band source through a
real two-segment ramp (2x then 0.5x) and samples output pixels at four timestamps, confirming
each segment shows the correct source color at the correct output time — plus the sharpest
single check, total output duration landing at ~5s (the real per-segment sum: 1s + 4s), not the
~3.2s a flattened-average implementation would produce (4s / avg(2, 0.5)=1.25). Building this
script caught a mistake in the script itself, not the production code: ffmpeg's named color
`green` renders as CSS `#008000` (0,127,0), not bright `(0,255,0)` — a wrong brightness
assumption in the script's own color-matching thresholds, only fixed after confirming the real
sampled pixel value by hand.

**ADR-023 (manual-editing essentials)** — `geometry.test.ts` expanded from 15 to 26 cases:

```
computeTrimLeft: shifts start_time_sec by the same delta as in_point_sec, keeping the clip's
                 END anchored  // the end-anchor bug fix — a plain left-trim's drag preview now
                                // matches what actually gets committed
computeTrimLeft: symmetric backward-drag case, negative-clamp case
findSnapTarget: nearest-within-threshold, no-candidate-in-range, exact-match, tie-breaking
computeRippleShifts: shifts only clips at-or-after the boundary, leaves earlier clips alone,
                      zero-delta no-ops, multi-clip cascade
```

`packages/edl-schema`'s `index.test.ts` added two `update_clip_text` cases: it rewrites
`.text.text` while preserving `style_preset`, and it throws `InvalidOperationError` (not a
silent no-op) on a clip with no `.text` at all. No real-ffmpeg script needed here — this is
pure client-side geometry and an EDL mutation, neither touches the render pipeline.

**Live-DB recheck**: re-run against a real Postgres/Redis/MinIO stack once Docker Desktop was
back up — 193/194 passing, the sole failure being the pre-existing `services/ml` sidecar
(`ECONNREFUSED :8000`) unrelated to this ADR. See ADR-023 for detail.

**ADR-024 (render lifecycle)** — `workers/attempt-policy.test.ts` (4 pure cases, the
final-vs-not-final BullMQ attempt decision — no DB needed). Against real Postgres:
`services/render/lifecycle.test.ts` (3 cases: refund on cancel, refund on failure at the
preview-tier cost, and the exactly-once guard — calling `finalizeRenderJob` twice for the same
job only credits once) and `services/render/retry-job.test.ts` (6 cases: re-debit + clean-slate
reset, cheaper preview cost, `NotRetryableError` on a non-failed job, `NotRetryableError` on a
cancelled job — cancellation isn't retryable through this path on purpose,
`InsufficientCreditsError` leaves the job untouched, and a second retry-style call after the
first already flipped the job to `queued` fails cleanly). `app.test.ts` gained ownership tests
for both new routes (`POST /renders/:id/cancel`, `POST /renders/:id/retry`) — another user gets
404 with no side effect (`cancel_requested` never set / no credits debited) — plus the
owner-path 202/409 cases.

Same "does this actually work against the real thing" gap ADR-018/019/021/022 exist to close,
here applied to lifecycle/timing rather than pixels: `scripts/verify-render-lifecycle.ts`
(`npm run verify:render-lifecycle`) is self-contained (no separately-running API server or
worker process — it imports `processRenderJob` directly, the same extraction
`render-worker-media.ts` established) and drives six real scenarios against a real 12s
1080×1920 fixture, 21 checks total:

```
[A] cancel a queued job          -> finalizes in <1s, zero ffmpeg work, refunded
[B] full uncancelled render      -> completes, establishes a real baseline (~10s in one run)
[C] cancel MID-ENCODE            -> the sharpest check: wall time comes in well under the
                                     baseline (ffmpeg's child process actually dies early, not
                                     just relabeled after finishing), output_key stays null,
                                     refunded
[D] final-attempt failure        -> marks failed, refunds, records the real error
[E] non-final-attempt failure    -> stays "processing", refunds NOTHING (BullMQ will retry) —
                                     proves the double-refund guard live, not just in the unit test
[F] retry after a real failure   -> re-debits, and after fixing the underlying EDL problem,
                                     actually completes on the retried attempt
```

Building this script caught a real, if narrow, production bug before the script itself even ran
cleanly: `credits_ledger`'s `reason` CHECK constraint didn't allow `render_refund` yet — the
very first refund call failed closed with a Postgres constraint violation (migration 000011
fixed it). Also caught a script-fixture mistake (not a production bug): a video-only lavfi
source (no audio stream) makes `compile.ts`'s filtergraph, which always references `[0:a]`, fail
to bind — fixed by pairing the `testsrc=` video with a `sine=` audio source, matching every
other verify script's fixture-generation pattern.

**ADR-025 (media normalization — codec/frame-rate)** — `services/ml/tests/test_normalize.py`,
14 cases. `is_canonical`'s decision logic gets 7 fast, ffmpeg-free unit tests over plain dicts
(mirrors `attempt-policy.test.ts`'s "pure decision, separate from real-execution tests"
pattern): canonical-true for h264/yuv420p/CFR/aac and for a silent canonical source,
canonical-false for wrong codec/pixel-format/audio-codec, canonical-false when `r_frame_rate`
and `avg_frame_rate` diverge (the actual VFR signature — not a hypothetical, this is what
`faces.py`/`vision_tags.py`/`matte.py`'s reliance on OpenCV's single averaged `CAP_PROP_FPS`
value can't detect), canonical-false for an undeterminable `0/0` rate, and tolerant of tiny
rational-rounding noise between the two. Real ffmpeg/ffprobe, no mocking: `probe_codec_info`
against the already-committed `static_shot.mp4` fixture; a real non-h264 `mpeg4` fixture built on
the fly, transcoded via `normalize_video`, and *re-probed* to confirm the output is now
canonical (a full round-trip, not just "ran without throwing"); the same for non-aac audio
canonicalizing to aac; a silent source producing a silent canonical output; an unreadable input
raising `NormalizationError` cleanly. One more case exercises the exact sequence
`job_queue/consumer.py` runs against live MinIO — upload a non-canonical fixture, download,
probe, transcode, upload back to the SAME key (the overwrite-in-place precedent
`image_to_video.py` already established), download again, confirm canonical — proving it against
real object storage, not just local files. Full `services/ml` suite: 41/41 passing.

`apps/api`'s `compile.test.ts` gained a case asserting `-r 30` is set for both quality tiers.
Same "does this actually work against the real thing" gap the other render-pipeline ADRs exist
to close, here for cross-clip frame-rate reconciliation specifically:
`scripts/verify-frame-rate-normalization.ts` (`npm run verify:frame-rate`) builds a real 24fps
CFR clip and a real 60fps CFR clip (confirmed genuinely different before rendering, so the test
isn't vacuous), cuts them back-to-back through the real `compileEDL` → ffmpeg pipeline, and
ffprobes the actual output: lands at a real constant 30fps (`r_frame_rate == avg_frame_rate`,
not just declared so in the command), with a sane ~4s total duration proving the resample didn't
silently drop or duplicate material. 4/4 checks passing. Full `apps/api` suite: 213/214 passing
(the +1 over ADR-024's checkpoint is this ADR's own new `compile.test.ts` case), same lone
pre-existing `services/ml` sidecar gap.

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

## Priority 9 — Auth & Project Ownership (ADR-017, Production-Blocker-Critical)

Same severity class as Priority 1 — a bug here doesn't corrupt one user's edit, it exposes or
lets someone mutate a *different* user's data. `TestAuth_InvalidJWT` was already listed under
Priority 5 before any auth existed at all; the rest are new. All live in `apps/api/src/app.test.ts`
(real HTTP requests through the real `app` object, real Postgres — same reasoning as the rest of
Priority 5: a service-level test can't prove a route is actually gated).

```
TestAuth_Signup_Login_RoundTrip         // POST /auth/signup then POST /auth/login with the same credentials succeeds
TestAuth_Signup_DuplicateEmail_409      // second signup with the same email is rejected, no second users row
TestAuth_Signup_WeakPassword_RejectedBeforeDBWrite
TestAuth_Login_WrongPassword_401
TestAuth_InvalidJWT                     // missing/malformed Authorization → 401
TestOwnership_ForeignProject_403        // authenticated as user A, requesting user B's project id → 403, response body carries no project data
TestOwnership_CrossAccountEDLPatch_Rejected // PATCH .../edl against another user's project → 403, mutation never applied
TestOwnership_MediaTransitiveThroughProject // GET /media?project_id / POST /media/presign against a project you don't own → 403
TestProjectCreate_IgnoresClientSuppliedUserId // POST /projects with a foreign user_id in the body still creates the project owned by the authenticated caller, not the body value
TestInternalCallback_RejectsMissingServiceToken // ML sidecar callback routes + /internal/metrics/queues reject a caller without X-Internal-Token
TestOAuthState_ForgedState_RejectedBeforeMetaCall // /auth/instagram/callback with an unsigned/tampered state param fails closed
```

---

## Priority 10 — MCP Server & Personal Access Token Auth (ADR-026)

**Correction**: this section previously listed nine specific named tests
(`TestMCP_RequiresReasoningOnMutations`, `TestMCP_SessionProjectIsolation`,
`TestMCP_RenderLifecycle_PreviewCancelRetry`, `TestPAT_HashDeterministic`, etc.) as this
feature's coverage. None of them existed anywhere in the repo — confirmed by a repo-wide grep
returning zero matches for every one of those names. What follows is the actual coverage, as of
the fix.

`services/auth/pat.test.ts` — PAT service logic (hashing, `pat_`-prefix generation, expiry
computation), with the repository layer mocked (`vi.spyOn` on `personal_access_tokens.ts`'s
functions) — real coverage of the actual hashing/generation code, but not a live-DB test; the
live-DB proof is `app.test.ts`'s tests below instead.

`middleware/require-auth.test.ts` — the middleware itself, with `verifyAccessToken`/`verifyPAT`
mocked: rejects a missing/malformed header, accepts a valid JWT and a valid `pat_`-prefixed
token (asserting `req.authMethod` is set to `"jwt"`/`"pat"` respectively — the field the actor-
attribution fix below depends on), and rejects an invalid token of either kind.

`app.test.ts` (real Postgres, no mocking) — the actor-attribution fix found live during review
(a client-supplied `actor` body field was being trusted — see ADR-027's addendum in
DECISIONS.md): a JWT session sending `actor: "agent"` is recorded as `"user"` regardless; a real
PAT (via `createPAT`) is always recorded as `"mcp"` regardless of what the body claims; a PAT
request without `reasoning` gets a 400; the ai-cutout route can't be spoofed either. Plus the
existing route-wiring tests for `POST /renders/:id/cancel` and `/retry`.

`apps/mcp-server/src/server.test.ts` — unit tests with `global.fetch` mocked (config loading,
`McpSession`'s active-project tracking, `ApiClient`'s header/error-mapping behavior, and that
`patchEdl` sends `reasoning` but no `actor` field).

`apps/api/src/mcp-transport.test.ts` (real Postgres, real HTTP server on an ephemeral port, real
MCP `Client`/`McpServer` pair connected via `@modelcontextprotocol/sdk`'s `InMemoryTransport` —
the SDK's own recommended in-process substitute for stdio; it exercises the identical JSON-RPC
framing and tool-schema validation a real stdio transport would, just without spawning a child
process) — the real end-to-end test that used to be a documented gap:

```
lists the real, schema-generated tool surface           // update_clip_text present — would be
                                                          // silently missing from a hand-written list
use_project + a real mutation -> actor='mcp' in the DB   // real edl_versions/edl_operations rows
missing reasoning -> rejected at the protocol layer      // McpError before any HTTP call is made
one user's PAT cannot reach another user's project       // use_project fails closed, and the
                                                          // session never silently becomes scoped
render_preview / get_render_status / cancel_render       // real render_jobs rows, real state
  all work over the real MCP transport                      transitions, via MCP tool calls
```

Building this test caught two wrong assumptions in the test itself, not bugs in the
implementation: the MCP SDK's `Client.callTool()` surfaces a server-side schema-validation
`McpError` as a resolved `{isError: true, ...}` result, not a rejected promise (confirmed by
running it, not by reading the server-side `throw` and assuming); and
`createProjectWithDefaultTimeline` already writes one real `edl_operations` row
(`tool: "init_project"`) during provisioning, so a "zero operations" assertion after a rejected
attack needs to account for that baseline rather than assume a fresh project starts at zero.

Also fixed as part of this: `apps/mcp-server/src/tools/mutation.ts` originally hand-duplicated
all 17 mutation tool schemas — already found drifted from the real `EffectSchema` (missing
`split_screen`/`lut`) — instead of generating them from `OperationSchema`, the same source of
truth `apps/api`'s own `AGENT_TOOLS` generates from. Now derived directly, the same way; the
`update_clip_text` presence check in the test above is what proves this — that tool didn't exist
when the original hand-written list was written, so its absence would have been silent.

**ADR-027 (real alignment/verification checks, correcting a non-functional first draft)** —
`services/agent/loop.test.ts` gained 4 cases (11 total in the file, all against real Postgres),
each proving the check actually fires under the condition it claims to detect, not just that the
field exists in the response shape:

```
adds 3 clips then removes all 3 in a second run -> alignment.issues names the track,
  safeToExecute: false
issues 3 deliberately-invalid tool calls in one turn -> alignment flags the rejection count,
  verification.score: 0 (0 applied / 3 attempted)
a clean, fully successful single-operation run -> alignment.issues: [], safeToExecute: true,
  verification.score: 100, approved: true
the existing InfiniteAgentClient double (already used for TestAgent_MaxTurns_Enforced) also
  trips the turn-budget alignment issue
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
