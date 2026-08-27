# MCP Tool Exposure + Multi-Agent Planning — Implementation Plan

Scoping decisions locked in before this plan was written (see chat history if the "why" behind
either is ever in question):

1. **MCP hosting: local, single-user (stdio) first.** A developer/user runs the MCP server on
   their own machine, pointed at one account/project, driven by their own Claude Desktop or
   Claude Code. Not the hosted multi-tenant/OAuth version — that's a named future phase below,
   not silently dropped.
2. **"Subscription models, not just API keys" = the external client pays.** Once tools are
   exposed over MCP, whoever is driving them (Claude Desktop/claude.ai under the user's own
   Pro/Max subscription) supplies the model. `apps/api` never holds or bills an Anthropic API key
   for this path — the existing in-house "Ask the agent" feature and its `ANTHROPIC_API_KEY`/
   credit billing (ADR-008) are untouched, this is a second, additive interface onto the same
   tool surface, not a replacement.

Two independent workstreams follow: **Phase A** (MCP tool exposure) and **Phase B** (multi-agent
planning/verification, the shape "AI planning quality" — the one remaining un-scoped P1 item from
the original review — actually takes). They can be built in either order or in parallel; the
recommended sequence is at the bottom.

---

## Governing principle (extends ADR-001 / ADR-010)

> The agent never renders pixels directly, and manual/agent edits share one validated mutation
> path (ADR-001, ADR-010). This plan adds a **third caller** to that same path — an MCP client —
> not a new path. Every MCP tool call that mutates the EDL goes through the exact
> `PATCH /projects/:id/edl` → `applyOperation` → `edl_operations` logging route the web UI and
> the in-house agent already use. If a future engineer is tempted to give MCP a shortcut "because
> it's just a local dev tool," that's the invariant being violated — don't.

This single sentence is the design constraint that keeps Phase A cheap: the MCP server is a thin
protocol translator, not a second implementation of anything.

---

## Phase A — Local MCP Server

### What it is

A new runnable package, `apps/mcp-server`, built on the official `@modelcontextprotocol/sdk`
(TypeScript), that:

- Authenticates to the existing `apps/api` REST API as a specific user (a **personal access
  token**, not the short-lived 7-day web-session JWT — see below).
- Exposes the exact same tool set `services/agent/tools.ts`'s `AGENT_TOOLS` already generates
  from `@reels/edl-schema`'s `OperationSchema` (the discriminated union every mutation validates
  against) — reusing that generation code, not duplicating it — plus a handful of **read** tools
  the in-house agent doesn't need as tools today because its context is spoon-fed into its system
  prompt each turn (`loop.ts`), but an external MCP client has to fetch for itself.
- Translates every MCP `tools/call` into the identical HTTP request the web UI or in-house agent
  would make, and returns the identical response.

### Tool surface

**Mutating (1:1 with `AGENT_TOOLS`, already schema-generated):** `add_clip_to_timeline`,
`trim_clip`, `remove_clip`, `move_clip`, `add_transition`, `add_text_overlay`, `update_clip_text`,
`add_audio_track`, `apply_color_grade`, `apply_chroma_key`, `apply_ai_background_removal`,
`apply_speed_ramp`, `apply_effect`, `add_keyframe`, `track_subject`, `add_track`,
`move_clip_to_track`. Every one of these already carries a zod schema and a hand-written
description (`TOOL_DESCRIPTIONS`) — MCP's `inputSchema` is JSON Schema, and `tools.ts` already
produces JSON Schema via `zod-to-json-schema` for Anthropic's tool format, so this is a thin
re-export, not new schema work.

**New — read tools** (the in-house agent gets these for free via its system prompt; an external
MCP client needs to call for them):

| Tool | Backs onto |
|---|---|
| `list_projects` | `GET /projects` |
| `use_project` | sets the MCP session's active project id (no HTTP call — session state) |
| `get_edl` | `GET /projects/:id/edl` |
| `get_edl_history` | `GET /projects/:id/edl/history` |
| `list_media` | `GET /media?project_id=` |
| `get_media_analysis` | fields already on the media resource (faces, tags, transcript, beats) |
| `list_presets` | `GET /presets` |
| `list_reference_profiles` | `GET /projects/:id/reference-profiles` |

**New — render tools** (already conceptually agent tools per `ARCHITECTURE.md`'s SRD §7 list,
just not yet wired as callable MCP tools): `render_preview`, `render_final`, `get_render_status`,
plus, since ADR-024 already built them, `cancel_render` and `retry_render` — an MCP-driving agent
gets the same lifecycle control a human clicking buttons in `apps/web` has.

`use_project` matters more than it looks: a conversational MCP client ("edit my Friday demo
reel") should be able to call `list_projects` and pick one by name, not require a `--project-id`
CLI flag re-typed into a config file. Session state lives in the MCP server process, keyed to
whatever session/connection the SDK gives you — not global mutable state if the SDK ever supports
concurrent sessions.

### Auth: personal access tokens, not the web-session JWT

`services/auth/tokens.ts`'s `signAccessToken` is a 7-day JWT meant for a browser session that
re-logs-in silently — wrong shape for a local tool a developer configures once and expects to
keep working. New, small, separate mechanism:

- `personal_access_tokens` table: `id`, `user_id FK`, `token_hash` (never store the raw token,
  same reasoning as `password_hash`), `label`, `created_at`, `last_used_at`, `revoked_at`.
- `POST /auth/personal-access-tokens` (authenticated web-session route) — "Create an MCP token"
  button in `apps/web`, or a one-off CLI (`npm run mcp:login` at the `apps/mcp-server` package,
  prompting for email/password once, exchanging it for a PAT, and caching it at
  `~/.reels-mcp/credentials.json` with `0600` permissions) for a pure-CLI workflow.
- `requireAuth` middleware gets a second acceptable credential shape: a PAT looked up by hash,
  checked against `revoked_at IS NULL`, resolving to the same `req.userId` a JWT would — every
  existing route (including `requireProjectOwner`) keeps working with zero changes, because PATs
  authenticate as a real user, not a new principal type.
- `DELETE /auth/personal-access-tokens/:id` (revoke) — the local-dev-tool answer to "I lost my
  laptop."

### Audit trail: MCP is a distinct, visible actor

`edl_operations.actor` and `edl_versions.created_by` are both `CHECK (... IN ('agent', 'user'))`
today (`migrations/000001_init.sql`). A new migration adds `'mcp'` to both constraints (same
`DROP CONSTRAINT` / `ADD CONSTRAINT` pattern ADR-025's `credits_ledger_reason_check` fix used).

More importantly: every mutating MCP tool's input schema requires a `reasoning` field, exactly
like the in-house agent's tools already implicitly carry reasoning through `loop.ts` — this
isn't optional polish, it's ADR-005's actual invariant ("every tool call is logged with its
reasoning, one row per operation, agent or manual") extended to a third caller. Nothing about the
MCP protocol itself would stop an external Claude Desktop tool-call from omitting reasoning if
the schema doesn't demand it — the schema is the only enforcement point.

### Verification plan

Matching this project's "verified live, not just unit-tested" standard:

1. **Real transport integration test**: `@modelcontextprotocol/sdk` ships a client alongside the
   server SDK — a test spins up the real MCP server (pointed at a real local `apps/api` + test
   Postgres, same Docker stack every other integration test in this repo already uses), connects
   a real MCP client over stdio, calls `list_projects` → `use_project` → `add_clip_to_timeline`,
   and asserts against the real `edl_versions`/`edl_operations` rows — proving the protocol layer
   doesn't lose or mangle a call, not just that the underlying HTTP call works (that's already
   covered by existing route tests).
2. **A real ownership test**: an MCP session authenticated as user A cannot call `use_project`
   on user B's project id — same 404-not-403 pattern (ADR-017) the rest of the API already uses,
   proven through the MCP transport specifically, not assumed to "just work" because the HTTP
   layer already enforces it.
3. **A manual smoke test with a real client**: connect actual Claude Desktop (or Claude Code) via
   its own MCP config file, drive one real multi-step edit conversationally, and confirm the
   resulting EDL and `edl_operations.actor = 'mcp'` rows look right — a synthetic test client
   can't fully stand in for how a real model actually sequences tool calls.

### Rough effort

Small-to-medium: the tool-generation code, the schema/validation, and the mutation path all
already exist. The new work is the MCP transport wrapper, the read-tool routes (most are already
existing GET endpoints, just not yet in the agent's callable surface), the PAT auth mechanism,
and the attribution migration. Most comparable in size to one of this session's earlier ADRs
(e.g. ADR-018's multi-track compositing), not a multi-week rebuild.

---

## Phase B — Multi-Agent Planning & Verification

This is the concrete shape of the still-open "AI planning quality" P1 item.

### Today

`ARCHITECTURE.md`'s "Agent Tool-Calling Loop": one loop, per turn — build a system prompt (tool
definitions, EDL schema, transparency requirement) + user prompt, call the model, execute/validate
whatever tool calls come back, repeat until the model stops or a turn budget is hit. One model,
one pass, no explicit plan object, no independent check that the result matches what was asked.

### Target shape — five roles, not necessarily five model calls on day one

| Role | Job | Failure mode it closes |
|---|---|---|
| **Research** | Gather grounding context explicitly — media_analysis (transcript/scenes/tags/beats/faces), selected reference profile's structural pattern, applicable presets — as its own inspectable step with its own logged output, not silently baked into one giant system prompt. | Today's "dump everything into the prompt" approach can't be audited or improved piecemeal — you can't tell if a bad edit came from bad retrieval or bad planning. |
| **Planner** | Given the prompt + research output, produce a structured **edit plan** (an ordered list of intended tool calls with rationale) as a distinct artifact, before executing anything. | Nothing today separates "deciding what to do" from "doing it" — a plan object is reviewable, loggable, and (for a destructive-looking plan) show-to-the-user-before-committing. |
| **Alignment / Safety** | Check the plan against hard boundaries before execution: ADR-002's reference-video legal extraction limits, credit budget sanity against the user's actual balance, no operation implying a full-timeline wipe when the prompt asked for a small tweak. | Catching a bad plan *before* any tool call runs is cheaper and safer than catching bad tool calls one at a time after the fact — and some misalignments (destructive scope creep) are only visible at the plan level, not per-operation. |
| **Executor** | Unchanged mechanism: issues the plan's tool calls one by one through the existing validated mutation path, logging reasoning per ADR-005. | N/A — this is the part that already works and shouldn't be touched. |
| **Verifier** | After execution, check the actual resulting EDL (optionally: render a preview and inspect it) against the *original* prompt's intent. On a clear mismatch, trigger one bounded re-plan, not an unbounded retry loop. | Today, "the model stopped calling tools" is treated as "done" — there's no check that what got built matches what was asked. |

### Two sub-phases inside Phase B — don't jump straight to five separate model calls

**B1 (cheap, ship first):** One model call still does research + plan + self-critique + execute,
but the *prompt* is restructured to make the model produce these as explicit, separately-logged
stages in its output (a structured "plan" block, then tool calls, then a self-check block) rather
than an undifferentiated stream of tool calls. This alone gets you an auditable plan object and a
verification step at close to today's cost/latency — and tells you, before building the expensive
version, whether the model's own single-pass self-critique is actually catching real mismatches
or just rubber-stamping itself.

**B2 (only if B1 proves it's worth it):** Split Research/Planner/Alignment/Verifier into genuinely
separate model calls (possibly cheaper/faster models for Research and Alignment, since those are
narrower, more mechanical tasks than Planning). This is where real cost and latency tradeoffs
show up and need an explicit decision, not an assumption:

- **Cost**: `AGENT_TURN_COST_CREDITS = 1` (ADR-008, a placeholder price) currently assumes one
  model call per turn. A true 4-5-call pipeline is a real multiple of that cost — this needs a
  pricing decision, not a silent absorption into the existing flat rate.
- **Latency**: sequential model round-trips per edit request stack up — a single-prompt edit that
  takes 3-5s today could become 15-30s+ waiting on a chain of calls. Whether that's acceptable
  depends on the product experience wanted (a chat-style "thinking..." indicator makes this more
  tolerable than it sounds, but it's a real UX decision, not free).
- **Where to run each role**: Research and Alignment are narrow/mechanical enough to plausibly
  use a smaller/cheaper model than Planning; Verifier's "render and inspect" variant needs a
  vision-capable call and a real render (cost-and-latency-heavy) vs. a cheaper structural-diff
  variant (fast, catches less).

### Verification plan

Same live-verification standard as everything else in this codebase:

1. Real fixture-based tests already exist for the underlying tool-calling loop and every
   individual operation (`OperationSchema`'s tests, `services/agent/loop.test.ts`,
   `services/agent/prompts.test.ts`) — those don't need to change.
2. New: a set of **known-good/known-bad plan** fixtures — a prompt + an intentionally-misaligned
   plan (e.g., "add one caption" but the plan removes three clips) — asserting the Alignment/
   Verifier stage actually flags it, not just that a well-formed plan sails through. A pipeline
   that never rejects anything isn't proven to work by tests that only ever feed it good input.
3. A real end-to-end run against the stub agent (this repo's existing `STUB_AGENT` test-double
   pattern) extended to simulate a multi-stage response, plus at least one real-model run (same
   "this needs a real API key to fully prove" caveat every prior agent-related ADR in this
   project has been honest about) confirming actual latency/cost land where B2's tradeoff
   analysis expected, not just where it was hoped.

---

## Sequencing recommendation

**Phase A first.** It's smaller, it's purely additive (zero risk to the existing in-house agent
or its billing), and it's the more directly novel capability you asked for by name. Phase B is a
bigger, more open-ended investment with a real cost/latency tradeoff that deserves its own
"go ahead" checkpoint once B1's cheap version proves out — don't commit to B2's multi-call
pipeline cost before B1 shows it's actually catching real problems.

Suggested next concrete step, if you want to proceed: **Phase A**, built and verified the same
one-item-at-a-time, fully-verified way every ADR this session has been — landing as its own ADR
(next number: **ADR-026**) with its own live MCP-client-to-real-DB test and a real Claude
Desktop/Claude Code smoke test, documented in `DECISIONS.md`/`ROADMAP.md`/`TESTING.md` exactly
like every prior item.

## Explicitly deferred, not dropped

- **Remote, multi-tenant MCP** (OAuth-secured, reachable over the internet so a user can drive
  their hosted project from any MCP client anywhere, not just a machine they've configured a PAT
  on) — the natural Phase C once local/stdio has proven the tool surface and audit model are
  right. Bigger lift: needs an OAuth authorization-code flow, per-connection rate limiting, and
  almost certainly its own ADR on session/credential lifecycle.
- **In-app agent authenticating via a user's own Claude subscription (OAuth) instead of
  `ANTHROPIC_API_KEY`** — a different, not-yet-committed-to idea from the same conversation;
  revisit if/when the API-key credit-billing model (ADR-008) itself is the thing being reworked,
  not bundled into this plan.
