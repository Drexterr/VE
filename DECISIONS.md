# Architecture Decision Records

These explain WHY things are built the way they are. Read before proposing changes to core
patterns. Each decision traces back to a section of `ai-video-editor-SRD.md`.

---

## ADR-001: The Agent Never Renders Pixels — It Only Ever Mutates the EDL

**Decision:** Every AI edit operation is a structured tool call that mutates the Edit Decision
List (EDL), a versioned JSON document. The agent has no path to producing a rendered video
directly; only the render engine, reading a committed EDL version, produces pixels.

**Why:** SRD §5 calls this "the single most important architectural decision." A model that
outputs a flattened video is a black box — the user can't inspect, adjust, or partially undo it
(violates FR-4, FR-10, NFR-3). A model that only calls tools against a structured document keeps
every action visible and reversible, and lets the exact same manual timeline UI operate on AI
output as on human output.

**Do not:** Add any code path where the agent (or any LLM call) writes to `render_jobs.output_key`
or otherwise produces media output without going through an `edl_versions` commit first.

---

## ADR-002: Reference-Video Replication Extracts Structure Only — Never Re-hosts Source Media

**Decision:** The reference-analyzer pipeline (Phase 3) is allowed to: fetch official
platform oEmbed/API metadata, run understanding pipelines against the reference to extract an
abstracted structural profile (cut timing offsets, pacing curve, text-timing pattern), and then
discard the source video and its audio entirely. It is never allowed to: download and store the
reference video, copy the reference's audio track into any output, or reproduce the reference's
actual visual content.

**Why:** SRD §6 is explicit that this is the legally risky part of the product. Downloading/
re-hosting third-party video violates most platforms' ToS and copyright law independent of what
happens afterward; copying licensed audio into a user's output is straightforward infringement.
The "pattern transfer, never content transfer" boundary is what makes the feature legally
defensible at all.

**Do not:** Add a fallback path that scrapes/downloads a reference video when the official
metadata route is unavailable for a given URL — fail closed instead. Do not persist reference
audio or reference frames anywhere, even temporarily, beyond the analysis job's in-memory
processing. This decision needs a legal sign-off before Phase 3 engineering starts (SRD §6, §12).

**Addendum (2026-07-28): sign-off given, Phase 3 engineering scope.** The project decision-maker
authorized proceeding on this structural-pattern-only basis. Practical notes from building it:

- "Official platform metadata" in practice rarely hands back a directly fetchable video URL for
  an arbitrary public post — most platforms' oEmbed responses give an embed HTML snippet and a
  thumbnail, not raw media, and a real downloadable URL typically requires Business-tier API
  access the post's owner (not the requester) controls. This means "no official media URL
  available, fail closed" is the *common* path for most input URLs, not a rare edge case — the
  reference-analyzer is expected to decline most links it's given. That's the intended, honest
  behavior per this ADR, not a bug to route around with a scraper.
- `services/reference/metadata-client.ts` follows the same interface-injection pattern as
  `AgentClient`/`StubAgentClient` (ADR-014's neighbor pattern): a `ReferenceMetadataClient`
  interface, a real platform implementation, and a deterministic stub (`STUB_REFERENCE_CLIENT`)
  that resolves to a local fixture so the in-memory-analysis-then-discard pipeline is testable
  without live platform credentials.
- Structural profile fields actually implemented: cut timing offsets and a pacing curve (average
  shot length in sliding windows), both derived from the existing `scenes.py`/`beats.py`
  pipelines reused per this ADR's "understanding pipelines" language. Transition type is reported
  as `"cut"` for every detected boundary — PySceneDetect's content-threshold detector finds hard
  cuts, not crossfades/wipes, and classifying transition *type* would need a dedicated model this
  session didn't build. Text-overlay timing pattern is **not implemented** — it needs OCR or a
  trained text-region detector, a distinct capability from anything already in the ML sidecar, and
  a heuristic stand-in would produce plausible-looking but unvalidated data, which is worse than
  an honestly empty field. Both are documented gaps in `ROADMAP.md`, not silent omissions.

---

## ADR-003: Export-and-Download Ships Before Direct Instagram Publishing

**Decision:** v1 (through Phase 3) ships export-to-file only. Direct "publish to Reels" via the
Meta Graph API is Phase 4, gated on completing Meta App Review.

**Why:** SRD §9 documents real constraints: Business-account requirement, App Review taking
2-4 weeks with a required screencast, an asynchronous container-based upload model, and shifting
platform limits. None of that should gate getting a usable product in front of users. Export
requires zero platform dependency and zero review lead time.

**How to apply:** Start the Meta App Review submission in parallel once Phase 2 begins (per
SRD §11's Phase 4 note), so it's ready by the time engineering gets there — but never block
earlier phases on it.

---

## ADR-004: TypeScript API + Python ML Sidecar, Not a Single Language

**Decision:** `apps/api` (project/EDL data model, agent orchestration, render job orchestration)
is Node/TypeScript. `services/ml` (ASR, scene/beat/face detection, reference structural analysis)
is Python, communicating over HTTP + a shared Redis job queue.

**Why:** Media-understanding ML tooling (faster-whisper, PySceneDetect, librosa, mediapipe/
insightface) is overwhelmingly Python-first with no equivalently mature TS ecosystem.
Reimplementing or wrapping all of it just to stay single-language would be pure cost with no
product benefit. The EDL/agent/render domain, conversely, benefits from TS: it's shared with the
web frontend (`packages/edl-schema`), and there's no ML-library dependency pulling it toward
Python.

**Do not:** Add ML model inference (ASR, detection, matting) inside `apps/api`. Do not add EDL
mutation, agent tool execution, or render orchestration inside `services/ml`. The boundary is
"understands footage" (Python) vs. "owns the timeline" (TypeScript) — keep it that way even
when a feature would be marginally easier to bolt onto the wrong side.

---

## ADR-005: Every Tool Call Is Logged With Its Reasoning, Agent or Manual

**Decision:** `edl_operations` stores one row per tool call — `{actor, tool, args, reasoning}` —
regardless of whether the call came from the agent loop or a human dragging a clip in the
timeline UI (manual edits are internally expressed as the same tool calls, see ADR-010).

**Why:** NFR-3 requires the user always be able to see *why* the agent made a cut. A row per
operation, not just a diff of before/after EDL state, is what makes "why did this cut happen"
answerable after the fact instead of requiring log archaeology.

**Do not:** Batch multiple tool calls into a single `edl_operations` row to save writes — the
per-operation granularity is the product requirement, not an implementation detail to optimize
away.

---

## ADR-006: Presets and Agent Tools Are Data-Driven, Not Hardcoded

**Decision:** The Reels preset library (`presets` table: pacing templates, caption styles,
transition packs, framing) is data, not code. Adding a new trending preset is a database insert,
not a deploy.

**Why:** NFR-7 exists because Reels editing trends move fast — SRD §10 calls out that
product/design "keeping pace with Reels editing trends" is an ongoing responsibility, not a
one-time build. A hardcoded preset would mean every trend chase requires an engineering release.

**Do not:** Add a preset as an enum value, a switch statement, or inline config in application
code. If a preset needs logic beyond what `config JSONB` can express, that's a signal the tool
set (not the preset system) needs a new primitive.

---

## ADR-007: Render Tier Scales Independently of the API/Web Tier

**Decision:** Render workers are a horizontally-scalable pool consuming a dedicated `render`
BullMQ queue, deployed and scaled independently from `apps/api`'s HTTP-serving process.

**Why:** NFR-6 — rendering is CPU/GPU-intensive and its load profile (spiky, proportional to
export volume) is unrelated to API request volume. Coupling them means either over-provisioning
the API tier for render spikes or starving renders during traffic spikes.

**Do not:** Run render jobs inline in an HTTP request handler. Do not share a process/container
between the API server and render workers, even for convenience in early development — set up
the queue boundary from Phase 0, since retrofitting it later means redesigning how render
requests are triggered.

---

## ADR-008: Credits Are Checked and Debited Server-Side, Never Trusted From the Client

**Decision:** `credits_ledger` balance is checked before starting a render or an agent turn, and
debited by the server as part of that same operation. No client-supplied credit count is ever
trusted.

**Why:** NFR-2 requires bounded, tracked AI/render cost. A client-side check is trivially
bypassed (same class of problem as trusting a client-side session timer — see Ode's ADR-012 for
the analogous reasoning in that project). The server is the only party that can see true cost
incurred (LLM tokens, render compute) and is therefore the only valid authority on balance.

**Do not:** Add a "skip credit check" path for any user tier without a corresponding server-side
entitlement record. Do not compute remaining credits on the client and pass it to an endpoint
as though it were authoritative.

---

## ADR-009: AI Background Removal Is a Separately-Credited Feature, Not Bundled With Chroma Key

**Decision:** `apply_chroma_key` (FR-14) is treated as a standard, cheap FFmpeg filter with the
same cost profile as a color grade or blur. `apply_ai_background_removal` (FR-15) is a distinct
tool, billed separately via `credits_ledger`, and is not offered as a free alternative when a
user has no literal green screen.

**Why:** SRD §6b is explicit these are two different cost categories — chroma key is CPU-only
and effectively free; AI cutout requires per-frame/per-segment GPU segmentation inference that
scales with footage duration, plus known edge-quality weaknesses (hair, motion blur, semi-
transparent objects) that must not be marketed as parity with real green screen.

**Do not:** Silently fall back to AI background removal when chroma key fails to key cleanly —
that would bundle a GPU-cost feature into a CPU-cost one without the user's awareness or a
credit debit. Surface it as an explicit, separately-priced action.

---

## ADR-010: Manual Timeline Edits Use the Same EDL Mutation Path as Agent Edits

**Decision:** There is exactly one way to change a project's timeline: a validated tool call
against the current EDL, logged to `edl_operations`, committed as a new `edl_versions` row. The
manual timeline UI (drag-trim, add transition, etc.) constructs the same tool calls the agent
uses internally — it does not have a separate, parallel mutation path.

**Why:** FR-4 requires AI edits be "adjustable by a human, per-operation" on a real timeline.
That's only true if human and agent edits are the same kind of object — same versioning, same
undo stack, same operation log. A parallel path for manual edits would mean undo/redo,
versioning, and the transparency log all need to handle two different mutation shapes, and would
let the two drift out of sync over time.

**Do not:** Add a "fast path" that writes directly to `edl_versions.edl` from the timeline UI
without going through tool-call validation, even for performance reasons — validate the
performance concern first; correctness of the single mutation path is the higher priority.

---

## ADR-011: Every Express Route Handler Is Wrapped in `asyncHandler`

**Decision:** Every `async` Express route handler in `apps/api` is wrapped with
`middleware/async-handler.ts`'s `asyncHandler()` before being registered on a router.

**Why:** Express 4 does not await async handlers or catch their promise rejections. Confirmed
live: an unhandled rejection inside one async route handler crashed the *entire* API process,
not just that one request — a single malformed request took the whole service down. `asyncHandler`
forwards the rejection to `next(err)` so it reaches the error-handling middleware in `app.ts`
instead. A `process.on("unhandledRejection", ...)` logger in `server.ts` is defense in depth for
anything that still slips through, not a substitute for wrapping every handler.

**Do not:** Register a route handler with `async (req, res) => {...}` directly on a router.
Always go through `asyncHandler`. If this project ever migrates to Express 5 (which awaits async
handlers natively), this ADR and the wrapper can be retired — but don't drop the wrapper
preemptively while still on Express 4.

---

## ADR-012: All `jsonb` Column Writes Go Through `toJsonb()`

**Decision:** Every value written to a Postgres `jsonb` column via a parameterized `pg` query is
passed through `db/json.ts`'s `toJsonb()` first, never passed raw.

**Why:** `node-postgres` only calls `JSON.stringify()` automatically for plain JS objects. A JS
*array* passed as a query parameter is instead serialized as a **Postgres array literal**
(`pg`'s default behavior for `Array.isArray(value)`), which is a different, incompatible format
for a `jsonb` column. Confirmed live: writing a `Word[]` transcript array this way corrupted the
insert with "invalid input syntax for type json" — and because that error was thrown inside an
unguarded async handler (see ADR-011), it crashed the whole API. Objects happened to work by
luck (EDL documents, tool-call args); arrays (transcripts, scenes, tags, face tracks) did not.

**Do not:** Pass a JS value directly as a `pg` query parameter for a `jsonb` column, even if it
"happens to be an object today" — a field that starts as an object can become array-shaped later,
and the failure mode is silent corruption followed by a crash, not a type error at the call site.

---

## ADR-013: The Ingest Consumer's Main Loop Never Lets One Job Kill the Process

**Decision:** `services/ml/job_queue/consumer.py`'s `run()` loop wraps each `process_job()` call
in its own `try/except`, and `process_job()`'s own failure path (`post_failure`) is itself
wrapped so a failure *reporting* a failure can't propagate either.

**Why:** Confirmed live, in sequence: the API crashed on a bad request (ADR-011/012's bug) →
the consumer's `post_analysis` call failed to connect → its except-block fallback
(`post_failure`) *also* failed to connect (API was fully down) → that second, unguarded
exception propagated out of `process_job()` and killed the consumer's main loop entirely. Per
ARCHITECTURE.md's stateless-worker design, one bad job should degrade gracefully, not take the
whole worker down — especially since `BRPOP` is a destructive pop, so a job that dies here is
lost outright, not retried by another worker.

**Do not:** Let any code path inside the main consumer loop propagate an exception past `run()`.
If you add a new failure-reporting call (a dead-letter queue, a metrics ping), wrap it too —
the lesson here is specifically that failure-handling code needs its own failure handling.

---

## ADR-014: The Agent's Tool Definitions Are Generated From the EDL Operation Schema, Not Hand-Written

**Decision:** `services/agent/tools.ts` builds the Claude tool-calling definitions by mapping
over `@reels/edl-schema`'s `OperationSchema.options` and converting each variant to JSON Schema
via `zod-to-json-schema`, rather than maintaining a separate hand-written tool-definition file.

**Why:** The agent's tools and `performOperation`'s validation (ADR-001/ADR-010) must accept
*exactly* the same shapes — if they drift, the agent either can't call a tool that exists, or
can call one whose output the mutation engine then rejects, discovered only at runtime. A single
schema generating both closes that gap structurally: add a field to `Clip` or a new `Operation`
variant in `packages/edl-schema`, and the agent's tool set picks it up automatically.

**Do not:** Hand-write or hand-maintain a parallel tool-definition object for the agent. If a
tool needs a better description than its field names alone convey, add it to
`tools.ts`'s `TOOL_DESCRIPTIONS` map — don't fork the schema to do it.

---

## ADR-015: Phase 2 Render Compositing — Canvas Layering, Background Defaults, and `apply_effect`

**Decision:** Three related choices made while wiring up Phase 2's effect stack
(`services/render/compile.ts`, `effects.ts`, `chroma-key.ts`, `keyframes.ts`):

1. Any clip that needs to *not* fill the whole frame (a chroma-keyed clip, a keyframed/animated
   clip, an AI-cutout-matted clip) is composited onto a solid-color canvas via ffmpeg's `overlay`,
   not left to whatever the frame's untouched pixels happen to be. `ChromaKeySettings` has no
   background field (unlike `AICutoutSettings`, which has `background_source`/`background_value`)
   — the compiler defaults an un-specified chroma-key background to black, documented at the call
   site, rather than leaving it undefined behavior.
2. `apply_effect(clip_id, effect: Effect)` is a new, generic Operation. Before this, `freeze_frame`
   /`blur`/`vignette`/`split_screen`/`drop_shadow`/`duotone` existed in the `Effect` union and
   compiled to real filters, but **no Operation could ever add one to a clip** — only `lut`
   (via `apply_color_grade`) and `speed_ramp` (via `apply_speed_ramp`) had dedicated tools. That
   made the Phase 2 compiler work unreachable through any validated tool call (ADR-001). One
   generic operation, rather than one new operation per remaining effect type, mirrors how
   `Effect` is already a single discriminated union in the schema.
3. `split_screen` compiles to nothing (see `effects.ts`'s doc comment) — the schema names a
   `layout` but never a *second clip* to composite against, and inventing that pairing wasn't
   grounded in the SRD. Same reasoning, same call, as Phase 1's `set_pacing_curve` deferral.

**Why:** SRD §7's tool set and `Effect`'s shape were both written ahead of the render compiler
that consumes them (Phase 0/1 laid the schema groundwork; Phase 2 made it actually render) — the
schema alone doesn't specify compositing semantics like "what's behind a keyed-out pixel," and
that gap has to be resolved somewhere. Documenting it as an explicit compiler-level default (here)
was preferred over quietly picking different undocumented behavior per effect.

**Do not:** Add a new single-purpose Operation for a future `Effect` variant if the addition is a
plain "push this effect onto the clip" — extend `apply_effect`'s reach via the `Effect` union
instead. Do not implement `split_screen` by guessing a partner-clip convention; get a schema
decision first (add an explicit second-clip reference to the `Effect` variant), the same way
`set_pacing_curve` is waiting on a mechanical definition before it's built.

---

## ADR-016: Phase 4 Publishing — Interface-Injected Instagram Client, Real State Machine

**Decision:** `services/publish/instagram-client.ts` follows the same pattern as
`AgentClient`/`ReferenceMetadataClient`: an `InstagramClient` interface, a real
`MetaGraphInstagramClient` built against Meta's documented Graph API container-publish model
(SRD §9 — create container, poll `status_code` until `FINISHED`, then `media_publish`), and a
`StubInstagramClient` (`STUB_INSTAGRAM_CLIENT=true`) that deliberately returns `IN_PROGRESS` on
a container's *first* status check and `FINISHED` after that — so a caller that (bug) publishes
on the first status check without actually polling fails against the stub the same way it would
against the real, genuinely-async API. `workers/publish-worker.ts` polls through this exactly
like it would the real Graph API, verified live end-to-end (connect → container → poll →
publish) against a real running worker consuming a real BullMQ queue.

**GPU utilization for AI-cutout jobs (ROADMAP.md Phase 4 task) — not changed.** The Phase 2
matting pipeline (`services/ml/pipelines/matte.py`) runs mediapipe's CPU delegate. Real GPU
utilization needs a different deployment (a CUDA-enabled container/host, a GPU-capable mediapipe
delegate) that doesn't exist in this dev sandbox — there is no GPU available here to build or
verify a GPU code path against, and shipping one unverified would be exactly the kind of
plausible-looking-but-unvalidated change this project avoids elsewhere (see, e.g., the
text-overlay-timing deferral in Phase 3). Flagged as a deployment-infra gap, not silently dropped.

**Why:** SRD §9's container model is asynchronous by design (Meta processes the uploaded video
before it can be published) — a client whose test double can't distinguish "processed instantly"
from "actually waited for processing" would let a real bug (publishing an unprocessed container)
pass every test. The same interface-injection precedent already established for the agent and
reference-analysis clients (ADR-014's neighbor decisions) extends cleanly here.

**Do not:** Make `StubInstagramClient.getContainerStatus` return `FINISHED` on the first call —
that would silently stop testing the polling loop at all. Do not add a GPU code path for AI
cutout without a real GPU environment to verify it against.

---

## ADR-017: Bearer-JWT Auth + Server-Verified Project Ownership on Every Route

**Decision:** Every route that reads or mutates project-scoped data now requires a verified
`Authorization: Bearer <jwt>` (`middleware/require-auth.ts`) and, for anything naming a
`project_id`/`projectId`, a server-side ownership check against `req.userId`
(`middleware/require-project-owner.ts` for the common `:projectId`-in-path shape; a handful of
routes — `media.ts`, `presets.ts`'s apply, `renders.ts`'s `GET /renders/:id`,
`publish.ts`'s `GET /publish-jobs/:id` — carry the id in the body/query instead or one hop
removed (a media/render/publish-job row's ownership is transitive through its project), and do
the same 404-then-403 check inline). This closes what was previously the project's biggest
production blocker: `POST /projects` trusted a client-supplied `user_id` outright, and no route
anywhere checked that the caller actually owned the `project_id` in the URL — any authenticated-
sounding request against any project id worked, full stop.

Password hashing is `bcryptjs` (`services/auth/password.ts`), not the native `bcrypt` package —
pure JS, so installing it doesn't need a native build toolchain, which matters on a plain
Windows dev box with no build tools set up. Sessions are a signed JWT
(`services/auth/tokens.ts`), not a server-side session store — this API has no existing
Redis-session or sticky-routing infrastructure, and BullMQ/Redis is already reserved for job
queues (ADR-007), so a stateless token avoids adding a second use for Redis just for this.

The Instagram OAuth `state` param (`services/publish/connect.ts`) used to carry a **raw,
unsigned `user_id`** — `GET /auth/instagram/callback?state=<any user id>` would attach the
resulting Instagram connection to whatever account `state` named, with zero verification that
the request was ever part of a flow that user actually started. `state` is now a short-lived
(10 min), separately-keyed signed token (`signOAuthState`/`verifyOAuthState`) — separate signing
key from the session JWT so a leaked OAuth-state token can't be replayed as a login session, and
vice versa.

The ML sidecar's callbacks (`POST /media/:id/analysis`, `POST /media/:id/failed`,
`POST /internal/cutouts/:id/ready`, `POST /internal/cutouts/:id/failed`) and
`GET /internal/metrics/queues` are not user requests at all — gated behind a separate shared
secret (`middleware/require-internal-service.ts`, `X-Internal-Token`) rather than a user JWT,
since the ML sidecar has no per-user identity to present. Previously these had **no
verification of any kind** — any caller could POST fabricated transcript/scene/matte data onto
an arbitrary user's media, or falsely mark it failed.

**Why:** `ARCHITECTURE.md`'s own directory sketch already named a `middleware/` folder as "auth,
error formatting, request logging" from early on — the gap was real, documented as intended
structure, and just never built (`users.password_hash` existed in the schema since
`000001_init.sql`; `seed-dev-user.ts` filled it with the literal string `'dev'`). Closing it is
a cross-cutting security fix to existing routes, not a new product feature reaching ahead of
`ROADMAP.md`'s phase order (CLAUDE.md's phase-order rule is about not building later-phase
*features* early, e.g. reference-video replication before its Phase 3 legal sign-off — it was
never meant to justify shipping every other phase's routes with no access control).

**Do not:** Add a new project-scoped route without either mounting `requireProjectOwner` on it
or writing the equivalent inline ownership check — an unauthenticated or cross-account route is
exactly the class of bug this ADR exists to prevent from recurring. Do not reuse `jwtSecret` for
`oauthStateSecret` (or vice versa) — they're deliberately separate keys. Do not let
`JWT_SECRET`/`OAUTH_STATE_SECRET`/`INTERNAL_API_TOKEN` fall back to their dev defaults outside
local dev — `config/index.ts` already refuses to boot without real values when
`NODE_ENV=production`; don't weaken that check.

---

## ADR-018: Real Multi-Track Video Compositing — Array Order Is Z-Order, Overlay via Time-Windowed `overlay=`

**Decision:** `compile.ts` previously read `edl.tracks.find(t => t.kind === "video")` — exactly
one video track, chosen arbitrarily (whichever came first), every other video track on the EDL
silently ignored. This was the second production-blocking P0 gap from the same review pass that
produced ADR-017: "the renderer explicitly processes one sequential video track and ignores
overlap timing... blocks picture-in-picture, split screen, media-backed cutout backgrounds, and
proper layered edits."

The fix: `edl.tracks.filter(t => t.kind === "video")` — the **first** video track is still the
base layer, compiled exactly as before (sequential concat + `add_transition` crossfades,
untouched). **Every video track after it is an overlay layer**, and array order among video
tracks *is* z-order (not a new numeric `z_index` field — the array position already encodes it;
a second field would just be a second, possibly-inconsistent way to say the same thing). Each
overlay clip is decoded/effected through the exact same per-clip pipeline a base-track clip uses
(refactored out as `renderClipCore`, shared by both), then composited onto the *accumulated*
base video (not a solid background) via ffmpeg's `overlay` filter, gated to its own
`[start_time_sec, start_time_sec + duration)` window with `enable='between(t,...)'`. Getting that
window to line up requires shifting the overlay clip's own decoded stream onto the base track's
clock first (`setpts=PTS-STARTPTS+start_time_sec/TB`) — without it, the overlay's content starts
playing from local t=0 the instant the whole render starts, regardless of where its `enable` gate
says it should appear.

An overlay clip with position/scale keyframes becomes a real picture-in-picture (the same
keyframe-driven transform a single canvas-composited clip already had, from Phase 2 — this reuses
`compositeOntoBackground`, generalized to take *any* background label, not just a freshly-emitted
solid `color=...` source); an overlay clip with no keyframes fills the frame during its window,
functioning as a full-frame cutaway/insert. A chroma-keyed or AI-cutout-matted clip on an overlay
track shows the base track through its keyed-out area once composited — real "media-backed
background" behavior, achieved as an emergent property of the general compositing mechanism now
existing, not by wiring up `AICutoutSettings.background_source: "media"`'s still-unspecified "which
clip" reference (that schema gap is unchanged — see `resolveBackgroundColor`'s comment; same for
`split_screen`, per ADR-015's original deferral).

Two new `Operation` variants were required to make this reachable at all (ADR-001: nothing should
exist that isn't reachable through a validated tool call) — a project starts with exactly one
video track and no operation could ever create another: `add_track(track_id, kind)` and
`move_clip_to_track(clip_id, track_id)`. Both are auto-exposed to the agent for free (ADR-014).

**Bugs found and fixed while building this** (both would have made every real overlay-track
render fail, even though `compile.ts`'s own filtergraph was correct):
1. `workers/render-worker.ts` resolved media/matte downloads via `edl.tracks.find(t => t.kind ===
   "video")` too — an overlay track's clips would reach `compileEDL` with no local media path
   resolved at all. Extracted the resolution logic into pure, unit-tested functions
   (`workers/render-worker-media.ts`) rather than leaving it inline and untested inside a
   BullMQ worker callback.
2. The original `compositeOntoBackground` refactor leaked `shortest=1` into the keyframe/PIP
   overlay branch, which never had it before — harmless for the original single-canvas case
   (both inputs already share one duration) but a real regression from documented pre-ADR-018
   behavior, caught by re-running the untouched `compile.test.ts` suite before touching it.

**Verified live**: `compile.test.ts`'s filtergraph-shape assertions (matching this file's own
established Priority-4 pattern — pure string checks, no real ffmpeg) prove the *intended* graph;
`scripts/verify-multitrack-render.ts` (new, mirrors `load-test-renders.ts`'s "a script, not a
vitest suite, because it shells out to real ffmpeg" precedent) proves the graph ffmpeg actually
*executes* is correct — two solid-color fixture clips, a blue PIP positioned via keyframes over a
red base, real `ffmpeg`+`ffprobe` pixel sampling at three timestamps confirming the overlay is
absent before/after its window and present, in the right box, only during it.

**Why:** The render compiler is the one place an EDL's structure has to become actual pixels —
every other layer (schema, agent tools, manual UI) can describe overlapping tracks perfectly well
already (`start_time_sec` has existed since Phase 0), but none of it mattered without a compiler
that reads it. Reusing `compositeOntoBackground`'s existing keyframe-transform logic (rather than
inventing a second transform pipeline for "the overlay case") keeps single-clip canvas
compositing and multi-track overlay compositing as one mechanism with two call sites, not two
mechanisms that could drift apart.

**Do not:** Add a numeric `z_index` field to `Track` — array order already is z-order; introducing
both would let them disagree. Do not wire up `AICutoutSettings.background_source: "media"` or
`split_screen`'s `layout` by guessing a "which other clip" convention — that's still an
undefined schema decision (ADR-015), not a rendering one; get a real schema field for it first.
Do not let the base track's own `start_time_sec`/gap handling change as a side effect of touching
this — that was deliberately left alone; ADR-018 is about compositing *across* tracks, not about
changing how the single base track's own sequencing works.

---

## ADR-019: Preview/Proxy Pipeline — Generated at Ingest, Not On-Demand

**Decision:** "Editing currently requires a rendered preview/final" was the third P0 gap from the
same review pass as ADR-017/018 — every iteration on an edit meant waiting for a real render
through `compile.ts`, even just to look at a clip's raw footage. The fix generates three preview
artifacts once, at ingest time (`services/ml/job_queue/consumer.py`, same place ASR/scenes/beats/
faces already run), not on-demand per request:

1. **Proxy video** (`pipelines/proxy.py`'s `generate_proxy`) — a fast `ultrafast`/`crf=30`
   transcode capped at 480px on its longest side, **preserving the source's own aspect ratio**.
   This is a deliberate distinction from `compile.ts`'s render output, which always targets the
   9:16 Reels canvas — a proxy previews the *original footage a clip was cut from*, not the
   edited composition; there is no "proxy of the edit," only of each source media item.
2. **Thumbnail** — a single frame, 10% into the clip (capped at 1s) rather than frame 0, which is
   sometimes a black/fade-in frame in real footage.
3. **Waveform peaks** — one normalized max-amplitude value per bucket (200 buckets across the
   whole clip, `WAVEFORM_BUCKET_COUNT`), computed via `librosa` (already a dependency, from
   `pipelines/beats.py`) rather than pulling in a second audio library. `None` (not an empty
   list) for video with no audio track — mirrors `detect_beats`'s existing `has_audio` contract,
   the same "a real absence, not a result a UI might render as a flat line and mistake for
   silence" reasoning.

`proxy_key`/`thumbnail_key` land on the `media` row (media-level artifacts, like `storage_key`);
`waveform_peaks` lands on `media_analysis` (an analysis output, like `beats`/`faces` —
`migrations/000009_media_previews.sql`). The API never hands back raw storage keys — the bucket
is private (`storage.ts`'s own existing comment) — so `GET /media/:id` and `GET /media` presign
`proxy_url`/`thumbnail_url` the same way `GET /renders/:id` already presigns `download_url`.

**Web UI**: `components/timeline/PreviewPlayer.tsx` plays the selected clip's proxy, its position
kept in sync with the timeline's playhead (one-directional: dragging the ruler seeks the player;
playing the video does *not* drive the outer playhead — see the component's own comment on why a
full seamless-across-clips virtual-timeline transport, the way a real NLE plays through cuts, is
a materially bigger client-side compositing problem left out of scope here rather than half-built).
Clip blocks in `Timeline.tsx` now render actual waveform bars (`geometry.ts`'s
`sliceWaveformPeaks`, pure and unit-tested — resamples the relevant trimmed slice of a media
item's full-duration peaks array to a fixed bar count) instead of a flat color block. The media
list shows real thumbnails instead of a generic file-type icon.

**Why generate at ingest, not on-demand:** the ingest consumer already downloads the source
locally and runs several ffmpeg-adjacent pipelines against it (`image_to_video.py`'s conversion,
`ffprobe.py`'s duration probe) — generating proxy/thumbnail/waveform there is a marginal cost
against a file already on local disk, versus an on-demand endpoint that would need to re-download
the source (or keep local disk state around) on every request. It also means the *first* time a
user opens a clip, the preview is already there — no additional wait beyond the ingest that was
already happening.

**Verified live**: `services/ml/tests/test_proxy.py` (real ffmpeg/librosa against checked-in
fixtures — proxy dimensions, thumbnail validity, waveform normalization, the `has_audio=False`
contract) and `apps/web/components/timeline/geometry.test.ts` (pure resampling-math tests for
`sliceWaveformPeaks`) cover the pieces in isolation. End-to-end: a real 3s test video (with audio)
pushed through the actual presign → PUT → `POST /media` → ingest-queue → consumer → callback path
against a live Postgres/Redis/MinIO stack reached `status: "ready"` with `duration_sec: 3`,
`waveform_peaks` (201 real values), and both `proxy_url`/`thumbnail_url` independently fetched
(200, real byte counts) — not just non-null strings in a response body.

**Do not:** Generate proxy/thumbnail/waveform on-demand per request instead of at ingest — that
reintroduces the "wait for processing before you can see anything" problem this exists to solve.
Do not make `PreviewPlayer` try to drive the outer timeline playhead from video playback without
first reading its own comment on why that was deliberately left one-directional (feedback-loop
risk between the playhead-sync effect and the video's own `timeupdate`, untested and unverifiable
without live browser interaction in this pass). Do not assume `waveform_peaks`' bucket count maps
1:1 to the source's raw sample rate — it's a fixed downsample (`WAVEFORM_BUCKET_COUNT`), a
peak-file-style representation, not a re-derivable exact waveform.

---

## ADR-020: Real Visual Tagging — Motion + Face Heuristic Per Scene, Wired Into the Agent's Prompt

**Decision:** `vision_tags.py` was a stub — every clip got tagged `"b_roll"` for its entire
duration regardless of content, and (worse, discovered while fixing it) `apps/api`'s
`buildUserPrompt` (`services/agent/prompts.ts`) never even read the `tags` field at all. The
agent had zero visual-content signal beyond scene boundaries and a transcript. Two fixes, one
ADR, because the second is what makes the first actually matter:

1. **A real per-scene classifier**, not a placeholder. `tag_segments` now takes the already-
   detected scene list (`scenes.py`) and the already-detected face tracks (`faces.py`) as input —
   classifying each real shot boundary, not an arbitrary fixed window, and reusing face
   detections rather than a second expensive detection pass. Two signals: face dominance (a
   large-enough face present for at least half the scene's sampled timestamps —
   `_FACE_AREA_THRESHOLD`/`_FACE_PRESENCE_FRACTION_THRESHOLD`) and a motion score (mean grayscale
   frame-difference between sampled frames, downscaled to 64×64 for speed — a cheap,
   dependency-free stand-in for optical flow). Face present → `talking_head` (checked first: a
   real person talking to camera can have very little motion, so motion shouldn't override a
   confident face signal). No face: high motion → `action`, near-zero motion → `static`,
   otherwise → `b_roll` (the same name the stub always returned, now an actual middle bucket
   instead of the only possible answer).

   Deliberately a heuristic, not a CLIP/ML classifier — the stub's own docstring named both as
   options, and this codebase already prefers "a real, working heuristic beats an unshipped
   ideal" where a cheap signal captures the gap reasonably well (`compile.ts`'s speed-ramp
   average-factor approximation is the same kind of call). Thresholds are calibrated against
   real measured values on `tests/fixtures` (see `vision_tags.py`'s own threshold comment for the
   numbers), not guessed — two new fixtures (`moderate_motion.mp4`, `high_motion.mp4`) were added
   because no existing fixture naturally covered the "some motion, no face" and "lots of motion"
   bands.

2. **`buildUserPrompt` now reads `tags`** and includes a `visual content per scene: [0-4s:
   talking_head], [4-10s: action]` line per media item — or an explicit "not yet classified"
   line, never a silently-omitted field, matching the honesty pattern the rest of this file
   already tags/beats/faces summaries follow.

**Verified live**: `services/ml/tests/test_vision_tags.py` (real classification against real
fixtures, including a same-clip-different-fake-face-window test proving two scenes on one clip
get two different tags — the exact regression this exists to fix) and
`apps/api/src/services/agent/prompts.test.ts` (proves the built prompt string actually contains
the tags, not just that the field is stored). End-to-end: a real two-scene video (a static red
half, a continuously-changing mandelbrot half) pushed through the actual ingest pipeline against
a live Postgres/Redis/MinIO stack produced `[{"tag": "static", ...}, {"tag": "action", ...}]` —
matching the real detected scene boundaries exactly, not a uniform `"b_roll"` across both.

**Why:** A signal that's computed but never reaches the agent's context is functionally the same
as not having it — fixing only the classifier (part 1) without also fixing the prompt (part 2)
would have shipped a real classifier that still couldn't influence a single editing decision,
the same class of gap ADR-015's `apply_effect` closed for effects that compiled but had no tool
call able to add them, and ADR-016/018's neighbor "validated and applied but no path to actually
affect the output" bugs.

**Do not:** Swap in a CLIP-based classifier without re-deriving the motion/face thresholds this
ADR calibrated — they're tuned to this specific heuristic's frame-diff metric, not general-purpose
constants. Do not classify by fixed time windows instead of detected scenes — a tag is only
useful to the agent if it corresponds to an actual shot the agent could reference by boundary.
Do not let `buildUserPrompt` silently drop the tags line again if a future refactor touches that
function — the whole point of this ADR is that a stored-but-unread signal is worthless.

---

## ADR-021: `track_subject` Actually Renders — Face Track Converted to Pan/Zoom Keyframes

**Decision:** `track_subject` validated and set `clip.subject_track` since Phase 1 — the agent
could always call it, `media_analysis.faces` has real detected tracks (`services/ml/pipelines/
faces.py`) — but `compile.ts` never once read `clip.subject_track`. The same "accepted but no
render-side behavior" gap `add_transition` (ADR-016) and `apply_effect` (ADR-015) each had before
their own fixes; this closes the last one still open.

`services/render/subject-track.ts`'s `synthesizeSubjectTrackKeyframes` (pure, no ffmpeg/I/O)
converts a face track's per-frame normalized bboxes, filtered to a clip's trimmed
`[in_point_sec, out_point_sec)` range, into `position_x`/`position_y`/`scale` `Keyframe`s that
pan+zoom the clip to keep the subject centered at a fixed `SUBJECT_TRACK_ZOOM` (1.3x — modest,
deliberately not adaptive to face size; see the module's own comment on why fixed-zoom is simpler
to verify than per-frame adaptive sizing). `compile.ts`'s `resolveEffectiveClip` merges these into
a *new* clip object (never mutates the input) before it reaches `compositeOntoBackground` — the
exact same keyframe-driven transform pipeline ADR-018 already reused for overlay-track
compositing, not a third mechanism. An author's own explicit keyframe on a given property
(position_x/position_y/scale) wins over the synthesized one for that specific property —
`track_subject` only fills in axes the clip doesn't already have an explicit keyframe for.

Panning is clamped so the zoomed clip's edges don't pan past the canvas bounds in the common case
(a subject too close to the source frame's edge can't be perfectly centered without the opposite
edge showing background — the same letterboxing limit any scale-keyframed clip already has for
an extreme aspect mismatch, not a new gap this introduces).

Getting pixel-accurate math needs the source media's real pixel dimensions, which `faces.py`'s
normalized (0..1) bboxes deliberately don't carry — `services/render/ffprobe.ts` gained
`probeDimensions`, resolved in `render-worker.ts` (alongside a `getMediaAnalysis` fetch for the
face-track data) *before* the pure `compileEDL` call, the same "external I/O happens in the
worker, not the compiler" pattern the matte-resolution code right next to it already follows
(`clipsWithSubjectTrack`, a new pure helper in `render-worker-media.ts`, mirrors
`clipsWithAiCutout`'s existing shape).

**Verified live**: `subject-track.test.ts` (8 pure-math tests: centering, clamping, track-not-
found/no-detections-in-range error cases, local-time conversion, the property-already-explicit
skip rule) and `compile.test.ts`'s 5 new filtergraph-shape tests prove the *intended* behavior;
`scripts/verify-subject-track-render.ts` (new, mirrors ADR-018/019's "a script, not a vitest
suite, because it shells out to real ffmpeg" precedent) proves it against real ffmpeg output — a
synthetic marker moving across a source frame stays centered in the rendered canvas at every
sampled timestamp, with a sanity check confirming the *untracked* baseline does NOT stay centered
(so the passing case isn't vacuous). Building that script surfaced two real bugs, neither in the
production code: `drawbox`'s time-varying `x=` expression renders fully black in this ffmpeg
build (switched the fixture to a moving `overlay`, which ADR-018's script had already proven
works), and `ffmpeg -ss` landing exactly on/past a clip's last frame is an unreliable seek target
(sampled at 3.9s instead of the clip's exact 4.0s duration).

**Why:** Same reasoning as ADR-018/020's neighbor fixes — a validated tool call with a real
downstream consumer (the render compiler) that never actually reads the field it wrote is
functionally no different from the operation not existing, except worse: it *looks* like it did
something. FR-13 explicitly promises "follow the subject," not "record which subject was asked
for."

**Do not:** Make the zoom adaptive to face size without first deciding how to keep that
predictable and testable — a fixed zoom was a deliberate simplicity choice, not an oversight.
Do not skip the pixel-dimension probe and try to compute pan targets from normalized coordinates
alone — the canvas-relative math genuinely needs real pixel dimensions, not just the aspect
ratio. Do not let `resolveEffectiveClip` mutate its input `clip` — every other clip-transform
path in this file (renderClipCore, compositeOntoBackground) already treats `Clip` as immutable.

---

## ADR-022: True Segment-Level Speed Ramps, Replacing the Flattened-Average Approximation

**Decision:** The Phase 2 speed-ramp implementation reduced a clip's whole `curve` (a list of
`(time_sec, speed)` points) down to one constant factor — `averageSpeed()`, a plain arithmetic
mean of the speed values — and applied that single factor across the entire clip via one
`setpts`/`atempo` pair. Documented at the time as a deliberate scope cut ("a real ramp is a
bigger lift than Phase 2's budget covers"). The P1 review calling this out was accurate: a
slow-mo-into-a-fast-punch curve averaged out to one unremarkable middle speed, which is not what
"speed ramp" means to an editor — there was no ramp, just a flat rate.

The fix (`effects.ts`'s `buildSpeedRampSegments`) breaks the clip's local `[0, clipDurationSec)`
timeline into constant-rate segments at each curve breakpoint, extending the curve's first/last
points to cover the whole clip if it doesn't already span it. A segment's own rate is the
average of its *two boundary points'* speeds, not the whole curve's — the closest a discrete
`(time_sec, speed)` list (no easing field, unlike `Keyframe`) gets to a continuous ramp without
inventing an interpolation contract the schema doesn't define. `compile.ts`'s
`applySpeedRampSegments` trims/re-zeros/speed-adjusts each segment's video (`setpts=(1/speed)*
(PTS-STARTPTS)` — the `PTS-STARTPTS` matters here in a way it didn't for the old single-factor
version: `trim` doesn't rebase PTS, so a segment starting partway through the clip needs its own
explicit rebase before the speed multiply, or it desyncs from segment 0) and audio (`atrim` +
`atempo` chain) independently, then `concat`s every segment's video together and every segment's
audio together.

**A second, pre-existing bug surfaced and got fixed alongside this**, entangled with the first:
`renderClipCore` returned a ramped clip's *pre-ramp* `clipDurationSec` unchanged, so
`buildTransitionChain`'s crossfade-offset math, an overlay clip's `enable` time-window (ADR-018),
and a canvas-compositing solid background's `d=` duration were all computed against the wrong
duration for *any* speed-ramped clip — even under the old flattened-average approximation. Now
`renderClipCore` returns `totalRampedDurationSec(segments)` — the clip's real output duration —
which is only equal to the pre-ramp trim length when every segment plays at speed 1.

**Verified live**: `effects.test.ts` (segment-building math: multi-breakpoint curves produce
multiple *different*-speed segments not one flattened value, curve-extension to cover the whole
clip, out-of-order-curve sorting, speed clamping, total-duration summation) and three new
`compile.test.ts` cases — including one asserting the *exact* crossfade `offset=` value a
ramped-then-transitioned clip pair produces, catching the duration-propagation bug precisely
rather than just checking the filtergraph "looks reasonable." End-to-end:
`scripts/verify-speed-ramp-render.ts` (mirrors the ADR-018/019/021 "a script, not a vitest suite,
because it shells out to real ffmpeg" precedent) renders a real 4-band color source through a
real two-segment ramp (2x then 0.5x) and samples output pixels at four timestamps, confirming
each segment shows the *correct* source color at the *correct* output time, plus the sharpest
single check: total output duration lands at ~5s (1s + 4s, the real per-segment sum), not the
~3.2s a flattened-average implementation would have produced (4s / avg(2, 0.5)=1.25). Building
this script surfaced a test-authoring mistake, not a production bug: ffmpeg's named color
`green` renders as CSS `#008000` (0,127,0), not bright `(0,255,0)` — a wrong brightness threshold
in the script's own color-matching logic, fixed after confirming the actual sampled pixel value
by hand before assuming the render was broken.

**Why:** Same "a validated feature that looks like it works but doesn't do what it claims" class
of gap as ADR-018/020/021's neighbor fixes, just inside a single clip's own render path instead
of across the render pipeline's structure — a "speed ramp" that's secretly one constant rate is
functionally indistinguishable from `apply_speed_ramp` doing nothing distinctive at all.

**Do not:** Reintroduce a single-factor shortcut for "simple" curves — the segment machinery
already collapses correctly to one segment for a single-point (or already-constant) curve, so
there's no performance or complexity reason to special-case it. Do not use `clipDurationSec`
(the pre-ramp value) anywhere downstream of `renderClipCore` for a clip that might be
speed-ramped — always use the function's *returned* duration. Do not assume linear interpolation
of the source's *sample rate* mirrors linear interpolation of *speed* — a segment's speed is the
average of its boundary speeds, which is an approximation for a genuinely continuous ramp, not an
exact physical integral; documented as such, not silently treated as exact.

---

## ADR-023: Manual-Editing Essentials — Snapping, Zoom, Ripple Trim, Keyboard Shortcuts, Editable Captions

**Decision:** The timeline UI had no snapping, no zoom, no keyboard shortcuts, no ripple trim,
and no way to edit a caption's text after it was created — every one of those gaps forced
pixel-perfect mouse dragging at a fixed 60px/sec scale, or a destructive
remove-then-recreate round-trip through the agent tools just to fix a typo. None of this
required new EDL concepts; it's UI-side precision and a single new narrow operation.

`geometry.ts` gained three new pure functions: `findSnapTarget` (nearest candidate within a
pixel threshold, converted to seconds via the current zoom), and `computeRippleShifts` (given a
trim's start boundary and delta, returns every downstream clip's shifted `start_time_sec`).
`Timeline.tsx` wires these into the drag handlers — snap candidates are the playhead plus every
other clip's start/end across all tracks — and adds a ripple-mode toggle, zoom +/− controls
(15–240 px/sec, clamped), and a keydown listener for Delete/Backspace (delete selected clip), `S`
(split), arrow keys (nudge playhead, or Shift+arrow to nudge the selected clip by 0.1s),
ignoring all of it while focus is in a text input/textarea/contenteditable or a modifier key is
held. `ClipInspector.tsx` gained an inline caption-text field for text-track clips, wired to a
new `update_clip_text` operation (`packages/edl-schema`) that rewrites a clip's `.text.text`
in place while preserving `style_preset` — deliberately narrow, content only, not timing/style,
since trim_clip/move_clip already own timing and a restyle is a different concern.

**A real, pre-existing bug surfaced and got fixed alongside this**: `computeTrimLeft` computed a
new `in_point_sec` but never adjusted `start_time_sec` to compensate, so a plain (non-ripple)
left-trim's drag preview (left edge moves, right edge visually anchored) disagreed with what the
committed render actually did (right edge silently moved instead, because the clip's timeline
position never shifted to compensate for the changed in-point). Fixed by having
`computeTrimLeft` return a `new_start_time_sec` that shifts by the same delta as the in-point
change, keeping the clip's *end* anchored during a plain left-trim — `Timeline.tsx`'s
non-ripple trim-left path now issues `trim_clip` followed by `move_clip` to apply both. This was
found by hand-tracing the pixel math while adding snapping, not by a failing test — no existing
test exercised the drag-preview-vs-committed-render discrepancy before this pass.

**Verified live**: `geometry.test.ts` expanded from 15 to 26 cases — the end-anchor fix
(`start_time_sec` shifts by the same delta as `in_point_sec`, a symmetric backward-drag case, and
a negative-clamp case), `findSnapTarget` (nearest-within-threshold, no-candidate-in-range,
exact-match, tie-breaking), and `computeRippleShifts` (shifts only clips at-or-after the
boundary, leaves earlier clips alone, zero-delta no-ops, multi-clip cascades). `index.test.ts`
(edl-schema) added two cases for `update_clip_text`: it updates `.text.text` while preserving
`style_preset`, and it throws `InvalidOperationError` on a clip with no `.text` at all rather
than silently no-op'ing. `apps/web` vitest: 33/33 passing (`lib/format.test.ts` +
`geometry.test.ts`). `packages/edl-schema` vitest: 16/16 passing, package rebuilt. `apps/web`
production build succeeds; `apps/api` typecheck and build are clean.

**Live-DB recheck**: Docker Desktop was down on the dev machine for most of this sub-task
(first `initializing Inference manager`, then a second stale-socket variant —
`initializing Ingest server: ...sailor-ingest.sock` — same underlying "run directory has a
handle-locked leftover socket from an unclean previous shutdown" disease, different socket
each time). Once Docker Desktop was restarted cleanly and `docker compose up -d` brought
Postgres/Redis/MinIO back, the full `apps/api` suite was re-run live: **193/194 passing**. The
one failure (`services/reference/analyze.test.ts`, `ECONNREFUSED ::1:8000` /
`127.0.0.1:8000`) is the Python `services/ml` sidecar not running in this dev environment — a
pre-existing, unrelated gap seen at every live-DB checkpoint this session, not a regression from
this ADR's changes. Zero failures in anything this sub-task touched. Also not implemented: roll
trim (adjusting the boundary between two adjacent clips as one gesture rather than trimming one
and rippling the rest) and markers — both need new EDL/schema concepts (a roll-trim operation
that atomically resizes two clips, a markers list) that are out of scope for a UI-precision pass.

**Why:** Same category as the render-pipeline ADRs' neighbor fixes — a feature that looks
correct in isolation (the drag preview) but silently diverges from what actually gets committed
is worse than not having the feature, because it erodes trust in every other drag gesture too.
Snapping/zoom/shortcuts/ripple/caption-editing are all P1 "the editor is unpleasant to use
without these" gaps, not P0 correctness bugs — except the end-anchor fix, which is a correctness
bug that happened to surface while building the P1 feature.

**Do not:** Reintroduce a plain `trim_clip`-only path for left-trims that doesn't also issue the
compensating `move_clip` — that reintroduces the exact preview/commit divergence this ADR fixes.
Do not extend `update_clip_text` to accept timing or style fields — keep it single-purpose; a
timing change is `trim_clip`/`move_clip`, a style change is a new, separate operation if/when
that's needed. Do not treat the "130 non-DB assertions still pass" check as equivalent to a live
DB run — re-run the full `apps/api` suite against a live stack before treating this ADR's
DB-adjacent claims (none currently made) as verified.

---

## ADR-024: Render Lifecycle — Cancellation, Progress, and Retries That Can't Double-Charge

**Decision:** A render job had exactly two states a user could observe: "still going" and
"done/broken," with no way to stop a wrong or stuck render short of waiting it out, no visibility
into how far along it was, and — the real correctness gap behind the P1 review's "retries/
idempotency" language — no retry mechanism at all, and no refund when a render produced nothing.
A user who hit a transient failure paid for a render they never got, with no way to try again
without going through `POST /projects/:id/renders` and paying a second time for what might be
the exact same problem.

Four pieces, all keyed off `render_jobs` gaining `progress`, `stage`, `cancel_requested`, and
`refunded_at` columns (`migrations/000010_render_lifecycle.sql`):

1. **Cancellation is cooperative, not a process kill from the outside.** `POST /renders/:id/
cancel` (`repositories/render_jobs.ts`'s `requestCancel`) does nothing but raise
`cancel_requested`, guarded to jobs still `queued`/`processing` — it deliberately does NOT flip
`status` or refund itself. Only the worker (`workers/process-render-job.ts`) — the one place that
actually knows whether any real work was interrupted — finalizes a cancellation, by checking
`cancel_requested` at every stage boundary (before download, before compile, before encode) and,
during the one step long enough to matter, polling it every 2s *while ffmpeg is running* and
aborting an `AbortSignal` threaded into `child_process.spawn` (`services/render/ffmpeg.ts`) —
which sends the child process a real `SIGTERM`, not just a "stop checking after this point." A
job cancelled while still queued gets picked up by a worker, sees `cancel_requested` as the very
first thing it checks, and finalizes without doing a single byte of work.

2. **Progress is stage-based, not true ffmpeg percent.** Five coarse checkpoints
(`downloading_media`, `preparing`, `encoding`, `uploading`, `completed` at 15/35/45/90/100%) are
written to the row as the worker actually reaches them. This is a deliberate scope cut, not an
oversight — see "Not done" below.

3. **Retries are automatic (BullMQ) for transient failures, and manual for a genuinely dead
job.** `renderQueue.add` now passes `RENDER_JOB_QUEUE_OPTS` (3 attempts, exponential backoff) —
safe to do without any credit-safety concern because credits are debited once, at job-creation
time, never inside the worker itself, so BullMQ silently re-running the same processor for the
same `render_job_id` can never double-charge. The worker's catch block checks
`isFinalAttempt(job.attemptsMade, job.opts.attempts)` (`workers/attempt-policy.ts`, a pure
function pulled out for a fast unit test) — a non-final attempt just re-throws and lets BullMQ's
own backoff retry it, leaving `status` at `processing` (an honest "still being worked on," not a
premature "failed" that would confuse a user watching it). Only the truly last attempt writes a
terminal `failed` status. Once every attempt is exhausted, `POST /renders/:id/retry`
(`services/render/retry-job.ts`) is how a user tries again — a fresh, separately-debited attempt
at the exact same `edl_version_id` that failed (not the project's *current* EDL — "retry" means
"try that again," not "render whatever the timeline looks like now"), reusing the same
`render_jobs` row so the frontend keeps polling the URL it already has.

4. **Refunds are exactly-once, via a single atomic guard, not a separate accounting pass.**
`repositories/render_jobs.ts`'s `claimForRefund` is one `UPDATE ... WHERE refunded_at IS NULL
RETURNING ...` — whichever caller's UPDATE actually matches a row is the only one that gets to
refund; a second call (a stalled BullMQ job re-running the same cancellation checkpoint twice,
for instance) finds `refunded_at` already set and silently no-ops. `services/render/lifecycle.ts`'s
`finalizeRenderJob` wraps the claim and the credit refund (`credits.ts`'s new `refundCredits`,
mirroring `debitCredits`'s shape) in one transaction — both commit or neither does. A retried job
clears `refunded_at` back to `NULL` on reset (`resetForRetry`), so the new attempt can be refunded
again if it also fails.

A `cancelled` job is deliberately NOT retryable through `POST /renders/:id/retry` (409,
`NotRetryableError`) — cancellation was a deliberate stop the user asked for, not an error to
recover from; wanting to render after cancelling goes through the normal "Render final" button
like any other render request.

**Found live while building this**: `credits_ledger`'s `reason` column had a `CHECK (reason IN
('render', 'agent_turn', 'ai_cutout', 'grant'))` constraint from `000001_init.sql` that didn't
know about `render_refund` — the very first refund attempt failed closed with "violates check
constraint credits_ledger_reason_check" (caught by `lifecycle.test.ts`, not a theoretical gap).
Fixed in `migrations/000011_credits_ledger_render_refund.sql`.

**Verified live**: `workers/attempt-policy.test.ts` (4 pure cases — the final-vs-not-final
decision, including the "no `attempts` configured" default). `services/render/lifecycle.test.ts`
(3 cases against real Postgres: refund on cancel, refund on failure at the cheaper preview cost,
and the exactly-once guard — calling `finalizeRenderJob` twice for the same job only credits
once). `services/render/retry-job.test.ts` (6 cases: re-debit and clean-slate reset, the cheaper
preview cost, `NotRetryableError` on a non-failed job, `NotRetryableError` on a cancelled job,
`InsufficientCreditsError` leaves the job untouched, and a second retry-style call after the
first already flipped the job to `queued` fails cleanly rather than double-debiting).
`app.test.ts` gained ownership tests for both new routes (another user gets 404, `cancel_requested`
never set / no credits debited) plus the owner-path 202/409 cases.

The sharpest check is `scripts/verify-render-lifecycle.ts` (`npm run verify:render-lifecycle`) —
self-contained, no running API server or separate worker process needed, since it imports
`processRenderJob` directly (pulled out of `render-worker.ts`'s BullMQ wiring into
`workers/process-render-job.ts`, same "worker logic testable without a live Redis consumer loop"
reasoning as `render-worker-media.ts`'s earlier extraction) and drives it with a
fabricated job object against a real 12s 1080×1920 fixture. Six real scenarios, 21 checks, all
passing against live Postgres/Redis/MinIO/ffmpeg: (A) cancelling a queued job finalizes in
`<1s` with zero ffmpeg work; (B) a full uncancelled render establishes a real baseline (9.8s in
this run); (C) cancelling *mid-encode* — the sharpest check — actually kills the ffmpeg child
process early rather than just relabeling a finished render: the cancelled run's wall time comes
in well under the baseline, `output_key` stays `null` (nothing was ever uploaded), and credits
are refunded; (D) a final-attempt failure (bad `media_id`) marks the job `failed` and refunds;
(E) a non-final attempt failure leaves `status` at `processing` and refunds nothing, proving
BullMQ's silent retry path can't double-refund or prematurely alarm the user; (F) retrying a
failed job re-debits credits, and — after simulating the user fixing the underlying EDL problem —
actually completes for real on the retried attempt.

**Why:** Same credit-safety lineage as ADR-008: a debit is supposed to model actual cost, and a
render that produced no output — cancelled or failed — shouldn't leave the user paying for
nothing. The double-charge risk this ADR closes is specifically the interaction between two
features that are individually simple (automatic retries; a refund) but dangerous combined
without the exactly-once guard: naively refunding on every worker-level failure without
distinguishing "will retry" from "truly done" would refund a job BullMQ was about to
successfully complete on attempt 2.

**Not done** (deliberate scope cuts, not gaps): true byte/frame-level ffmpeg progress —
parsing `-progress pipe:1` output against total expected duration across every filter-graph
shape `compile.ts` can produce (transitions, speed ramps, multi-track composites all change what
"percent done" even means) is a materially bigger and riskier lift than a coarse, honest stage
indicator needs to justify; the five-stage model is real (each write reflects work actually
started) even though it isn't fine-grained. Retrying a `cancelled` job — deliberately routed
through the normal render flow instead, per the reasoning above. A "pause" state distinct from
cancel — nothing in the review asked for it and BullMQ has no primitive for pausing one in-flight
job's child process cleanly.

**Do not:** Refund credits from anywhere except `finalizeRenderJob`'s guarded claim — a refund
written directly against `users.credits_balance` without going through `claimForRefund`'s
`refunded_at IS NULL` check reopens the double-refund hole this ADR closes. Do not add a
per-attempt credit debit "to be safe" — the entire retry-without-double-charging design depends
on debiting being a create-time (and manual-retry-time) event only, never something the worker
itself does. Do not let `POST /renders/:id/retry` re-fetch the project's *current* EDL instead of
reusing the failed attempt's `edl_version_id` — that would silently change what "retry" means
into "render again," which is already a different, existing button.

---

## ADR-025: Media Normalization — Codec/Frame-Rate at Ingest, Constant Output Rate at Render

**Decision:** Nothing in the ingest pipeline ever inspected an uploaded video's codec, pixel
format, or frame-rate constancy before every downstream consumer touched it, and nothing in the
render pipeline ever set an explicit output frame rate. Two concrete, real mechanisms this
allowed (not hypothetical — both traced to specific lines before this ADR): (1)
`pipelines/faces.py`, `vision_tags.py`, and `matte.py` all convert between seconds and frame
index using OpenCV's `cap.get(CAP_PROP_FPS)` — a single averaged number that does not track true
per-frame timing for variable-frame-rate (VFR) source, and `matte.py`'s frame-index math
specifically can desync an AI-cutout matte from the original audio for VFR footage; (2) an
exotic-but-decodable codec/pixel-format surfaces as an opaque ffmpeg filtergraph error at RENDER
time — on a paid job — rather than being caught at ingest before any credits are spent; and (3)
a project mixing clips whose source media has different (individually valid) frame rates left
ffmpeg's concat/xfade timebase reconciliation across that boundary implicit rather than an
intentional, tested choice — the kind of thing that produces cut-point judder without ever
raising an ffmpeg error.

Two independent, complementary fixes, deliberately not one broad "re-encode everything to a
fixed spec" hammer:

1. **Ingest-time codec/CFR normalization** (`services/ml/pipelines/normalize.py`). Every real
video upload (not an image — `image_to_video.py`'s conversion already outputs canonical
h264/yuv420p/aac/30fps CFR by construction) is probed (`ffprobe.py`'s new `probe_codec_info` —
`r_frame_rate`, the stream's declared rate, vs. `avg_frame_rate`, computed from actual frame
count ÷ duration; these diverge for genuinely VFR source, which a single averaged fps number
can't detect) and, unless already h264 + yuv420p + (silent or aac audio) + constant frame rate,
transcoded to that canonical shape (`-vsync cfr`, no explicit `-r` — deliberately preserves the
source's own rate, just makes it *constant*, not a specific target) before ASR/scenes/beats/
faces/vision-tags/proxy-thumbnail-waveform ever run. `job_queue/consumer.py` overwrites
`storage_key` in place with the normalized result — the exact precedent `image_to_video.py`
already established for a still-image upload (there, image → video; here, non-canonical video →
canonical video) — so every downstream consumer, including `apps/api`'s render worker, keeps
reading `media.storage_key` with zero code changes anywhere else.

2. **Render-time explicit output frame rate** (`compile.ts`'s `OUTPUT_FPS = 30`, a bare `-r 30`
on the final encode). This is what actually closes the cross-clip-rate-mismatch risk — ingest-time
normalization intentionally does NOT force every source to one fixed rate (see "Why" below), so
a project can still legitimately combine a 24fps clip with a 60fps clip; the output-side `-r`
resamples whatever the concat/xfade filtergraph internally produces to one known constant rate at
encode time, regardless of what the inputs were. 30fps matches Instagram Reels' standard target
and this codebase's own `image_to_video.py` precedent.

**Verified live**: `services/ml/tests/test_normalize.py` — 14 cases. `is_canonical` is a pure
function over a plain dict (7 fast, DB/ffmpeg-free cases: true for canonical input, true for a
silent canonical source, false for wrong codec/pixel-format/audio-codec, false when
`r_frame_rate`/`avg_frame_rate` diverge — the actual VFR signature, false for an undeterminable
`0/0` rate, tolerant of tiny rational-rounding noise between the two). Real ffmpeg/ffprobe, no
mocking (`probe_codec_info` against the already-committed `static_shot.mp4` fixture; a real
non-h264 `mpeg4` fixture built on the fly, transcoded via `normalize_video`, and re-probed to
confirm the *output* is now canonical — a full round-trip, not just "the function ran without
throwing"; audio canonicalization proven the same way with an `mp3`-encoded source; a silent
source produces a silent canonical output; an unreadable input raises `NormalizationError`
cleanly). One more real integration case exercises the exact sequence `consumer.py` runs against
live MinIO — upload a non-canonical fixture, download, probe, transcode, upload back to the SAME
key, download again, confirm canonical — proving the overwrite-in-place mechanism against real
object storage, not just local files.

`apps/api`'s `compile.test.ts` gained a case asserting `-r 30` is set for both quality tiers. The
sharpest check is `scripts/verify-frame-rate-normalization.ts` (`npm run verify:frame-rate`):
builds a real 24fps CFR clip and a real 60fps CFR clip (confirmed genuinely different rates
before rendering — this test would be vacuous otherwise), cuts them back-to-back through the
real `compileEDL` → ffmpeg pipeline, and ffprobes the actual output: lands at a real constant
30fps (`r_frame_rate == avg_frame_rate == 30`, not just declared so), with a sane ~4s total
duration proving the resample didn't silently drop or duplicate the wrong amount of material. 4/4
checks passing. Full `apps/api` suite and full `services/ml` suite both re-run clean against live
Postgres/Redis/MinIO — see the session's running total in ROADMAP.md for the exact count.

**Why:** Two separate mechanisms need two separate fixes at two different points in the
pipeline, and conflating them into one "just re-encode every upload to a fixed 30fps at ingest"
rule would be both wasteful and incomplete: wasteful because an already-fine 24fps CFR upload
used in a single-clip project has no VFR-drift problem and no cross-clip mismatch to guard
against, so forcing it to 30fps is pure re-encode cost/quality loss for zero correctness benefit;
incomplete because even if ingest forced every source to one fixed rate, that guarantee only
holds if literally every clip in a project came from an upload processed after this ADR shipped
— a render-time normalization is the only place that can guarantee a consistent output regardless
of what mix of source rates the EDL actually references.

**Not done** (deliberate scope cuts): **loudness normalization** — nothing measures or equalizes
integrated LUFS across sources; `compile.ts`'s final `amix` explicitly runs with `normalize=0`,
and a user relies entirely on manually authoring a `volume_envelope` (`add_audio_track`) to
compensate for a loudness mismatch between clips. Named in the same P1 review item as codec/
frame-rate but scoped out of this pass — it's a genuinely separate problem (perceptual audio
level, not codec/timing compatibility) with its own design questions (what target LUFS, does it
apply automatically or as an opt-in per clip, does it interact with the existing manual ducking
envelopes) that don't share an implementation with the codec/frame-rate fix above. A true
genuinely-VFR fixture (as opposed to `is_canonical`'s pure-function VFR-detection tests, which
are real but synthetic dict inputs) was not constructed for the live ffmpeg round-trip tests —
reliably reproducing true variable inter-frame timing via lavfi is materially fiddlier than a
plain codec mismatch and the pure-function tests already cover the detection logic; `-vsync cfr`
itself is a well-established, standard ffmpeg mechanism, not new code this project wrote.

**Do not:** Force a fixed target frame rate at ingest time "to be extra safe" — that's exactly
the wasteful, redundant-with-the-render-side-fix design this ADR deliberately avoided; the
render-time `-r 30` is what guarantees cross-clip consistency, not the ingest step. Do not read
`OUTPUT_FPS` from `QUALITY_SETTINGS` per-tier or let it vary between preview/final — it needs to
be one constant value specifically because its job is cross-render consistency, not a quality
knob. Do not remove the `is_canonical` "already fine, skip transcoding" fast path to simplify the
code — every canonical upload avoiding a needless re-encode is the whole reason this isn't
"always transcode every upload."

---

## ADR-026: Local MCP Tool Server & Personal Access Token Authentication

**Decision:** `apps/mcp-server` exposes the editor's complete capabilities to external MCP
clients (Claude Desktop, Claude Code) over standard I/O (stdio). MCP acts as a **third caller**
to the existing REST API, routing all EDL mutations through the exact same `PATCH /projects/:id/edl`
-> `performOperation` -> `commitEDLVersion` pipeline (ADR-001, ADR-010).

Authentication uses **Personal Access Tokens (PAT)** with a `pat_` prefix, hashed with SHA-256
and stored in `personal_access_tokens` (`migrations/000012_personal_access_tokens_and_mcp_actor.sql`).
The raw token is returned once on creation and never stored raw. The 7-day browser JWT session
mechanism is untouched.

Attribution: `'mcp'` is added as a valid actor to `edl_versions.created_by` and `edl_operations.actor`.
Every mutating tool requires a non-empty `reasoning` parameter (ADR-005).

External Claude clients operate through the user's Claude subscription via MCP stdio — no
`ANTHROPIC_API_KEY` is required by the backend for this path.

**Found live, fixed before this landed for real**: the first version of `PATCH
/projects/:id/edl` (and the sibling `POST /:projectId/clips/:clipId/ai-cutout` route) derived
`actor` from a client-supplied request body field (`rawActor === "mcp" ? "mcp" : ...`) instead of
from how the caller authenticated. Proven live: a plain JWT-authenticated web session sending
`{ actor: "agent" }` in the body was accepted (200) and recorded in `edl_operations.actor` as
`'agent'` — anyone with browser dev tools open could forge the audit trail this ADR exists to
extend, exactly the class of bug ADR-017 already has a name for ("never trust a client-supplied
X"). Fixed by having `requireAuth` record `req.authMethod: "jwt" | "pat"` (the only trustworthy
signal — a PAT can only mean an MCP client, since the in-house agent never reaches this HTTP
route at all; it calls `performOperation` directly with `"agent"` hardcoded in `loop.ts`) and
deriving `actor` from that field server-side in both routes, ignoring the request body entirely.
`apps/mcp-server`'s own client no longer sends an `actor` field either, so nothing about its
shape implies the server still reads it.

**Why:** Allows users to drive the editor directly from Claude Desktop using their own subscription,
without duplicating domain logic or compromising validation, authorization, or audit trails.

**Verified live** (added after the attribution bug above was found): `app.test.ts` proves a JWT
session sending `actor: "agent"` is recorded as `"user"` regardless, a PAT-authenticated request
is always recorded as `"mcp"` regardless of what the body claims, a PAT request without
`reasoning` gets a 400, and the ai-cutout route can't be spoofed either.
`middleware/require-auth.test.ts` proves `req.authMethod` is set correctly for both credential
types. `apps/api/src/mcp-transport.test.ts` is a real end-to-end MCP transport test — a real
`Client`/`McpServer` pair connected via the SDK's `InMemoryTransport` (its own recommended
in-process substitute for stdio, exercising identical JSON-RPC framing/validation without
spawning a child process), talking to a real HTTP server and Postgres — proving the tool surface
lists correctly, a real mutation applies and is attributed `actor='mcp'`, the reasoning
requirement is enforced at the protocol layer, a PAT session can't reach another user's project
(and never silently becomes scoped to it after a rejected attempt), and the render lifecycle
tools (`render_preview`/`get_render_status`/`cancel_render`) work end-to-end. This closes the gap
`server.test.ts`'s all-mocked coverage left open.

**Also found and fixed**: `tools/mutation.ts` originally hand-duplicated all 17 mutation tool
schemas as zod objects instead of generating them from `OperationSchema` — the same drift risk
`apps/api`'s own `AGENT_TOOLS` generation exists to avoid, and already manifested (the hand-written
`apply_effect` description omitted the real `EffectSchema`'s `split_screen`/`lut` variants). Fixed
by iterating `OperationSchema.options` directly (mirroring `AGENT_TOOLS`'s own pattern —
`schema.omit({ tool: true })` — just adapted to the MCP SDK's raw-shape `server.tool()` signature
instead of a JSON-Schema document) and registering one generic handler for every operation. A new
operation variant, or a changed field on an existing one, now shows up in the MCP tool surface
automatically. Tool description *text* is still a small separate, hand-maintained map (low risk —
wording, not validation shape — and legitimately might read differently for an MCP client than
for Claude's native tool-calling).

**Do not:** Introduce direct database writes from the MCP server, bypass `OperationSchema` validation,
or allow mutations without a `reasoning` string. Do not hand-write a mutation tool's zod shape
again — generate it from `OperationSchema.options`, the same way `AGENT_TOOLS` does. Do not derive `actor` from anything in the
request body ever again — only `req.authMethod`, set exclusively by `requireAuth` from the
credential that was actually verified.

---

## ADR-027: Real Mechanical Alignment/Verification Checks, Replacing a Non-Functional Facade

**Decision:** The first version of this ADR claimed `runAgentEdit` had grown five structured
pipeline stages — Research, Plan, Alignment/Safety, Execution, Verification — and reported all
five as "✅ Complete" in ROADMAP.md. That was false. On inspection: `alignmentIssues` was declared
once and **never pushed to anywhere in the function**, so `alignment.safeToExecute` was always
`true` no matter what a run actually did, despite the ADR text explicitly claiming this stage
"validates intent against constraints (ADR-002, destructive limits)." `verification.score` was
`appliedOperations.length > 0 || finalSummary ? 100 : 50` — never inspected the resulting EDL or
compared it to the original request, despite claiming to "evaluate resulting EDL state against
original request with confidence scoring." `research` relabeled booleans (`hasSpeech`, `hasBeats`,
`detectedFaces`) that were already being computed elsewhere — no new capability. `buildSystemPrompt`
was byte-for-byte unchanged — the model was never asked to research, plan, self-check alignment,
or verify anything; every "stage" was server-side bookkeeping wrapped around the exact same
single-pass tool-calling loop that existed before this ADR. Zero test coverage existed for any of
it. TESTING.md separately claimed nine specific named tests for the MCP/PAT work (ADR-026) that
did not exist anywhere in the repo (confirmed via a repo-wide grep, zero matches) — a second,
independent instance of documentation describing work that was never done.

**What this ADR actually now does**, replacing the facade above: `alignment.issues` and
`verification.score` are real, mechanically-computed signals derived from what a given run
actually did — computed entirely server-side, with **zero additional model calls**, matching
MCP_AND_AGENT_PLAN.md's B1 tier ("cheap, ship first" — restructuring the model's own output into
a genuine multi-call research/plan/alignment/verification pipeline is B2, still not built, see
"Not done" below).

- **Alignment** (`loop.ts`) fires on three real conditions, tracked during the loop's existing
  tool-call execution — no new bookkeeping infrastructure needed, just using data already
  available: (1) destructive scope creep — a track that had more than one clip before the run
  and has zero after it, or the run removed more than half the timeline's total clips, only
  checked when a `remove_clip` actually happened; (2) three or more rejected (invalid) tool calls
  in one run — a real signal the model is confused or attempting unsupported edits, not
  malicious, just worth surfacing; (3) exhausting `MAX_AGENT_TURNS` without the model ever
  returning zero tool calls (the only way `finalSummary` gets set) — it never indicated it was
  actually done.
- **Verification**'s `score` is now a real structural success rate:
  `applied / (applied + rejected) * 100` — not semantic verification that the result matches the
  user's request (that needs a render + a vision-capable check against actual pixels, or a
  second model call reviewing the first's work — both genuinely B2, not built here), but a real,
  computed number reflecting what fraction of attempted operations actually validated, as
  opposed to the previous version's near-constant 100.
- `research` and `plan`'s existing (honest, if modest) behavior is unchanged — `research` reports
  real facts about the input, `plan` logs each tool call's own reasoning immediately before that
  call executes. Their doc comments now say plainly what they are: input-summary bookkeeping and
  an execution log, not a distinct research or pre-execution-gated planning phase.

**Verified live**: `loop.test.ts` gained four new cases proving these are real, not decorative —
a run that first adds three clips then removes all three in a second run trips the
destructive-scope-creep check (`alignment.issues` names the track, `safeToExecute: false`); a run
issuing three deliberately-invalid tool calls trips the repeated-rejection check AND produces
`verification.score: 0` (0 applied / 3 attempted); a clean, fully successful run reports
`alignment.issues: []`, `safeToExecute: true`, `score: 100`, `approved: true`; running the
existing `InfiniteAgentClient` test double (already used to prove `MAX_AGENT_TURNS` itself works)
now also proves the turn-budget alignment issue fires. All 11 `loop.test.ts` cases (7 pre-existing
+ 4 new) pass against a live Postgres; full `apps/api` suite unaffected elsewhere.

**Why:** A safety/quality feature that looks like it works but silently does nothing is worse than
not having it at all — it's actively misleading, both to a developer reading DECISIONS.md and
trusting "Alignment/Safety validates against ADR-002," and to a future reviewer who might see
`stages.alignment.safeToExecute: true` in a response and take that as a real signal. Fixing it
to genuinely compute something, even something modest and mechanical, closes that gap; leaving
`AgentPlanningStage`'s doc comment honest about what B1 does and doesn't cover (see below) is
meant to stop this from happening again.

**Not done** (genuinely B2, not a repeat of the earlier overclaiming — see
`MCP_AND_AGENT_PLAN.md`): the model itself is never asked to produce a plan, self-critique its
own alignment, or verify its own output — every check here is mechanical, computed from data the
loop already had, with no extra model call. A real B2 research/plan/alignment/verification
pipeline (distinct model calls, or at minimum a restructured single-call prompt asking the model
to explicitly commit to a plan before any tool call and self-critique after) is still future
work, gated on the same cost/latency tradeoff analysis `MCP_AND_AGENT_PLAN.md` already lays out.
Semantic verification against the user's actual request (rendering a preview and inspecting it,
or a second model call reviewing the first's work) is also not built.

**Do not:** Report a stage as "done" in ROADMAP.md/DECISIONS.md without a test proving it
computes something real — this ADR's own first draft is the cautionary example. Do not add a
new alignment/verification signal without a corresponding `loop.test.ts` case proving it actually
fires under a real triggering condition, not just that the field exists in the return shape.
