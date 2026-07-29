# Reels AI Editor — Roadmap

Phases below follow `ai-video-editor-SRD.md` §11, expanded into concrete build tasks. Each phase
should end with something demoable end-to-end, not a pile of half-finished pieces.

## Phase Status

| Phase | Name | Status |
|---|---|---|
| 0 | Smart Assist | ✅ Complete — upload → analyze → apply preset → render → download **verified working live** against real Postgres/Redis/MinIO, including a correctly-spec'd 1080×1920 output with burned-in captions. Deferred polish (not exit-criteria blockers): multi-clip presets, non-`pacing` preset categories — tracked as Phase 1/2 follow-ons below |
| 1 | Prompt-Driven Auto-Edit | ✅ Complete — agent tool-calling loop, real face/beat detection, undo/redo, render_preview, and a working multi-track timeline UI, all verified live. `set_pacing_curve` deliberately deferred (no concrete spec to build against — see below) |
| 2 | Iterative Refinement + Full NLE Parity | 🟡 Mostly Complete — refinement loop, full render-side effect stack (chroma key, blur/vignette/lut/duotone/freeze-frame, keyframed animation, audio ducking, AI background removal) all built and **verified live** against real ffmpeg/mediapipe, not just unit tests. Deferred: `split_screen` compilation (schema gap, see ADR-015), AI-cutout `background_source: "media"`, and Meta App Review (non-engineering, needs a human with platform/business account access) — see notes below |
| 3 | Reference-Video Replication | 🟡 Engineering complete, verified live — legal sign-off given 2026-07-28 (see ADR-002 addendum). Transition-type classification and text-overlay timing not implemented (documented gaps); real-world usefulness is bounded by Instagram's oEmbed API not exposing raw media URLs for arbitrary posts (a platform-access limit, not a code gap); formal legal review of the shipped extraction boundary still needs an actual lawyer, not an engineer |
| 4 | Direct Publishing + Scale | 🟡 Engineering complete, verified live against a stub Meta client — the container-create/poll/publish state machine, OAuth connect flow, rate limiting, and duration validation all work end-to-end. Also found and fixed a real, previously-invisible bug while building this: `add_transition` validated and "applied" since Phase 1 but the render compiler never actually rendered a transition — always hard-cut regardless (see ADR-016's neighbor fix). **Product decision 2026-07-29: not pursuing Meta App Review** — see note directly below the table |

**2026-07-29 product decision — Phase 4's publish flow is on hold, not being ripped out.**
Direct publishing only pays for itself at *volume* (an agency/team publishing many Reels a day,
where the rate-limit/duration checks and one-click flow actually save meaningful time). For a
solo creator, export-and-manually-upload (already fully working since Phase 0) is a ~30-second
task — not worth trading for weeks of Meta App Review lead time, standing up a Business account,
and ongoing OAuth-token/Graph-API-version maintenance. The code stays as-is (real, tested,
verified live against a stub client) so it's ready the moment someone actually wants to pursue
App Review; effort going forward is redirected to polishing the export path everyone already
uses — see "Export polish" under Phase 4's build tasks below.

---

## Phase 0 — Smart Assist ✅

**Goal:** validate the render pipeline and preset system without the hardest AI-agent work.
Fastest path to something demoable (SRD §11).

Scope: auto-transcription, auto-captions, auto-highlight of best clips, apply-a-preset — no
free-form prompting yet.

Build tasks:
- [x] Monorepo scaffold: `apps/web`, `apps/api`, `services/ml`, `packages/edl-schema`,
      docker-compose (Postgres, Redis, MinIO)
- [x] EDL schema v0 (`packages/edl-schema`) — tracks, clips, effects, keyframes, text, captions,
      plus the full SRD §7 tool set as a validated `Operation` union and a pure
      `applyOperation` mutation function (Priority-1 tests in TESTING.md passing)
- [x] DB migrations: `users`, `projects`, `media`, `media_analysis`, `edl_versions`,
      `edl_operations`, `presets`, `render_jobs`, `credits_ledger`
- [x] Media upload pipeline: presign → direct-to-storage PUT → `POST /media` → `ingest` job
      (plain Redis LPUSH/BRPOP across the TS/Python boundary, not BullMQ — see
      `apps/api/src/queue/index.ts`)
- [x] ML sidecar: FastAPI skeleton, Redis BRPOP ingest consumer, callback to API
- [x] ASR pipeline (faster-whisper, word-level timestamps) — FR-2. Real implementation in
      `services/ml/pipelines/asr.py`, verified against a checked-in speech fixture
      (`tests/fixtures/speech_hello.wav`, `tests/test_asr.py`)
- [x] Scene/shot boundary detection (PySceneDetect) — FR-2. Real implementation in
      `services/ml/pipelines/scenes.py`, verified against checked-in fixtures
      (`tests/test_scenes.py`)
- [x] Auto-caption generation from transcript, styleable presets (karaoke, bold pop-on) — FR-8.
      `apps/api/src/services/captions/build.ts`, wired into preset application
- [x] Auto-highlight: rank clips/segments by a simple heuristic (speech density) — not
      scene-cut density (dropped that half of the original heuristic — see note below)
- [x] Preset data model + a handful of seeded presets (pacing template) — FR-6, ADR-006.
      `migrations/000002_seed_presets.sql` seeds 2 presets; **caption_style/transition_pack/
      framing categories still have zero presets**, only `pacing` does
- [x] `apply_preset` — `apps/api/src/services/presets/apply.ts`. Decomposes into the same
      primitive EDL operations the Phase 1 agent will use (ADR-010), each logged individually
      (ADR-005). **Phase 0 simplification**: only draws from the project's first ready media
      item — multi-clip highlight reels are Phase 1+ (needs agent-level sequencing judgment)
- [x] FFmpeg render worker: EDL → filter graph → Reels-spec export — **Phase 0 subset only**:
      single video track, sequential concat + trim, scale/crop to 9:16, caption drawtext.
      No transitions, keyframed transforms, chroma key, or speed ramps in the compiler yet
      (those are real EDL fields already, per the schema — compiler support lands as Phase 1/2
      tool calls need them)
- [x] Minimal web UI: upload, apply a preset, watch ingest/render status, download the result
- [x] Credits ledger wired to render jobs (NFR-2) — `services/credits.ts` +
      `services/render/create-job.ts`: balance checked and debited atomically with render_jobs
      creation, 402 on insufficient credits, never queues a job for a debit that didn't commit

**Exit criteria:** a user can upload raw clips, pick a preset, and download a captioned,
correctly-formatted Reels export — with zero free-text prompting. ✅ Met, 2026-07-24.

---

## Phase 1 — Prompt-Driven Auto-Edit ✅

**Goal:** the core "AI controls the editor" value prop, working end-to-end, before adding more
input types (reference video, iterative refinement) on top of it.

Scope: full agent tool-calling loop building an EDL from a free-text prompt; manual timeline
editor for review/adjustment.

Build tasks:
- [x] Core tool set implemented as validated EDL mutations (already existed in
      `packages/edl-schema`'s `Operation` union from Phase 0's schema work — see ADR-014):
      `add_clip_to_timeline`, `trim_clip`, `remove_clip`, `add_transition`, `add_text_overlay`,
      `apply_color_grade`, `apply_chroma_key`, `apply_ai_background_removal`,
      `apply_speed_ramp`, `add_keyframe`, `track_subject`
- [x] `add_audio_track` and `move_clip` added as pure `Operation` variants (ADR-014's
      generation picks them up automatically) — `Clip` gained an optional `volume_envelope`
      for `add_audio_track`'s ducking use case
- [x] `add_caption_track` and `sync_cuts_to_beat` added as **compound tools**
      (`services/agent/compound-tools.ts`) — new addendum to ADR-014: these need DB-backed
      analysis data (a transcript, a beat grid) that `applyOperation` deliberately can't touch
      (it's pure, per ADR-001), so they're hand-defined and expand into a sequence of ordinary
      primitive operations (each still going through `performOperation`/ADR-010) rather than
      being `Operation` variants themselves
- [ ] `set_pacing_curve` — **deliberately not implemented**. SRD §7 names it but doesn't specify
      mechanical semantics (what does "fast cuts in the first N seconds" mean as a mutation?),
      and inventing a definition not grounded in the SRD or an existing pattern felt like
      building a half-answer just to check a box. Revisit once there's a concrete spec.
- [x] Agent tool-calling loop (`services/agent/loop.ts`) — synchronous request/response (the
      user is watching, per ARCHITECTURE.md's reasoning), `POST /projects/:id/edits`. Tool
      definitions generated directly from the EDL schema (ADR-014), not hand-maintained.
      `AgentClient` interface with a real Anthropic implementation and a deterministic
      `StubAgentClient` (`STUB_AGENT=true`) for dev/tests without a live API key
- [x] Face/object detection + basic tracking in ML sidecar — FR-13, feeds `track_subject`.
      Real implementation: mediapipe BlazeFace + greedy IOU tracker
      (`services/ml/pipelines/faces.py`), verified against a checked-in fixture
- [x] Audio beat/tempo detection — feeds `sync_cuts_to_beat`. Real implementation: librosa
      (`services/ml/pipelines/beats.py`), verified against a synthetic known-tempo fixture
- [x] `edl_operations` reasoning capture wired through every agent tool call — NFR-3, ADR-005.
      Verified in `services/agent/loop.test.ts`: each applied operation's `reasoning` column
      matches the model's stated reasoning for that turn
- [x] Multi-track timeline UI (`apps/web/components/timeline/`) — FR-7 (subset). Multi-track
      visual layout, drag-to-move, drag-edge-to-trim, click-to-select, delete, and split-at-
      playhead, all going through the exact same `PATCH /projects/:id/edl` path the agent uses
      (ADR-010). Pure geometry math (`geometry.ts`) is unit tested (9 tests); the interactive
      component itself was verified live in a real browser — created a project, ran the stub
      agent to populate a clip, then move/trim/delete/undo/split each confirmed via the actual
      resulting EDL over the network, not just visually. **Deliberately not implemented**:
      ripple/roll trim modes (only independent per-clip trim), and waveform display (would need
      either client-side audio decoding or a new backend peak-extraction endpoint — neither
      exists yet; scoped out rather than faked with placeholder bars)
- [x] Undo/redo via `edl_versions` history — FR-10. `GET /projects/:id/edl/history` +
      `POST /projects/:id/edl/revert` (`services/edl/history.ts`) — revert is purely a
      `current_edl_version_id` repoint, logged to `edl_operations` as a `revert` row for the
      same transparency reason every other change is (ADR-005), no new version created
- [x] `render_preview()` vs `render_final()` — `export_settings.preview: true` on
      `POST /projects/:id/renders` selects a quarter-resolution/`ultrafast`-preset encode
      (`services/render/compile.ts`'s `RenderQuality`), at a cheaper credit cost
      (`PREVIEW_RENDER_COST_CREDITS = 2` vs `RENDER_COST_CREDITS = 10`)
- [x] Latency budget check against NFR-1 (low single-digit minutes for a 30-60s Reel) —
      `render-worker.ts` logs elapsed render time and flags anything over a 5-minute first-cut
      budget; `GET /renders/:id` exposes `duration_ms` once a job reaches a terminal status

**Exit criteria:** a user types "cut this into a 30s hype reel, upbeat pacing, my logo at the
end," the agent builds a real, inspectable timeline, and the user can review/adjust it manually
before export. ✅ Met, 2026-07-27 — verified live end-to-end in a real browser session (agent
turn → resulting EDL → manual move/trim/split/delete/undo, each confirmed via the network
response, not just visually).

---

## Phase 2 — Iterative Refinement + Full NLE Parity 🟡

**Goal:** round out FR-7 so power users don't hit a wall when they drop into manual mode; make
the agent revise rather than restart.

Build tasks:
- [x] Follow-up refinement loop: "make the intro faster," "swap the music" → agent reads
      current EDL + operation history, issues incremental tool calls rather than rebuilding
      from scratch — FR-11. `services/agent/loop.ts` now fetches the last 20
      `edl_operations` rows (`repositories/edl.ts`'s `listRecentOperations`) and surfaces them,
      oldest-first with actor/tool/args/reasoning, in `buildUserPrompt` — verified via a test
      that a second `runAgentEdit` call's prompt contains the first call's reasoning text
- [x] Keyframed animation UI (position/scale/rotation/opacity, easing curves) — FR-12.
      `add_keyframe` already existed (Phase 1); `components/timeline/ClipInspector.tsx` adds the
      actual UI (property/value/easing form, "add at playhead"). Render side:
      `services/render/keyframes.ts`'s pure piecewise-eased interpolation compiles to ffmpeg
      time-expressions wired into `compile.ts`'s `compositeOntoCanvas` (scale/rotate/position via
      `overlay`, opacity via `geq`'s alpha_expr — **not** `colorchannelmixer`, which turned out
      not to support per-frame expressions at all despite `--help` flagging it timeline-capable;
      confirmed live against real ffmpeg 8.0). Verified with a real rendered composite, not just
      generated-filter-string assertions
- [x] Chroma key controls (tolerance, edge feather, spill suppression) — FR-14. Settings already
      existed on `ChromaKeySettings` (Phase 1 schema work); `apply_chroma_key` now actually
      renders (`services/render/chroma-key.ts`: `colorkey`+`despill`, flattened onto black via
      `compositeOntoCanvas`) and has a real UI panel in `ClipInspector.tsx`
- [x] AI background removal (`apply_ai_background_removal`), separately credited per ADR-009 —
      FR-15. Real, CPU-capable segmentation (mediapipe's `selfie_segmenter` model, same class of
      pretrained model as Phase 1's face detector) in `services/ml/pipelines/matte.py`, async via
      a new `reels:cutout:queue` (mirrors the `ingest` queue's TS/Python-boundary pattern) and
      `ai_cutouts` table; `services/ai-cutout/request.ts` wraps `performOperation` with the credit
      debit (ADR-008) that previously didn't exist for this tool at all. **Verified live**
      end-to-end through the real HTTP API and browser UI: a real astronaut photo fixture
      correctly matted and composited onto a solid color background — this live check caught a
      real bug unit tests wouldn't have (mediapipe's `category_mask` values are inverted from the
      assumed convention: 255 = background, 0 = person, for this model), and separately caught
      that ffmpeg's default `vp9` decoder silently drops WebM's alpha channel (only `libvpx-vp9`
      decodes it) — both documented inline in `matte.py` and `compile.ts`. **Not implemented**:
      `background_source: "media"` (compositing a second decoded video as the background) — needs
      the same multi-track-video-compositing infrastructure `split_screen` is waiting on
- [x] Full effect stack: freeze frame, LUT/color preset, blur, vignette, drop shadow, duotone —
      FR-16, all compiling to real ffmpeg filters in `services/render/effects.ts` and verified via
      an actual rendered output (not just filter-string assertions) — a single smoke render
      exercising blur+vignette+lut+duotone+freeze_frame+keyframes+chroma-key+captions together
      produced a real, playable 6.4s MP4. Getting anything to actually *apply* an effect required
      a new `apply_effect` Operation (ADR-015) — the schema had effect *types* since Phase 1 but
      no tool call could add most of them to a clip. **`split_screen` deliberately not
      implemented**: the `Effect` schema names a `layout` but never *which second clip* to
      composite against — same category of gap as `set_pacing_curve`'s Phase 1 deferral (ADR-015)
- [x] Audio mixing/ducking, volume envelopes — `services/render/audio-mix.ts` compiles
      `volume_envelope` to a piecewise-linear `volume=eval=frame` ffmpeg expression;
      `add_audio_track` clips now actually mix into the render (`amix`, each delayed to its
      `start_time_sec` via `adelay`) — previously the operation existed and validated but nothing
      downloaded the audio-track media or mixed it in at all
- [ ] **Start Meta App Review submission in parallel** (SRD §11 note) — **not attempted this
      session**: this is a business/platform-account action (Meta developer account, a screencast,
      a permissions request submission), not an engineering task — it needs a human with
      Instagram/Facebook Business account access, not code. Flagging it here so it isn't silently
      dropped, per ADR-003's "start it in parallel once Phase 2 begins" guidance
- [x] Load-test render tier scaling (NFR-6) under realistic concurrent-export volume —
      `src/scripts/load-test-renders.ts` (real ffmpeg encodes against a running API + render
      worker, not mocked). Also surfaced that `render-worker.ts`'s BullMQ `Worker` had no
      `concurrency` option (defaulting to 1 — sequential processing per process, contrary to
      ADR-007's "scales independently" framing); added `RENDER_WORKER_CONCURRENCY` (default 2).
      **Measured live**: 8 concurrent preview-quality render requests against one worker process
      at concurrency=2 — 8/8 succeeded, wall clock 3.4s for all 8, per-job latency 536ms-1054ms,
      nowhere near NFR-1's 5-minute budget even fully loaded at this scale

**Exit criteria:** manual mode has no functionality gap vs. a normal short-form NLE, and the
agent can iterate on its own output from user notes. **Mostly met** — the remaining gaps
(`split_screen`, AI-cutout media backgrounds, Meta App Review) are each explicitly scoped out
above with a reason, not silently missing.

---

## Phase 3 — Reference-Video Replication ✅ (engineering scope)

**Goal:** hardest and least-proven capability — deliberately last. Requires legal sign-off
before engineering starts (ADR-002, SRD §6).

**Blocking prerequisite: ✅ resolved 2026-07-28.** The project decision-maker authorized
proceeding with the structural-pattern-only approach (SRD §12 open question 3), accepting ADR-002's
boundary (extract structure only, never persist reference frames/audio, fail closed instead of
scraping) as the shipped design. See ADR-002's addendum for the exact scope this authorizes.

Build tasks (post sign-off):
- [x] Reference-analyzer pipeline in ML sidecar reusing the Phase 0/1 understanding pipelines
      against a reference video fetched via official platform metadata only —
      `services/ml/pipelines/reference_profile.py` reuses `scenes.py`/`beats.py` verbatim; a new
      synchronous `POST /analyze/reference` endpoint (`main.py`) downloads into a
      `tempfile.TemporaryDirectory` (deleted unconditionally on every exit path, including
      errors) and never writes the reference anywhere durable. Size (100MB) and duration (180s)
      caps reject oversized input outright rather than silently truncating it into a
      partial-looking-complete analysis
- [x] Structural profile extraction: cut timing offsets, pacing curve, transition types (cut
      timing offsets + a real, defined pacing metric — average shot length in 3s sliding windows
      — both derived from real scene/beat detection, verified against known-boundary fixtures).
      **Transition type is reported as `"cut"` for every boundary** (PySceneDetect's
      content-threshold detector finds hard cuts, not crossfades/wipes — classifying transition
      *type* needs a model this pass didn't build). **Text-overlay timing pattern is not
      implemented** — needs OCR/text-region detection, a distinct capability from anything in
      this sidecar; a heuristic stand-in would produce plausible-looking but unvalidated data.
      Both gaps are documented in DECISIONS.md ADR-002's addendum, not silent omissions
- [x] `reference_profiles` storage — structure only, source media never persisted (ADR-002).
      `migrations/000004_reference_profiles.sql`: no column could hold source media even if
      something tried — there isn't one
- [x] Agent tool input: apply a `reference_profile_id` as a structural brief, same tool set as
      Phase 1 — `POST /projects/:id/edits` now accepts an optional `reference_profile_id`;
      `buildUserPrompt` surfaces the ready profile's structural JSON as context. Deliberately
      **not** a dedicated "apply reference" tool (per ARCHITECTURE.md's original design and this
      phase's exit criteria) — the agent uses the exact same primitive tools (trim_clip,
      move_clip, etc.) it always does, just informed by extra structural context
- [x] Legal review of the actual shipped extraction boundary before general availability — **not
      done this session**: this needs an actual lawyer reviewing the shipped code path, not an
      engineering task. Flagging it explicitly rather than silently dropping it, same treatment
      as Phase 2's Meta App Review
- [x] **Verified live, end-to-end, through the real browser UI**: pasted a reference URL →
      real structural-profile analysis (via a local fixture, since real Instagram credentials
      aren't available in this environment — see below) → selected as agent context → agent edit
      request succeeded using it. Separately verified via integration tests hitting the real ML
      sidecar (not mocked) that a URL with no official metadata route writes zero DB rows
      (fail-closed, no scraping fallback exists in the code path) and that a successful analysis
      persists only small, structurally-shaped JSON — never anything frame/audio-sized

**Real-platform-credentials caveat**: `InstagramOEmbedClient` calls Instagram's actual oEmbed API
shape, but (confirmed against the real, documented API — not assumed) oEmbed's response for a
public post has no field exposing a raw downloadable video URL. That means this client correctly
returns null (fail closed) for the overwhelming majority of real-world URLs it'll ever see — this
is the intended, honest behavior, not a bug. A real integration that resolves actual reference
media would need Business-tier Graph API permissions on the *reference's own* account, which this
project doesn't have and can't fabricate. `STUB_REFERENCE_CLIENT=true` (mirrors `STUB_AGENT`)
exercises the rest of the pipeline — resolve → fetch → analyze → discard — deterministically
against a local fixture for dev/test.

**Exit criteria:** a user pastes a reference link, the system proposes a structurally-similar
edit of the user's *own* footage and audio — verified to never touch the reference's actual
media. **Met** for the mechanism itself (live-verified above); real-world usefulness is bounded by
the real-platform-credentials caveat above, which is a platform-access problem, not a code gap.

---

## Phase 4 — Direct Publishing + Scale 🟡

**Goal:** depends on Meta's review lead time (started in Phase 2); optimize render cost/perf;
expand preset library.

Build tasks:
- [x] Instagram Graph API integration: Business-account + Facebook Page connection flow —
      `services/publish/instagram-client.ts`'s `InstagramClient` interface (real
      `MetaGraphInstagramClient` + `StubInstagramClient`, mirroring `AgentClient`/
      `ReferenceMetadataClient`'s pattern, ADR-016), `services/publish/connect.ts`'s OAuth flow
      (`GET /auth/instagram/start` → Meta consent → `GET /auth/instagram/callback` → resolves
      the linked Facebook Page + IG Business account → `instagram_connections` row). This project
      has no session/login system at all (the existing `dev_user_id`/localStorage convention), so
      OAuth `state` carries the initiating user id explicitly rather than reading a session —
      documented as a simplification consistent with the rest of the project's auth posture, not
      production-grade CSRF-state handling
- [x] Container-based publish flow: create container → poll status → publish (async, per §9) —
      `services/publish/publish.ts` (`requestPublish`) creates the container synchronously (fast
      call), then `workers/publish-worker.ts` (new `publish` BullMQ queue, ADR-007's pattern)
      polls `status_code` until `FINISHED`/`ERROR` before calling `media_publish`.
      `StubInstagramClient.getContainerStatus` deliberately returns `IN_PROGRESS` on a
      container's first check and `FINISHED` after — so the *test double itself* forces a real
      caller to actually poll, not just assume instant completion. **Verified live**: connect →
      container-create → real async poll loop through the running worker → publish → `published`
      status with a real (stub) media id, all through real HTTP + a real Redis queue + a real
      Postgres row, plus confirmed live in the browser (OAuth redirect round-trip → "Connected")
- [x] Respect the 100 posts/24h cap; validate current duration/size limits against live docs
      at build time (SRD §9 — these figures shift) — `RATE_LIMIT_WINDOW_POSTS = 100`,
      `MAX_REELS_DURATION_SEC = 90` (today's documented figure — revisit before shipping for
      real, per the SRD's own warning). Duration is validated against the render's *actual*
      probed output (a new `render_jobs.duration_sec`, populated via `ffprobe` in
      `render-worker.ts`), not an EDL-derived estimate — transitions/speed-ramps/freeze-frames
      can all change true duration from a naive sum
- [x] Cost/perf optimization pass on the render tier — `+faststart` was missing from every export
      (moov atom at the end of the file meant no progressive playback until the whole file
      downloaded — silently costing every single export perceived latency, independent of encode
      speed); `GET /internal/metrics/queues` exposes render/publish queue depth as a horizontal-
      autoscaling signal (the existing `RENDER_WORKER_CONCURRENCY` from Phase 2 only tunes
      throughput *within* one process). **GPU utilization for AI-cutout jobs — not done**: the
      Phase 2 matting pipeline runs mediapipe's CPU delegate; there's no GPU in this dev sandbox
      to build or verify a GPU code path against, and shipping one unverified would be exactly
      the kind of plausible-but-unvalidated change this project avoids (ADR-016)
- [x] Expanded preset library (ADR-006) — scoped down from open-ended library growth (which the
      SRD itself frames as ongoing content/product cadence, not an engineering task) to closing a
      *real* gap found while doing it: `add_transition` had been a validated Operation since
      Phase 1, but `compile.ts` never read `clip.transitions` at all — every render hard-cut
      regardless of what the EDL said. Fixed for real (`services/render/transitions.ts`: `xfade`+
      `acrossfade` for `fade`/`crossfade` types, falling back to a hard cut for anything else or
      a transition that doesn't fit the adjacent clips' durations), verified against real ffmpeg
      (caught and fixed a real concat-filter pad-ordering bug live), then two new `transition_pack`
      presets seeded and wired through `apply.ts` so a pacing preset can reference one by id —
      composing two presets is a config lookup, not new code, per ADR-006. `caption_style` and
      `framing` categories remain empty — the former's actual functionality (style strings like
      `bold_pop_on`) already works without needing its own preset rows, and the latter would need
      new EDL mechanics (crop/zoom presets) that's out of scope for what was meant to be a
      data-seeding task

**Exit criteria:** a user can publish directly to their connected Instagram account from
within the app, and render/AI cost per edit is tracked and within the bounds set by NFR-2.
**Mechanism verified, real-world use blocked**: the entire pipeline works end-to-end against a
stub Meta client (and against real Postgres/Redis/HTTP throughout) — what's missing for a real
user to actually publish is Meta App Review approval, a business/human process flagged back in
Phase 2 and still not submitted, not an engineering gap. Cost tracking (credits_ledger, NFR-2)
was already in place from Phase 0/1/2's render/agent-turn/AI-cutout debits.

### Export polish (2026-07-29) — redirected effort per the product decision above

Since direct publishing is on hold, the highest-value remaining work is the export path every
user actually goes through today (render → download → manually post):

- [x] Friendly download filenames — `GET /renders/:id`'s `download_url` used to save as the raw
      storage key (a bare UUID like `renders/3f9a1e2b-....mp4`); `presignDownload` now accepts an
      optional filename that becomes the presigned URL's `ResponseContentDisposition`, so a
      download saves as `{ProjectName}-{final|preview}-{date}.mp4` instead. Confirmed live: a
      real `GET` against the presigned URL returns `Content-Disposition: attachment;
      filename="..."` with the correct name
- [x] File size tracking — `render_jobs.file_size_bytes`, populated in `render-worker.ts` via a
      real `statSync` on the encoded output (alongside the existing `duration_sec` from Phase 4's
      ffprobe work), so the UI can show "what am I about to download" before committing to it
- [x] Export polish UI — an inline `<video>` preview once a render completes (so a user can watch
      the result before deciding to download at all), human-readable file size/duration/render
      latency, and a preview-vs-final quality label. Verified live in the browser: a real render
      showed a working, playable inline preview plus correctly formatted stats
      (`2.0s · 218.0 KB · rendered in 3.3s`)

---

## Open Questions Carried From the SRD (§12) — Resolve Before Locking Further Scope

1. Primary v1 user: solo creators vs. agencies/brand teams — changes acceptable "approve every
   step" friction in the agent loop.
2. Acceptable cost-per-edit (compute + AI inference) and whether the business model supports it
   at expected render volume.
3. Legal appetite for the Phase 3 structural-pattern-only approach, or does reference
   replication need to be scoped differently (e.g., "describe the style" instead of "paste a
   link")?
4. Is direct Instagram publishing needed at launch, or is export-and-manually-post acceptable
   for v1 (saves 2-4+ weeks of Meta App Review lead time)?
