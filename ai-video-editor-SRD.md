# Software Requirements Document
## AI-Controlled Video Editor for Instagram Reels ("ChatCut-style")

Version 0.1 — draft for scoping and build planning

---

## 1. Feasibility verdict (read this first)

**Achievable.** This is not a research problem — it's an integration and product-engineering problem. Every hard sub-capability you're asking for already exists as a shipped product or well-documented technique:

- Products like ChatCut, CapCut's AI editor, and others already do "AI agent reads footage, understands intent, edits a real multi-track timeline, exports" today, in production, for paying users.
- The building blocks — speech transcription, scene detection, beat detection, LLM tool-calling, and headless video rendering — are all mature open-source or API-available technologies. Nobody needs to invent a new video codec or a new kind of neural network for this.
- The genuinely hard, still-fuzzy part is **reference-video style replication** (Section 6) — that one is a real R&D effort, not a wire-together job, and you should treat it as a stretch phase rather than a v1 requirement.

The realistic risk isn't "can this be built" — it's scope, cost of AI/render compute at scale, and legal exposure around reference videos and trending audio. Those are addressed in Sections 6, 9, and 10.

---

## 2. Product scope

### 2.1 What the product is
A web (and eventually desktop/mobile) video editor where an AI agent can perform the same operations a human editor would — cutting, trimming, sequencing, transitions, color, audio mixing, captions, motion graphics, pacing — driven by natural-language prompts, and can produce a finished, Reels-tuned vertical video from a user's own raw clips.

### 2.2 Core user flows
1. **Prompt-driven auto-edit**: user uploads clips + writes a prompt ("cut this into a 30s hype reel, upbeat pacing, my logo at the end") → agent analyzes footage → agent builds and renders an edit → user reviews/adjusts on a real timeline.
2. **Reference-video replication**: user pastes a link to a Reel/video they like → system extracts its structural style (cut rhythm, shot order, on-screen text timing, music-sync points) → agent re-applies that structure to the user's own clips.
3. **Preset-driven edit**: user picks a curated Reels preset (e.g. "fast-cut hook," "aesthetic vlog," "before/after") → agent applies it to their footage with no prompt needed.
4. **Manual finishing**: at any point, the user can drop into a full timeline editor and hand-adjust anything the AI did — this is non-negotiable for trust (see the research plan's finding that people always want a review point).

### 2.3 Out of scope for v1 (explicitly deferred)
- Multi-camera sync/ingest from professional cinema formats (RAW, ProRes RAW workflows) — target creator-grade footage (phone, mirrorless, screen recordings) first.
- Live/real-time collaborative editing (multiple people editing the same project simultaneously).
- Long-form (>10 min) documentary/film editing — start with short-form (Reels-length, up to a few minutes).

---

## 3. Functional requirements

| ID | Requirement |
|---|---|
| FR-1 | User can upload multiple video/audio/image clips into a project media library. |
| FR-2 | System automatically analyzes each clip on ingest: transcribes speech, detects scene/shot boundaries, tags rough content (people, action, b-roll vs. talking head), detects music beats/tempo if audio is present. |
| FR-3 | User can describe an edit in natural language; the AI agent plans and executes a sequence of edit operations to satisfy it. |
| FR-4 | The agent's edits are expressed as an **editable timeline** (not a rendered black box) — every AI action must be visible, undoable, and adjustable by a human, per-operation. |
| FR-5 | User can paste a URL to a reference video; the system extracts its structural editing pattern (cut timing, pacing, text-overlay timing, transition types, music-sync points) and offers to apply that structure to the user's own footage. See Section 6 for constraints. |
| FR-6 | System ships a library of curated Reels presets (pacing templates, caption styles, transition packs, aspect-ratio/safe-zone framing) that can be applied directly or used as a starting point for agent edits. |
| FR-7 | Full manual editing parity: trim, ripple/roll trim, split, multi-track layering, transitions, text/titles, color grading, audio mixing/ducking, speed ramping, keyframed motion, captions (auto + manual edit). |
| FR-8 | Auto-captioning with word-level timing, styleable caption presets (karaoke/word-by-word, bold pop-on, etc. — common Reels conventions). |
| FR-9 | Export in Reels-correct formats (9:16, correct resolution/bitrate, duration limits) and optionally publish directly to a connected Instagram account. |
| FR-10 | Project/version history: every agent action and manual edit is revertible; the user can always get back to a prior state. |
| FR-11 | Iterative refinement: user can give follow-up notes ("make the intro faster," "swap the music") and the agent revises the existing edit rather than starting over. |
| FR-12 | Keyframed animation on any clip: position, scale, rotation, and opacity can vary over time with interpolation/easing (covers Ken Burns-style zoom/pan, push-ins, pop effects). |
| FR-13 | Subject-aware zoom targeting: footage understanding must detect faces/objects (Section 3) so the agent can zoom toward a specific subject rather than a fixed frame region, and optionally track that subject across frames if it moves. |
| FR-14 | Traditional chroma key (green/blue screen) with tolerance, edge feathering, and spill suppression controls. |
| FR-15 | AI background removal / cutout for footage without a literal green screen, via per-frame video matting — scoped and costed separately from FR-14 (see Section 6b). |
| FR-16 | Standard effect stack per clip: speed ramp, freeze frame, LUT/color preset, blur, vignette, split-screen/picture-in-picture, drop shadow, duotone — all composable on the same per-clip effect list the agent writes to. |

## 4. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | **Latency**: a first-draft auto-edit for a ~30-60s Reel from a few minutes of raw footage should render in low single-digit minutes, not tens of minutes, or the "AI does it for you" value prop collapses. |
| NFR-2 | **Cost control**: rendering and AI-inference costs per edit must be tracked and bounded (credits-based pricing, as ChatCut and comparable tools do, is a reasonable model). |
| NFR-3 | **Transparency**: the user must always be able to see *why* the agent made a cut (which clip, which reasoning) — a black-box output erodes trust, per the earlier user research. |
| NFR-4 | **Data privacy**: uploaded footage is often personal or pre-release brand content; storage must be access-controlled per project/user, with clear retention and deletion policies. |
| NFR-5 | **Platform compliance**: publishing must respect Instagram's Graph API rules (see Section 9) — container-based upload, rate limits, account-type requirements. |
| NFR-6 | **Scalability**: rendering is CPU/GPU-intensive; the render tier must scale horizontally via a job queue, independent of the web/agent tier. |
| NFR-7 | **Extensibility**: presets and agent tools should be data-driven (config, not hardcoded), so new Reels trends/presets can ship without a redeploy of core logic. |

---

## 5. System architecture

*(see the diagram above)*

**Layers, in the order data flows through them:**

1. **Ingestion & media understanding** — on upload, run: speech-to-text transcription (word-level timestamps), shot/scene-boundary detection, rough visual tagging (talking head vs. action vs. b-roll vs. static), audio beat/tempo detection if there's music, and face/object detection with basic tracking (needed so the agent has a subject to zoom toward, per FR-13, rather than guessing at a fixed frame region). This turns raw pixels into structured, queryable metadata the agent can reason over — the agent should never have to "watch" raw video frame-by-frame to decide what to cut.
2. **Reference analyzer** (for the "replicate this video" flow) — a parallel pipeline that runs the same understanding tools against a reference video to extract its *structure*: shot lengths, cut timing relative to the beat, text-overlay in/out timing, transition types, pacing curve (e.g. fast cuts in the first 3s, slower mid-video). Output is a structural template, not the reference's actual footage or audio.
3. **AI editing agent** — an LLM with a defined tool set (see Section 7) that plans and executes edits by calling tools, using the structured metadata from steps 1-2, the user's prompt, and/or a preset/reference template as its brief.
4. **Edit decision list (EDL)** — a structured, versioned, JSON-like representation of the timeline (which source clip, in/out points, track, effects, transitions, text, audio) that both the agent and the human-facing timeline UI read and write. This is the single most important architectural decision: the AI never renders pixels directly, it only ever edits this structured document, which is also what makes AI edits inspectable and undoable.
5. **Render engine** — a headless compositor (worker pool) that takes the EDL and produces the actual video file.
6. **Delivery** — either back into the in-app timeline for manual review/adjustment, or exported/published to Instagram.

---

## 6. Reference-video replication: what's realistic, and the legal line

This is the feature most likely to be misunderstood, so it deserves its own section.

**What's straightforward and safe:** extracting *structural/stylistic* patterns from a reference video — its cutting rhythm, average shot length, where text appears relative to the cut, how many cuts happen per second, whether cuts land on musical beats — and applying that *pattern* to the user's own footage and their own (or licensed) audio. This is conceptually similar to an "edit template" or "recipe," and is comparable to how professional editors already study a reference cut for pacing and structure.

**What's legally risky and should not be built as literal functionality:**
- Downloading and re-hosting the reference video itself (violates most platforms' Terms of Service and copyright law, independent of what you do with it afterward).
- Copying the reference's actual audio track (licensed music) into the user's output.
- Reproducing the reference's actual visual content (their footage) rather than the user's own.

**Recommended implementation boundary:** analyze the reference (ideally via a platform's official API/oEmbed metadata where available, not by scraping/downloading), extract only the *structural signal* (an abstracted EDL-like "style profile": cut timing offsets, pacing curve, text-timing pattern), discard the source media itself, and apply that profile to the user's own clips and audio. Treat this the same way a "style transfer" recipe works — you're transferring a *pattern*, never the *content*.

This also means: **build this as Phase 3+ (Section 11)**, not v1. It has the least mature tooling of anything in this document, and the legal boundary needs a product/legal decision before engineering commits to an approach.

---

## 6b. Animation and cutout effects: two different cost profiles

**Keyframed animation (zoom/pan/rotate/opacity)** is cheap and standard — it's just interpolating numeric values over time in the EDL and letting the render engine apply the resulting transform per frame. No special infrastructure beyond what a normal compositor already needs. The only new dependency is the face/object detection added to the understanding layer (FR-13), so the agent has a real subject position to zoom toward instead of a guessed center-frame crop.

**Chroma key (FR-14)** is equally cheap — a well-understood, CPU-only filter (FFmpeg's `chromakey`/`colorkey`, or an equivalent keyer with spill suppression for cleaner edges). Treat this as a standard effect, no different in cost from a color grade or a blur.

**AI background removal without a literal green screen (FR-15)** is a different category of feature and should be scoped, priced, and phased separately:
- It requires a video matting/segmentation model doing per-frame (or per-segment) inference — this is GPU compute cost that scales with footage duration, unlike the filters above.
- Edge quality (hair, fast motion, motion blur, semi-transparent objects like smoke or glass) is the known weak point across this model category — expect visible artifacting on hard cases, and set user expectations accordingly rather than marketing it as parity with real green screen.
- Recommend this ships as a distinct, separately-credited "AI cutout" feature (Phase 2-3), not bundled for free alongside the FR-14 chroma keyer.

---

## 7. AI agent design

The agent should not "operate a UI" the way a human does (there's no reliable way for a model to reliably drive pixel-level mouse/keyboard control of a timeline app). Instead, expose editing operations as **callable tools/functions** with structured inputs — this is standard LLM tool-calling, and it's what makes the "AI controls a full editor" claim tractable.

Representative tool set (not exhaustive):

- `add_clip_to_timeline(clip_id, track, start_time, in_point, out_point)`
- `trim_clip(clip_instance_id, new_in, new_out)`
- `add_transition(between_clip_ids, type, duration)`
- `add_text_overlay(text, start_time, end_time, style_preset)`
- `add_caption_track(style_preset)` — generated from the transcript
- `apply_color_grade(clip_or_global, preset_or_params)`
- `add_audio_track(audio_id, start_time, volume_envelope)`
- `sync_cuts_to_beat(track, beat_grid_id)`
- `apply_preset(preset_id)` — a named Reels preset from the library
- `set_pacing_curve(curve_params)` — e.g. fast cuts in first N seconds
- `add_keyframe(clip_instance_id, property, time, value, easing)` — drives zoom/pan/rotate/opacity animation (FR-12)
- `track_subject(clip_instance_id, target_type)` — locks a zoom/crop target to a detected face or object across frames (FR-13)
- `apply_chroma_key(clip_instance_id, key_color, tolerance, edge_feather, spill_suppression)` (FR-14)
- `apply_ai_background_removal(clip_instance_id, background_source)` — segmentation-based cutout, costed separately (FR-15)
- `apply_speed_ramp(clip_instance_id, speed_curve)`
- `render_preview()` / `render_final(export_settings)`

The agent's job, given a prompt/preset/reference-profile and the structured footage metadata, is to plan a sequence of these tool calls that builds the EDL. This is the same architecture pattern used by ChatCut-style products, and it's why their output stays on an editable timeline rather than being a flattened video the user can't touch.

---

## 8. Reels-specific requirements

- **Aspect ratio & safe zones**: 9:16 output, with UI-safe zones respected for text/graphics (Instagram overlays its own UI elements on top of the video).
- **Duration**: presets should default to common high-performing Reels lengths (roughly 7-30s for hook-driven content, up to ~90s for narrative content) but shouldn't hard-cap below what the platform allows.
- **Pacing conventions**: fast cuts / a strong visual or verbal hook in the first 1-3 seconds is a near-universal Reels convention worth baking into default presets.
- **Caption styling**: word-by-word "karaoke" captions and bold pop-in text are current Reels-native conventions and should be first-class preset options, not an afterthought.
- **Trending-audio handling**: do not build a feature that scrapes/rehosts trending audio from Instagram — treat audio as either user-supplied, licensed stock, or (later) an official platform music API if one is available and licensed for your use case. This avoids a repeat of the copyright issue in Section 6.

---

## 9. Publishing to Instagram: real constraints (verified current, 2026)

If you want in-app "publish directly to Reels," plan around these actual platform requirements, not assumptions:

- Publishing requires an **Instagram Business account** connected to a **Facebook Page** — personal and (per some current guidance) Creator accounts are not eligible for API-based publishing.
- You need a registered Meta Developer App with the `instagram_business_basic` and `instagram_business_content_publish` permissions, approved through **Meta App Review** — budget 2-4 weeks per submission, including a screencast of the full flow.
- Publishing uses a **container model**: create a media container, poll its status until processing finishes, then publish — this is asynchronous, not a single API call, and your UI needs to reflect an in-progress state.
- Reels support up to roughly 90 seconds via the Graph API (with some inconsistency reported at 60s for certain accounts) and up to 15 minutes/100MB in some documented cases — validate current limits against Meta's live docs at build time, as these figures shift.
- Accounts are capped at **100 API-published posts per rolling 24-hour window** across all content types — irrelevant for individual creators, relevant if you're building for agencies managing many posts.

**Recommendation:** ship export-and-download in v1 (zero platform dependency, zero app-review lead time), add direct publishing in a later phase once you're through Meta's review process — don't let this gate your launch.

---

## 10. Team and skills required

| Role | Why it's needed |
|---|---|
| Media/video engineer (FFmpeg, compositing pipelines) | Owns the render engine — the part that turns an EDL into an actual video, reliably and fast. |
| ML/applied AI engineer | Owns footage understanding (ASR, scene/beat detection) and the agent's tool-calling design/prompting. |
| Backend/infra engineer | Owns the job queue, render worker scaling, storage, and project/EDL data model. |
| Frontend engineer (video-timeline UX) | Owns the manual timeline editor — this is a legitimately hard, under-appreciated UI problem (multi-track scrubbing, drag-trim, waveform display). |
| Product/design (short-form content background helpful) | Owns preset curation and keeping pace with Reels editing trends, which move fast. |
| Legal/compliance (part-time/consulting is fine at this stage) | Sign-off on the reference-video and trending-audio boundaries in Sections 6 and 8, and on Meta's app-review submission. |

This is roughly a 4-6 person team for a v1 that's genuinely usable, scaling up as you add the reference-replication and direct-publish phases.

---

## 11. Phased roadmap

| Phase | Scope | Why this order |
|---|---|---|
| **0 — Smart assist** | Auto-transcription, auto-captions, auto-highlight of best clips, apply-a-preset (no free-form prompting yet) | Fastest path to something demoable; validates the render pipeline and preset system without the hardest AI-agent work. |
| **1 — Prompt-driven auto-edit** | Full agent tool-calling loop building an EDL from a free-text prompt; manual timeline editor for review/adjustment | This is the core "AI controls the editor" value prop — get it working end-to-end on the agent architecture before adding more inputs to it. |
| **2 — Iterative refinement + full NLE parity** | Follow-up-note editing loop; fill out manual editing feature set (multi-track, keyframes, color, audio mixing) to genuine parity with a normal editor | Round out FR-7 so power users don't hit a wall when they drop into manual mode. |
| **3 — Reference-video replication** | Structural style extraction + application, within the legal boundary in Section 6 | Hardest and least-proven capability — deliberately sequenced last, and needs a legal sign-off before engineering starts. |
| **4 — Direct publishing + scale** | Instagram API integration (post-App-Review), cost/perf optimization of the render tier, expanded preset library | Depends on Meta's review lead time; run the App Review submission in parallel starting in Phase 2 so it's ready by launch. |

---

## 12. Open questions to resolve before locking scope

1. Who is the primary user for v1 — solo creators, or agencies/brand teams? (This changes how much "approve every step" friction is acceptable — see the earlier user-research plan.)
2. What's the acceptable cost-per-edit (compute + AI inference), and does the business model (credits, subscription) support it at the render volumes you expect?
3. For reference-video replication: is there a product/legal appetite for the structural-pattern-only approach in Section 6, or does the feature need to be scoped differently (e.g. "describe the style you want" instead of "paste a link")?
4. Do you need direct Instagram publishing at launch, or is export-and-manually-post acceptable for v1 (this alone could save 2-4+ weeks of Meta App Review lead time)?

---

*This SRD is a planning document, not a committed spec — treat Sections 6 and 9 in particular as needing a fresh check against Meta's and any reference-platform's current terms at the point you actually start building, since API rules and rate limits shift over time.*
