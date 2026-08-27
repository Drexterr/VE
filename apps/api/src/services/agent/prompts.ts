import type { EDL } from "@reels/edl-schema";
import type { OperationLogEntry } from "../../repositories/edl.js";
import type { MediaAnalysisRow } from "../../repositories/media_analysis.js";
import type { MediaRow } from "../../repositories/media.js";

/**
 * All agent prompt strings live in this one file (mirrors Ode's prompts.go convention — see
 * that project's ADR-003 for the reasoning: prompts are the product, scattering them across
 * files makes them impossible to audit or iterate on as a unit).
 */

export function buildSystemPrompt(): string {
  return [
    "You are an AI video editing agent for a short-form (Instagram Reels) editor.",
    "You do not render pixels yourself. You only ever call the provided tools, each of which is",
    "a validated mutation of the project's Edit Decision List (EDL) — a structured timeline",
    "document. This is the only way edits happen; there is no other output format.",
    "",
    "Before each tool call (or batch of tool calls in a turn), briefly explain your reasoning in",
    "plain text — why this cut, why this timing, why this effect. That reasoning is stored and",
    "shown to the user so they can see why you made each edit. Never make a tool call without",
    "some explanation of why.",
    "",
    "Clip IDs you invent for new clips should be short, unique, descriptive strings (e.g.",
    "'hook-1', 'b-roll-2') — not random UUIDs; the user may see them in the manual timeline UI.",
    "",
    "When you are satisfied the timeline fulfills the user's request, stop calling tools and",
    "briefly summarize what you did in plain text.",
    "",
    "This may be a follow-up request on a project you (or the user, manually) already edited —",
    "check 'Recent edit history' below before rebuilding anything from scratch. If the user says",
    "something like 'make the intro faster' or 'swap the music', find the relevant existing",
    "clip(s) from that history and the current EDL and issue incremental tool calls against them",
    "(trim_clip, move_clip, apply_speed_ramp, remove_clip + add_clip_to_timeline, etc.) instead of",
    "re-building the whole timeline.",
    "",
    "If a 'Reference structural profile' is provided below (Phase 3), it describes the *pattern*",
    "of a reference video someone liked — cut timing, pacing, transitions — never its actual",
    "content (this system never downloads or stores that video). Use it as a structural brief:",
    "apply a similar cut rhythm and pacing to the user's OWN footage and audio, using the exact",
    "same tools you'd use for any other request (trim_clip, move_clip, add_transition, etc.).",
    "There is no dedicated 'apply reference' tool — you make the same kind of judgment calls you",
    "always do, just informed by this extra structural context.",
  ].join("\n");
}

export function buildUserPrompt(params: {
  prompt: string;
  media: MediaRow[];
  analysisByMediaId: Map<string, MediaAnalysisRow>;
  currentEDL: EDL;
  recentOperations?: OperationLogEntry[];
  referenceProfile?: unknown;
}): string {
  const mediaSummaries = params.media.map((m) => {
    const analysis = params.analysisByMediaId.get(m.id);
    const transcript = (analysis?.transcript as Array<{ word: string }> | null) ?? [];
    const scenes = (analysis?.scenes as Array<{ start_sec: number; end_sec: number }> | null) ?? [];
    const beats = analysis?.beats as { tempo_bpm: number; beat_times_sec: number[] } | null;
    const faces = (analysis?.faces as Array<{ track_id: string }> | null) ?? [];
    // Real per-scene classification (talking_head/action/b_roll/static — see services/ml's
    // vision_tags.py) as of ADR-020; previously every clip's `tags` field said "b_roll" for its
    // whole duration and, worse, wasn't even read here — the agent had no visual-content signal
    // at all beyond scene boundaries and a transcript.
    const tags = (analysis?.tags as Array<{ start_sec: number; end_sec: number; tag: string }> | null) ?? [];
    const transcriptText = transcript.map((w) => w.word).join(" ");
    return [
      `media_id: ${m.id}`,
      `duration_sec: ${m.duration_sec ?? "unknown"}`,
      `scenes: ${JSON.stringify(scenes)}`,
      tags.length > 0
        ? `visual content per scene: ${tags.map((t) => `[${t.start_sec}-${t.end_sec}s: ${t.tag}]`).join(", ")}`
        : "visual content per scene: not yet classified",
      `transcript: ${transcriptText || "(no speech detected)"}`,
      beats
        ? `beat grid: ~${Math.round(beats.tempo_bpm)} BPM, ${beats.beat_times_sec.length} beats detected — sync_cuts_to_beat can use this media_id`
        : "beat grid: none detected (or no audio) — sync_cuts_to_beat is not usable for this media",
      faces.length > 0
        ? `detected face tracks: ${faces.map((f) => f.track_id).join(", ")} — track_subject can lock a clip's zoom to one of these`
        : "detected face tracks: none",
    ].join("\n");
  });

  const history = params.recentOperations ?? [];
  // Oldest-first for readability — the repository fetches newest-first so the LIMIT catches the
  // most *recent* history, but a human (and the model) reads a timeline of "what happened" better
  // in chronological order.
  const historyLines = [...history]
    .reverse()
    .map((op) => `[${op.actor}] ${op.tool}(${JSON.stringify(op.args)})${op.reasoning ? ` — ${op.reasoning}` : ""}`);

  const lines = [
    `User request: ${params.prompt}`,
    "",
    "Available source media (this project's uploaded, analyzed footage):",
    mediaSummaries.join("\n---\n") || "(no media uploaded yet)",
    "",
    "Recent edit history for this project, oldest first (empty if this is the first edit — use",
    "this to understand what already exists on the timeline and why, for follow-up requests):",
    historyLines.join("\n") || "(no prior edits)",
  ];

  if (params.referenceProfile) {
    lines.push(
      "",
      "Reference structural profile (Phase 3 — pattern only, see system prompt; this is NOT the",
      "reference video's content, just cut timing/pacing/transition metadata extracted from it):",
      JSON.stringify(params.referenceProfile),
    );
  }

  lines.push("", "Current EDL state (empty tracks if this is the first edit):", JSON.stringify(params.currentEDL));
  return lines.join("\n");
}
