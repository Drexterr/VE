# Reels AI Editor — Project Guide

AI-controlled video editor for Instagram Reels. Full product spec: `ai-video-editor-SRD.md`.
Read that first for *what* and *why* at the product level.

## Read before touching core patterns

- `ARCHITECTURE.md` — system design: EDL, agent tool-calling loop, render engine, DB schema,
  service boundaries (TS API vs. Python ML sidecar).
- `DECISIONS.md` — ADRs explaining why the architecture is shaped this way. Check here before
  proposing a change to a core pattern (EDL mutation path, credit checks, reference-video
  handling) — there is usually a documented reason it isn't done the "simpler" way.
- `ROADMAP.md` — phase-by-phase build plan and current status. Work in phase order; don't reach
  ahead for a later-phase feature (e.g., no reference-video replication work before Phase 3's
  legal sign-off per ADR-002).
- `TESTING.md` — what to test and at what priority. Priority 1 (EDL integrity) and, once Phase 3
  lands, Priority 6 (reference-video legal boundary) are blocking for any PR.

## Non-negotiable invariants (see DECISIONS.md for full reasoning)

1. **The agent never renders pixels directly.** Every AI edit is a validated tool call that
   mutates the EDL. No code path lets an LLM call write straight to render output. (ADR-001)
2. **Reference-video replication extracts structure only.** Never download/store a reference
   video's frames or audio, ever, even temporarily. Fail closed if the official metadata route
   isn't available for a URL — no scraping fallback. (ADR-002)
3. **Manual timeline edits and agent edits use the identical mutation path** (same tool-call
   validation, same `edl_operations` logging). No parallel "fast path" for the UI. (ADR-010)
4. **Every tool call is logged with its reasoning**, one row per operation, agent or manual.
   Don't batch operations into one log row to save writes. (ADR-005)
5. **Credits are checked and debited server-side.** Never trust a client-supplied balance or
   estimate. (ADR-008)
6. **Presets are data (`presets` table), not code.** A new Reels preset should be a DB insert.
   (ADR-006)
7. **AI background removal is separately credited from chroma key** — don't silently fall back
   to the GPU-cost feature when the CPU-cost one fails to key cleanly. (ADR-009)
8. **Render workers scale independently of the API tier** via the `render` job queue — never
   run a render inline in an HTTP handler. (ADR-007)

## Stack

- `apps/web` — Next.js/React, timeline UI + prompt interface
- `apps/api` — Node/TypeScript, EDL data model, agent orchestration, render orchestration
- `services/ml` — Python/FastAPI, ASR/scene/beat/face detection, reference structural analysis
- `packages/edl-schema` — shared EDL types/zod schema, imported by `apps/api` and `apps/web`
- Postgres, Redis (BullMQ), S3-compatible storage (MinIO dev / R2 prod)

## Current phase

Check the status table at the top of `ROADMAP.md` before starting work — it's the source of
truth for what's in scope right now.
