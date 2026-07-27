import type { EDL } from "@reels/edl-schema";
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
  ].join("\n");
}

export function buildUserPrompt(params: {
  prompt: string;
  media: MediaRow[];
  analysisByMediaId: Map<string, MediaAnalysisRow>;
  currentEDL: EDL;
}): string {
  const mediaSummaries = params.media.map((m) => {
    const analysis = params.analysisByMediaId.get(m.id);
    const transcript = (analysis?.transcript as Array<{ word: string }> | null) ?? [];
    const scenes = (analysis?.scenes as Array<{ start_sec: number; end_sec: number }> | null) ?? [];
    const transcriptText = transcript.map((w) => w.word).join(" ");
    return [
      `media_id: ${m.id}`,
      `duration_sec: ${m.duration_sec ?? "unknown"}`,
      `scenes: ${JSON.stringify(scenes)}`,
      `transcript: ${transcriptText || "(no speech detected)"}`,
    ].join("\n");
  });

  return [
    `User request: ${params.prompt}`,
    "",
    "Available source media (this project's uploaded, analyzed footage):",
    mediaSummaries.join("\n---\n") || "(no media uploaded yet)",
    "",
    "Current EDL state (empty tracks if this is the first edit):",
    JSON.stringify(params.currentEDL),
  ].join("\n");
}
