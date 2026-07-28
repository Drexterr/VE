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
