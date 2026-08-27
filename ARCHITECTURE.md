# Reels AI Editor — Architecture

## System Overview

An AI-controlled video editor for Instagram Reels. The core idea (SRD §5, §7): the AI agent
never touches pixels. It calls structured tools that mutate an **Edit Decision List (EDL)** —
a versioned JSON document describing the timeline. A separate render engine turns the EDL into
an actual video. This is what keeps every AI edit visible, undoable, and human-adjustable
(FR-4, FR-10, NFR-3).

Three runtimes, one shared Postgres + Redis + S3-compatible object store:

- **`apps/web`** — Next.js/React. The timeline UI (multi-track scrubbing, drag-trim, waveform
  display) and the chat-style prompt interface for the agent. Reads/writes the EDL through the API.
- **`apps/api`** — Node/TypeScript. Owns projects, media, the EDL data model, the agent
  tool-calling loop, presets, render job orchestration, and (Phase 4) publishing. This is where
  the EDL schema is defined and validated — the single source of truth for "what a timeline is."
- **`services/ml`** — Python FastAPI. Owns footage *understanding*: ASR, shot/scene detection,
  beat/tempo detection, visual tagging, face/object detection + tracking, and (Phase 3) reference-
  video structural analysis. Python because this is where the mature libraries live
  (faster-whisper, PySceneDetect, librosa, mediapipe/insightface) — there is no reason to
  reimplement any of this in TypeScript.

Render workers live in `apps/api` (TypeScript, FFmpeg-driven) rather than in the ML sidecar,
because rendering operates directly on the EDL — a TS-native structure — not on raw ML output.
Understanding produces metadata; the API turns metadata + prompts into an EDL; render turns an
EDL into pixels. Three distinct jobs, three distinct places they live.

They share Postgres and Redis but have no direct code dependency on each other — only through
HTTP (agent → ML sidecar for on-demand analysis calls, if any) and the job queue.

---

## Request Flow (Happy Path: Prompt-Driven Auto-Edit)

```
Web
  │
  ├─ POST /projects
  │     ← { id }
  │
  ├─ POST /media/presign { project_id, filename }
  │     ← { upload_url, media_key }             # pre-signed PUT, no backend bandwidth
  │
  ├─ PUT media → S3/R2 (direct, bypasses backend)
  │
  ├─ POST /media { project_id, media_key, duration_sec }
  │     api: INSERT media (status=pending), enqueue `ingest` job (BullMQ, Redis)
  │     ← { id, status: "pending" }
  │
  │   [ML sidecar consumes `ingest` job]
  │     → download media from storage
  │     → codec/frame-rate normalization if non-canonical (ADR-025) — overwrites the
  │       same storage key in place, before anything below touches the file
  │     → faster-whisper transcription (word-level timestamps)
  │     → PySceneDetect shot/scene boundaries
  │     → visual tagging (talking head / action / b-roll / static)
  │     → librosa beat/tempo grid if audio track present
  │     → face/object detection + IOU tracking (subject positions per frame range)
  │     → proxy video + thumbnail + waveform peaks (ADR-019, preview/proxy pipeline)
  │     → POST /media/:id/analysis (structured JSON) → api: UPDATE media status=ready
  │
  ├─ GET /media/:id (poll until status=ready)
  │
  ├─ POST /projects/:id/edits { prompt }
  │     api: builds agent context (project media_analysis rows + current EDL + prompt)
  │       → Claude tool-calling loop (see "Agent Loop" below)
  │       → each tool call validated against EDL schema, applied, logged to edl_operations
  │       → INSERT edl_versions (new immutable snapshot), UPDATE projects.current_edl_version_id
  │     ← { edl_version_id, operations: [{tool, args, reasoning}], edl }
  │
  ├─ GET /projects/:id/edl                       # timeline UI reads current state
  │
  ├─ PATCH /projects/:id/edl { operations }       # manual edits — SAME mutation path as the agent
  │     (drag-trim, add transition, etc. in the timeline UI all become the same tool calls
  │      the agent uses — see ADR-010)
  │
  ├─ POST /projects/:id/renders { export_settings }
  │     api: INSERT render_jobs (status=queued), enqueue `render` job
  │     ← { id, status: "queued" }
  │
  │   [Render worker consumes `render` job, apps/api]
  │     → resolve edl_version → build FFmpeg filter graph (clips, transitions, text,
  │       captions, color, keyframed transforms, chroma key, speed ramps)
  │     → render, mux, encode to Reels spec (9:16, correct bitrate/duration)
  │     → upload output to storage → UPDATE render_jobs status=completed, output_key
  │
  ├─ GET /renders/:id (poll until completed)
  │
  └─ GET /renders/:id/download                    # v1: export only, no direct publish (§9)
```

---

## Reference-Video Replication Flow (Phase 3 — see ADR-002)

```
Web
  ├─ POST /reference-profiles { url }
  │     api: fetch official platform oEmbed/API metadata only — never scrape/download the video
  │     → enqueue `reference-analysis` job
  │
  │   [ML sidecar]
  │     → run the SAME understanding pipelines against the reference (shot lengths, cut timing
  │       relative to beat, text-overlay in/out timing, transition types, pacing curve)
  │     → output an abstracted structural profile (offsets and curves, not frames/audio)
  │     → discard the source media entirely — it is never written to our storage
  │
  ├─ INSERT reference_profiles (style data only, no media_key, no audio)
  │
  └─ POST /projects/:id/edits { reference_profile_id }
        → agent applies the structural pattern to the user's own media via the same tool set
```

If this boundary can't be met for a given URL (no official metadata endpoint, platform blocks
it), the feature must fail closed — do not fall back to scraping. See ADR-002.

---

## Service Layer Map

```
apps/api/src/
  server.ts
  config/                        # env loading, one place, per ADR-pattern below
  routes/
    projects.ts  media.ts  edl.ts  agent.ts  renders.ts  presets.ts  publish.ts (Phase 4)
  services/
    agent/                       # tool-calling loop, tool implementations, prompt builders
      loop.ts  tools.ts  prompts.ts
    edl/                         # EDL schema, validation, mutation engine, versioning
      schema.ts  mutate.ts  operations.ts
    render/                      # EDL → FFmpeg filter graph compiler
      compile.ts  ffmpeg.ts
    presets/                     # data-driven preset library (NFR-7)
    reference/                   # Phase 3 structural extraction orchestration
    auth/                        # password hashing, JWT issuance/verification (ADR-017)
    credits.ts                   # cost tracking / ledger (NFR-2)
  repositories/                  # Postgres queries (pg / drizzle), no business logic
  queue/                         # BullMQ producers + queue names
  workers/
    render-worker.ts             # consumes `render` queue
    ingest-callback.ts           # receives ML sidecar analysis callback
  middleware/                    # requireAuth, requireProjectOwner, requireInternalService
                                  # (ADR-017), error formatting, request logging
  models/                        # zod schemas / types shared with the EDL package

packages/edl-schema/             # EDL type + zod schema, imported by api AND web
  index.ts

services/ml/
  main.py                        # FastAPI app
  pipelines/
    asr.py                       # faster-whisper
    scenes.py                    # PySceneDetect
    beats.py                     # librosa
    vision_tags.py               # talking-head / action / b-roll / static classifier
    faces.py                     # mediapipe/insightface detection + simple tracker
    proxy.py                     # ADR-019: low-res proxy, thumbnail, waveform peaks
    reference_structure.py       # Phase 3
  queue/                         # Redis consumer for `ingest` / `reference-analysis` jobs
  callback.py                    # POSTs results back to apps/api

apps/web/
  app/projects/[id]/             # project workspace: media library, prompt bar, timeline
  components/timeline/           # multi-track canvas editor, waveform, drag-trim
  lib/edl-client.ts              # typed client over /projects/:id/edl using packages/edl-schema
```

---

## The EDL (Edit Decision List)

The single most important data structure in the system (SRD §5.4). Every agent action and every
manual edit is a mutation of this document — nothing else is a legitimate way to change the
timeline.

```ts
type EDL = {
  version: number
  tracks: Track[]
  export: { aspect_ratio: "9:16"; duration_hint_sec?: number }
}

type Track = {
  id: string
  kind: "video" | "audio" | "text" | "caption"
  clips: Clip[]
}

type Clip = {
  id: string
  media_id: string | null          // null for text/caption-only clips
  in_point_sec: number
  out_point_sec: number
  start_time_sec: number           // position on the track
  effects: Effect[]                // speed ramp, freeze, LUT, blur, vignette, split-screen, duotone
  transitions?: { in?: Transition; out?: Transition }
  keyframes: Keyframe[]            // position/scale/rotation/opacity over time (FR-12)
  subject_track?: SubjectTrackRef  // locks zoom/crop to a detected face/object (FR-13)
  chroma_key?: ChromaKeySettings   // FR-14
  ai_cutout?: AICutoutSettings     // FR-15, separately costed — see ADR-009
  text?: TextOverlaySettings
}
```

- **`edl_versions`** — append-only, immutable snapshots. `projects.current_edl_version_id`
  points at the live one. This is what makes FR-10 (revertible history) free: reverting is
  just repointing the current-version pointer.
- **`edl_operations`** — one row per tool call (agent or manual), storing `{tool, args,
  reasoning, actor}`. This is what makes NFR-3 (transparency — "why did the agent make this
  cut") queryable rather than reconstructed after the fact.

---

## Agent Tool-Calling Loop

Given a prompt, a preset, or a reference profile plus the project's `media_analysis` rows and
current EDL, the agent (Claude) plans a sequence of tool calls (SRD §7's tool set:
`add_clip_to_timeline`, `trim_clip`, `add_transition`, `add_text_overlay`, `add_caption_track`,
`apply_color_grade`, `add_audio_track`, `sync_cuts_to_beat`, `apply_preset`, `set_pacing_curve`,
`add_keyframe`, `track_subject`, `apply_chroma_key`, `apply_ai_background_removal`,
`apply_speed_ramp`, `render_preview`, `render_final`).

Loop, per turn:
1. Build system prompt (tool definitions, EDL schema, transparency requirement) + user prompt
   (footage metadata, current EDL, the user's instruction).
2. Claude returns tool calls.
3. Each tool call is validated against the EDL schema (`packages/edl-schema`) *before*
   application — malformed calls are rejected back to the model, never partially applied.
4. Valid calls mutate a working copy of the EDL; each is logged to `edl_operations` with the
   model's stated reasoning.
5. On `render_preview` / loop end: commit a new `edl_versions` row, return to the user.

This loop runs synchronously in the API request handler (the user is watching, like Ode's
therapy-mode reasoning in ADR-011 of that project) — it is not queued through Redis. Only
rendering and ingestion, which are genuinely long-running and non-interactive, go through the
job queue.

---

## Render Engine

FFmpeg-driven worker pool (`apps/api/src/workers/render-worker.ts`), horizontally scalable
(NFR-6) via the `render` BullMQ queue — independent of the API/web tier. The EDL compiler
(`services/render/compile.ts`) turns an `edl_versions` snapshot into an FFmpeg filter graph:
clip trims/concat, transitions, text/caption burn-in, color grade LUTs, keyframed transforms
(zoom/pan/rotate/opacity), chroma key, speed ramps, and final encode to Reels spec (9:16,
correct bitrate, duration limits per §8).

**Multi-track video compositing (ADR-018).** An EDL's `tracks` array can hold more than one
`"video"`-kind track; array order among them is z-order. The first is the base layer (sequential
concat, unchanged since Phase 0). Every video track after it is a time-positioned overlay layer,
each of its clips composited onto the accumulated base video at its own `start_time_sec` window
via ffmpeg's `overlay` filter — picture-in-picture if the clip carries position/scale keyframes,
a full-frame cutaway/insert otherwise. `add_track`/`move_clip_to_track` (Operations) are how a
second video track gets created and populated at all.

**`track_subject` (FR-13, ADR-021).** A clip's `subject_track` (a reference into
`media_analysis.faces`) converts into synthesized `position_x`/`position_y`/`scale` keyframes
(`services/render/subject-track.ts`) before the clip reaches the same keyframe-driven compositing
above — a pixel-accurate pan/zoom that keeps the referenced face centered, computed from the
source media's real dimensions (`ffprobe.ts`'s `probeDimensions`, resolved in `render-worker.ts`).

**Speed ramps (ADR-022).** A clip's `speed_ramp` curve compiles into real constant-rate segments
at each curve breakpoint (`effects.ts`'s `buildSpeedRampSegments`), not one flattened average
factor — each segment independently trimmed/re-timed/concatenated back together
(`compile.ts`'s `applySpeedRampSegments`). A ramped clip's *actual* output duration (not its
pre-ramp trim length) is what feeds the transition chain, overlay time-windows, and background
duration everywhere downstream.

`apply_ai_background_removal` (FR-15) is the one render step that isn't a pure FFmpeg filter —
it calls a segmentation/matting model (GPU) before compositing. Scoped and costed separately
per ADR-009; do not let it block the FFmpeg-only render path for everything else.

**Media normalization (ADR-025).** Codec/frame-rate normalization happens at ingest
(`services/ml/pipelines/normalize.py`, overwrites `media.storage_key` in place — the render
engine never needs to know a source was transcoded). The render engine's own half is an explicit
constant output frame rate (`compile.ts`'s `OUTPUT_FPS = 30`, a bare `-r 30` on the final encode)
— the fix for a project mixing clips whose source media legitimately has different frame rates,
which ingest-time per-source normalization deliberately doesn't force into one rate. Loudness
normalization is not yet built (see ADR-025's "Not done").

**Render lifecycle (ADR-024).** The actual render logic lives in `workers/process-render-job.ts`
(`render-worker.ts` is just the BullMQ `Worker` wiring around it) — cooperative cancellation
(`render_jobs.cancel_requested`, checked at every stage boundary and polled during the ffmpeg
step, aborting the child process via `AbortSignal`), stage-based progress, and BullMQ retries
(3 attempts, exponential backoff) that can never double-charge because credits are debited once
at job-creation time, never inside the worker. `services/render/lifecycle.ts`'s
`finalizeRenderJob` is the single path to a refunded terminal state (cancelled, or a final-attempt
failure), guarded by `render_jobs.refunded_at` so it can never double-refund.

---

## Database Schema (Postgres)

```sql
users
  id UUID PK
  email TEXT UNIQUE
  password_hash TEXT
  credits_balance INT DEFAULT 0        -- NFR-2
  created_at, updated_at TIMESTAMPTZ

projects
  id UUID PK
  user_id UUID FK → users
  name TEXT
  current_edl_version_id UUID FK → edl_versions NULL
  created_at, updated_at TIMESTAMPTZ

media
  id UUID PK
  project_id UUID FK → projects
  storage_key TEXT
  duration_sec FLOAT
  status media_status                  -- ENUM: pending | processing | ready | failed
  error_msg TEXT
  proxy_key TEXT                       -- ADR-019: low-res, aspect-preserving proxy (nullable until ingest completes)
  thumbnail_key TEXT                   -- ADR-019: single-frame thumbnail
  created_at, updated_at TIMESTAMPTZ

media_analysis                          -- 1:1 with media
  id UUID PK
  media_id UUID FK → media UNIQUE
  transcript JSONB                     -- word-level timestamps
  scenes JSONB                         -- [{start_sec, end_sec}]
  tags JSONB                           -- [{start_sec, end_sec, tag}] talking_head|action|b_roll|static
  beats JSONB                          -- [{time_sec}], tempo_bpm FLOAT, NULL if no audio
  faces JSONB                          -- [{track_id, frames: [{time_sec, bbox}]}]
  waveform_peaks JSONB                 -- ADR-019: [peak0..peakN], normalized 0..1, NULL if no audio
  created_at TIMESTAMPTZ

edl_versions                            -- append-only
  id UUID PK
  project_id UUID FK → projects
  edl JSONB                            -- full EDL document, see schema above
  created_by TEXT                      -- 'agent' | 'user'
  created_at TIMESTAMPTZ

edl_operations                          -- one row per tool call, agent or manual
  id UUID PK
  project_id UUID FK → projects
  edl_version_id UUID FK → edl_versions
  actor TEXT                           -- 'agent' | 'user'
  tool TEXT
  args JSONB
  reasoning TEXT NULL                  -- agent's stated "why" — NFR-3
  created_at TIMESTAMPTZ

presets                                 -- data-driven, NFR-7 — no redeploy to add a Reels trend
  id TEXT PK
  name TEXT
  category TEXT                        -- pacing | caption_style | transition_pack | framing
  config JSONB
  created_at, updated_at TIMESTAMPTZ

render_jobs
  id UUID PK
  project_id UUID FK → projects
  edl_version_id UUID FK → edl_versions
  status render_status                 -- ENUM: queued | processing | completed | failed | cancelled (ADR-024)
  export_settings JSONB
  output_key TEXT NULL
  error_msg TEXT
  progress INT                         -- ADR-024: stage-based (0/15/35/45/90/100), not true ffmpeg percent
  stage TEXT NULL                      -- ADR-024: downloading_media | preparing | encoding | uploading
  cancel_requested BOOLEAN             -- ADR-024: worker polls this cooperatively, doesn't kill from outside
  refunded_at TIMESTAMPTZ NULL         -- ADR-024: exactly-once refund guard (cancel or final-attempt failure)
  created_at, updated_at TIMESTAMPTZ

reference_profiles                      -- Phase 3 — structure only, no source media (ADR-002)
  id UUID PK
  project_id UUID FK → projects
  source_url TEXT
  structural_profile JSONB             -- cut timing offsets, pacing curve, text-timing pattern
  created_at TIMESTAMPTZ

publish_jobs                            -- Phase 4
  id UUID PK
  render_job_id UUID FK → render_jobs
  status publish_status                -- ENUM: container_created | processing | published | failed
  ig_container_id TEXT
  ig_media_id TEXT NULL
  error_msg TEXT
  created_at, updated_at TIMESTAMPTZ

credits_ledger                          -- NFR-2, every debit traceable to what caused it
  id UUID PK
  user_id UUID FK → users
  delta INT                            -- negative = spend
  reason TEXT                          -- 'render' | 'agent_turn' | 'ai_cutout' | 'grant' | 'render_refund' (ADR-024)
  ref_id UUID NULL                     -- render_jobs.id / edl_operations.id, etc.
  created_at TIMESTAMPTZ

personal_access_tokens                  -- ADR-026, PAT authentication for MCP clients
  id UUID PK
  user_id UUID FK → users
  token_hash TEXT UNIQUE NOT NULL      -- SHA-256 hash of pat_... secret
  label TEXT NOT NULL                  -- e.g. 'Claude Desktop'
  created_at TIMESTAMPTZ
  last_used_at TIMESTAMPTZ NULL
  expires_at TIMESTAMPTZ NULL
  revoked_at TIMESTAMPTZ NULL
```

---

## Model Context Protocol (MCP) Architecture (ADR-026)

`apps/mcp-server` allows Claude Desktop and Claude Code to drive the design editor directly via the Model Context Protocol over `stdio`, utilizing the user's Claude subscription (no `ANTHROPIC_API_KEY` required by the backend).

```text
                    ┌─────────────────┐
                    │   Manual UI     │
                    └────────┬────────┘
                             │
                             ▼
                    PATCH /projects/:id/edl
                             │
                    ┌────────┴────────┐
                    │ EDL Validation  │
                    │ Authorization   │
                    │ Persistence     │
                    │ Audit Trail     │
                    └────────┬────────┘
                             │
                             ▼
                         Database


                    ┌─────────────────┐
                    │ In-house Agent  │
                    └────────┬────────┘
                             │
                             ▼
                    Same mutation path


                    ┌─────────────────┐
                    │ Claude Desktop  │
                    │   via MCP       │
                    └────────┬────────┘
                             │
                             ▼
                       MCP Server
                             │
                             ▼
                    Same mutation path
```

MCP is a **third caller** on the exact same `PATCH /projects/:id/edl` -> `performOperation` -> `commitEDLVersion` validation and persistence pipeline. Every mutating tool strictly requires `reasoning` and logs operations under `actor: 'mcp'`.

---

## Job Queue

BullMQ on Redis. Queues:
- **`ingest`** — ML sidecar consumes; media understanding pipeline.
- **`reference-analysis`** — ML sidecar consumes; Phase 3 only.
- **`render`** — `apps/api` render workers consume.
- **`publish`** — Phase 4, polls Instagram container status (async, per §9).

The agent tool-calling loop itself is **not** queued — it's synchronous, request/response, same
reasoning as Ode's ADR-011 (the user is watching a chat-style interaction, queue latency would
make it feel broken).

---

## Cost / Credits Architecture (NFR-2)

Every render, every agent turn that calls the LLM, and every AI-cutout invocation debits
`credits_ledger`. Balance is checked server-side before starting a render or an agent turn —
never trust a client-side estimate. This is the same "server is the authority" principle Ode
applies to therapy session time limits (that project's ADR-012).

---

## Dev vs. Prod Differences

| Concern | Dev | Prod |
|---|---|---|
| Storage | MinIO (Docker) | Cloudflare R2 / S3 |
| ASR | faster-whisper, local CPU/GPU | faster-whisper on GPU workers, or Whisper API |
| Agent LLM | Anthropic Claude API (real calls; stub mode available via `STUB_AGENT=true`) | Anthropic Claude API |
| External Claude (MCP) | Local MCP server (`apps/mcp-server`) via stdio, PAT authenticated | Same |
| Render | FFmpeg locally, single worker | FFmpeg worker pool, horizontally scaled |
| Job queue | Redis (Docker) | Managed Redis |
| Publishing | Disabled (Phase 4 not built yet) | Meta Graph API, post App Review |
| DB | Postgres (Docker) | Managed Postgres |

---

*This document describes the target architecture derived from `ai-video-editor-SRD.md`. Update
it as implementation decisions diverge from the design — see DECISIONS.md for the "why" behind
anything that looks non-obvious.*

