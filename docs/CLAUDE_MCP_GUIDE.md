# Operating the Reels Editor via Claude Desktop / Claude Code (MCP)

This guide explains how to connect **Claude Desktop** or **Claude Code** to the Reels AI Design Editor using the **Model Context Protocol (MCP)** under your own Claude subscription, without requiring an Anthropic API key on the backend.

---

## 1. What MCP Is Doing in This Architecture

The local MCP server (`apps/mcp-server`) runs on your machine over standard I/O (`stdio`). It acts as a **thin protocol adapter** between Claude and the Reels API backend:

```text
Claude Desktop (Your Subscription)
         │  (stdio JSON-RPC)
         ▼
  apps/mcp-server
         │  (HTTP + Bearer PAT)
         ▼
      apps/api
         │  (requireAuth + requireProjectOwner)
         ▼
  PATCH /projects/:id/edl
         │  (OperationSchema validation)
         ▼
  commitEDLVersion
         │
         ▼
  PostgreSQL (edl_versions created_by='mcp', edl_operations actor='mcp')
```

### Key Architectural Invariants:
1. **Subscription-First**: Claude is the client model. Your local Claude subscription provides the intelligence. The backend requires **no `ANTHROPIC_API_KEY`** for this workflow.
2. **Single Mutation Path (ADR-001 / ADR-010)**: MCP uses the exact same `PATCH /projects/:id/edl` -> `performOperation` -> `commitEDLVersion` pipeline as the Web UI and the in-house agent. No backdoor DB writes exist.
3. **Audit Transparency (ADR-005)**: Every mutating tool requires a non-empty `reasoning` string explaining why the edit is being made, which is stored in `edl_operations` with `actor = 'mcp'`.
4. **Render Lifecycle (ADR-024)**: Rendering, cancellation, progress inspection, and retries follow the cooperative lifecycle with exactly-once credit refunds.

---

## 2. How to Create a Personal Access Token (PAT)

Authentication for MCP uses a long-lived **Personal Access Token (PAT)** rather than short-lived browser session JWTs.

You can generate a PAT via the API or curl:

```bash
# 1. Login to get a temporary web token
curl -X POST http://localhost:4000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email": "dev@reels.local", "password": "dev"}'

# Response: { "user": { "id": "..." }, "token": "<web_jwt>" }

# 2. Create a Personal Access Token
curl -X POST http://localhost:4000/auth/personal-access-tokens \
  -H "Authorization: Bearer <web_jwt>" \
  -H "Content-Type: application/json" \
  -d '{"label": "Claude Desktop Local"}'

# Response:
# {
#   "token": "pat_a1b2c3d4e5f6...",
#   "pat": { "id": "...", "label": "Claude Desktop Local", "created_at": "..." }
# }
```

> [!IMPORTANT]
> The raw token `pat_...` is only shown once upon creation. Store it in a secure location. The backend stores only its SHA-256 hash.

To list or revoke tokens:
```bash
# List active tokens
curl http://localhost:4000/auth/personal-access-tokens -H "Authorization: Bearer <web_jwt>"

# Revoke a token
curl -X DELETE http://localhost:4000/auth/personal-access-tokens/<token_id> -H "Authorization: Bearer <web_jwt>"
```

---

## 3. Configuring Claude Desktop / Claude Code

### Claude Desktop Configuration

Edit your Claude Desktop configuration file:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

Add the `reels-editor` server:

```json
{
  "mcpServers": {
    "reels-editor": {
      "command": "node",
      "args": [
        "c:/Users/bharat.jain/Desktop/per/VE/apps/mcp-server/dist/index.js"
      ],
      "env": {
        "API_BASE_URL": "http://localhost:4000",
        "REELS_PAT": "pat_your_token_here"
      }
    }
  }
}
```

Or run via `tsx` directly during development:

```json
{
  "mcpServers": {
    "reels-editor": {
      "command": "npx",
      "args": [
        "-y",
        "tsx",
        "c:/Users/bharat.jain/Desktop/per/VE/apps/mcp-server/src/index.ts",
        "--token",
        "pat_your_token_here",
        "--url",
        "http://localhost:4000"
      ]
    }
  }
}
```

### Claude Code CLI

```bash
claude mcp add reels-editor -- node c:/Users/bharat.jain/Desktop/per/VE/apps/mcp-server/dist/index.js
```
Make sure `REELS_PAT` and `API_BASE_URL` are set in your environment.

---

## 4. Available MCP Tools Reference

### Session & Read Tools
| Tool Name | Parameters | Purpose |
|---|---|---|
| `list_projects` | None | Lists all projects owned by the user. |
| `use_project` | `project_id` | Sets the default active project for subsequent calls. |
| `get_project` | `project_id?` | Retrieves project details and timeline pointer. |
| `get_edl` | `project_id?` | Retrieves full structured Edit Decision List (EDL). |
| `get_edl_history` | `project_id?` | Retrieves immutable versions log & past edits with reasoning. |
| `revert_edl` | `edl_version_id`, `project_id?` | Undoes/restores a previous timeline state. |
| `list_media` | `project_id?` | Lists all uploaded footage files with preview URLs. |
| `get_media` | `media_id` | Gets details for a specific footage item. |
| `get_media_analysis` | `media_id` | Gets spoken transcript, scene boundaries, visual tags (`talking_head`, `action`, `b_roll`), beat grid, and face tracks. |
| `list_presets` | None | Lists pacing, caption styles, transitions, framing presets. |
| `list_reference_profiles` | `project_id?` | Lists structural pattern profiles extracted from reference URLs. |

### Mutation Tools (All require `reasoning` per ADR-005)
| Tool Name | Parameters | Description |
|---|---|---|
| `add_clip_to_timeline` | `track_id`, `clip`, `reasoning` | Adds a trimmed media clip to a track. |
| `trim_clip` | `clip_id`, `new_in`, `new_out`, `reasoning` | Adjusts clip in/out points. |
| `remove_clip` | `clip_id`, `reasoning` | Deletes a clip from the timeline. |
| `move_clip` | `clip_id`, `new_start_time_sec`, `reasoning` | Repositions a clip on its track. |
| `add_transition` | `clip_id`, `edge` ('in'/'out'), `transition`, `reasoning` | Adds crossfades, cuts, wipes. |
| `add_text_overlay` | `track_id`, `clip`, `reasoning` | Adds text/captions to the text track. |
| `update_clip_text` | `clip_id`, `text`, `reasoning` | Edits caption text in place. |
| `add_audio_track` | `track_id`, `clip`, `reasoning` | Adds background audio/music. |
| `apply_color_grade` | `clip_id` (null for global), `preset_id`, `reasoning` | Applies color grade preset. |
| `apply_chroma_key` | `clip_id`, `settings`, `reasoning` | Green/blue screen removal. |
| `apply_ai_background_removal`| `clip_id`, `settings`, `reasoning` | AI matting segmentation. |
| `apply_speed_ramp` | `clip_id`, `curve`, `reasoning` | Variable speed ramp. |
| `apply_effect` | `clip_id`, `effect`, `reasoning` | Visual effect (blur, vignette, freeze frame). |
| `add_keyframe` | `clip_id`, `keyframe`, `reasoning` | Animation keyframe (pan/zoom/opacity). |
| `track_subject` | `clip_id`, `ref`, `reasoning` | Auto pan/zoom tracking a face. |
| `add_track` | `track_id`, `kind`, `reasoning` | Creates a new video/audio/text track. |
| `move_clip_to_track` | `clip_id`, `track_id`, `reasoning` | Moves clip to overlay layer track. |

### Render Lifecycle Tools
| Tool Name | Parameters | Description |
|---|---|---|
| `render_preview` | `project_id?` | Starts fast 9:16 preview render. |
| `render_final` | `project_id?`, `export_settings?` | Starts high-quality final export. |
| `get_render_status` | `render_id` | Checks progress %, stage, download URL. |
| `cancel_render` | `render_id` | Cooperatively cancels render and refunds credits. |
| `retry_render` | `render_id` | Retries failed render job. |

---

## 5. Example End-to-End Workflow

Here is how Claude interacts with the Reels Editor when prompted:

### User Prompt:
> *"Open my latest project, find the footage where I am talking about the product launch, cut a snappy 15-second intro with captions, and render a preview."*

### Claude Tool Execution Trace:

1. **Discover Projects**:
   ```json
   list_projects()
   ```
   *Response: List of projects -> selects `project_id: "550e8400-e29b-41d4-a716-446655440000"`.*

2. **Set Active Project**:
   ```json
   use_project({ "project_id": "550e8400-e29b-41d4-a716-446655440000" })
   ```

3. **Inspect Media & Analysis**:
   ```json
   list_media({})
   get_media_analysis({ "media_id": "media-footage-01" })
   ```
   *Claude inspects the transcript and visual tags `[0-15s: talking_head]`.*

4. **Inspect Current EDL**:
   ```json
   get_edl({})
   ```

5. **Execute Timeline Edits (with mandatory reasoning)**:
   ```json
   add_clip_to_timeline({
     "track_id": "video-1",
     "clip": {
       "id": "intro-hook",
       "media_id": "media-footage-01",
       "in_point_sec": 1.2,
       "out_point_sec": 16.2,
       "start_time_sec": 0
     },
     "reasoning": "Placing the core value proposition statement at the start to establish a strong 15-second hook."
   })
   ```
   ```json
   add_text_overlay({
     "track_id": "caption-1",
     "clip": {
       "id": "cap-1",
       "in_point_sec": 0,
       "out_point_sec": 3.5,
       "start_time_sec": 0,
       "text": {
         "text": "🚀 Launching Today!",
         "style_preset": "bold_pop_on"
       }
     },
     "reasoning": "Adding high-visibility pop-on title to capture immediate viewer attention."
   })
   ```

6. **Trigger Render Preview**:
   ```json
   render_preview({})
   ```
   *Response: `{ "id": "render-job-987", "status": "queued" }`.*

7. **Poll Status**:
   ```json
   get_render_status({ "render_id": "render-job-987" })
   ```
   *Response: `{ "status": "completed", "progress": 100, "download_url": "https://..." }`.*

---

## 6. What Remains Handled by In-House Agent

The in-house agent (`POST /projects/:id/edits`, "Ask the agent" in the web UI) continues to run using the backend's configured model (`ANTHROPIC_API_KEY`) and credits ledger. Phase B1 has structured its reasoning into explicit **Research, Plan, Alignment, Execution, and Verification** stages.

The two modes operate side by side with zero interference, sharing the exact same domain mutation, validation, and rendering engine.
