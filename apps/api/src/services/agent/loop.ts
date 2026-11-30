import { emptyEDL, type EDL } from "@reels/edl-schema";
import { pool } from "../../db/pool.js";
import { getCurrentEDL, listRecentOperations } from "../../repositories/edl.js";
import { listMediaForProject } from "../../repositories/media.js";
import { getMediaAnalysis, type MediaAnalysisRow } from "../../repositories/media_analysis.js";
import { getReferenceProfile } from "../../repositories/reference_profiles.js";
import { performOperation } from "../edl/mutate.js";
import { AGENT_TURN_COST_CREDITS, debitCredits, InsufficientCreditsError } from "../credits.js";
import { createAgentClient, type AgentClient, type AgentMessage } from "./client.js";
import { expandCompoundTool, isCompoundTool } from "./compound-tools.js";
import { requestAiCutout } from "../ai-cutout/request.js";
import { buildSystemPrompt, buildUserPrompt } from "./prompts.js";
import { toRawOperation } from "./tools.js";

export { InsufficientCreditsError };

// Loop termination guard (TESTING.md's TestAgent_MaxTurns_Enforced) — a runaway tool-call loop
// must not burn unbounded credits. Each turn debits AGENT_TURN_COST_CREDITS regardless of how
// many tool calls it makes, so this also bounds worst-case cost per edit request.
export const MAX_AGENT_TURNS = 8;

// FR-11: how far back the follow-up refinement loop looks for "what happened and why" context.
// Bounded so a long-lived project's prompt doesn't grow unbounded turn over turn.
const RECENT_OPERATIONS_HISTORY_LIMIT = 20;

export type AppliedOperation = { tool: string; args: unknown; reasoning: string | null };

/**
 * ADR-027, corrected: an earlier version of this type's fields were never actually populated —
 * `alignment.issues` was declared but nothing ever pushed to it, so `safeToExecute` was always
 * `true` regardless of what the run actually did, and `verification.score` was a near-constant
 * that never inspected what got built. Every field below is now a real, mechanically-computed
 * signal derived from what this run actually did — NOT semantic verification against the user's
 * original prompt (that needs a render + vision-capable check against actual pixels, a real
 * B2-scope lift per MCP_AND_AGENT_PLAN.md, not built here) and NOT a second model call reviewing
 * its own plan before executing (also B2 — a genuine pre-execution gate needs the model to
 * commit to a full plan before any tool call, which the Claude Messages API doesn't give you for
 * free within one turn). This is the honest B1 tier: cheap, real, mechanical checks over the
 * operations actually attempted, computed with zero extra model calls.
 */
export type AgentPlanningStage = {
  research: {
    mediaCount: number;
    hasSpeech: boolean;
    hasBeats: boolean;
    detectedFaces: number;
    summary: string;
  };
  plan: Array<{ step: number; action: string; rationale: string }>;
  alignment: {
    /** Real, mechanically-detected concerns — destructive scope creep, repeated invalid tool
     * calls, or exhausting the turn budget without the model indicating it was done. Not an
     * LLM-graded safety review. */
    issues: string[];
    safeToExecute: boolean;
  };
  execution: {
    appliedCount: number;
  };
  verification: {
    /** Structural success rate: what fraction of attempted operations actually validated and
     * applied (100 - rejection rate), not a semantic check that the result matches what the
     * user asked for. */
    score: number;
    issues: string[];
    approved: boolean;
  };
};

export type AgentEditResult = {
  edl: EDL;
  edlVersionId: string | null;
  operations: AppliedOperation[];
  summary: string | null;
  stages: AgentPlanningStage;
};

/**
 * The agent tool-calling loop (ARCHITECTURE.md "Agent Tool-Calling Loop"): given a free-text
 * prompt, the project's analyzed media, and its current EDL, repeatedly asks the model to call
 * tools until it stops. Every accepted tool call goes through performOperation — the exact same
 * validated mutation path manual timeline edits use (ADR-010) — so an agent edit is
 * indistinguishable, structurally, from a human one. Runs synchronously in the request handler,
 * not queued (see ARCHITECTURE.md's reasoning: the user is watching, queue latency would make
 * a chat-style interaction feel broken).
 */
export async function runAgentEdit(params: {
  projectId: string;
  userId: string;
  prompt: string;
  client?: AgentClient;
  /** Phase 3 (ADR-002): a structural brief only — the agent still edits via the ordinary tool
   * set (ROADMAP.md's Phase 3 exit criteria), never a special "replicate reference" tool. */
  referenceProfileId?: string;
}): Promise<AgentEditResult> {
  const agentClient = params.client ?? createAgentClient();

  const media = (await listMediaForProject(params.projectId)).filter((m) => m.status === "ready");
  const analysisByMediaId = new Map<string, MediaAnalysisRow>();
  for (const m of media) {
    const analysis = await getMediaAnalysis(m.id);
    if (analysis) analysisByMediaId.set(m.id, analysis);
  }

  const current = await getCurrentEDL(params.projectId);
  let edl: EDL = current?.edl ?? emptyEDL();
  let edlVersionId: string | null = current?.id ?? null;
  const recentOperations = await listRecentOperations(params.projectId, RECENT_OPERATIONS_HISTORY_LIMIT);

  const referenceProfile = params.referenceProfileId ? await getReferenceProfile(params.referenceProfileId) : null;
  if (params.referenceProfileId && referenceProfile?.project_id !== params.projectId) {
    // Scoped the same way getEDLVersionForProject scopes version ids — one project's reference
    // profile id can't be used to peek into another project's analysis.
    throw new Error(`reference profile not found for this project: ${params.referenceProfileId}`);
  }

  const systemPrompt = buildSystemPrompt();
  const userPromptText = buildUserPrompt({
    prompt: params.prompt,
    media,
    analysisByMediaId,
    currentEDL: edl,
    recentOperations,
    referenceProfile: referenceProfile?.status === "ready" ? referenceProfile.structural_profile : null,
  });

  const hasSpeech = Array.from(analysisByMediaId.values()).some((a) => {
    const t = (a?.transcript as Array<{ word: string }> | null) ?? [];
    return t.length > 0;
  });
  const hasBeats = Array.from(analysisByMediaId.values()).some((a) => !!a?.beats);
  const detectedFaces = Array.from(analysisByMediaId.values()).reduce((sum, a) => {
    const f = (a?.faces as Array<{ track_id: string }> | null) ?? [];
    return sum + f.length;
  }, 0);

  const planSteps: Array<{ step: number; action: string; rationale: string }> = [];
  const alignmentIssues: string[] = [];
  const verificationIssues: string[] = [];
  let rejectedCallCount = 0;
  let removedClipCount = 0;

  // Alignment's destructive-scope-creep check needs a "before" snapshot — computed here, once,
  // rather than re-deriving it from edl_operations after the fact.
  const originalTotalClips = edl.tracks.reduce((sum, t) => sum + t.clips.length, 0);
  const originalClipCountByTrack = new Map(edl.tracks.map((t) => [t.id, t.clips.length]));

  const messages: AgentMessage[] = [{ role: "user", content: [{ type: "text", text: userPromptText }] }];
  const appliedOperations: AppliedOperation[] = [];
  let finalSummary: string | null = null;

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
    await debitAgentTurn(params.userId);

    const result = await agentClient.planTurn(systemPrompt, messages);

    if (result.toolCalls.length === 0) {
      finalSummary = result.reasoningText;
      break;
    }

    messages.push({
      role: "assistant",
      content: [
        ...(result.reasoningText ? [{ type: "text", text: result.reasoningText }] : []),
        ...result.toolCalls.map((tc) => ({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input })),
      ],
    });

    const toolResults: unknown[] = [];
    for (const call of result.toolCalls) {
      planSteps.push({
        step: planSteps.length + 1,
        action: call.name,
        rationale: result.reasoningText ?? "None",
      });

      try {
        if (isCompoundTool(call.name)) {
          // A compound tool (ADR-014's addendum: add_caption_track, sync_cuts_to_beat) expands
          // into N primitive operations, each already committed through performOperation by the
          // time expandCompoundTool returns — same validated path, same per-operation logging.
          const expanded = await expandCompoundTool(params.projectId, call.name, call.input, result.reasoningText ?? undefined);
          for (const applied of expanded) {
            edl = applied.edl;
            edlVersionId = applied.edlVersionId;
          }
          appliedOperations.push({ tool: call.name, args: call.input, reasoning: result.reasoningText });
          toolResults.push({ type: "tool_result", tool_use_id: call.id, content: `applied (${expanded.length} clip(s))` });
        } else if (call.name === "apply_ai_background_removal") {
          // ADR-009: this one operation has paid, async side effects (credit debit + a queued
          // ML matting job) a plain performOperation call doesn't have — requestAiCutout wraps
          // performOperation with those, rather than duplicating the mutation logic here.
          const input = call.input as { clip_id?: string; settings?: unknown };
          const result_ = await requestAiCutout({
            projectId: params.projectId,
            clipId: input.clip_id ?? "",
            settings: input.settings,
            actor: "agent",
            reasoning: result.reasoningText ?? undefined,
          });
          edl = result_.edl;
          edlVersionId = result_.edlVersionId;
          appliedOperations.push({ tool: call.name, args: call.input, reasoning: result.reasoningText });
          toolResults.push({
            type: "tool_result",
            tool_use_id: call.id,
            content: `applied — AI cutout queued (cutout_id: ${result_.cutout.id}, matting runs async)`,
          });
        } else {
          const applied = await performOperation({
            projectId: params.projectId,
            actor: "agent",
            rawOperation: toRawOperation(call.name, call.input),
            reasoning: result.reasoningText ?? undefined,
          });
          edl = applied.edl;
          edlVersionId = applied.edlVersionId;
          if (call.name === "remove_clip") removedClipCount++;
          appliedOperations.push({ tool: call.name, args: call.input, reasoning: result.reasoningText });
          toolResults.push({ type: "tool_result", tool_use_id: call.id, content: "applied" });
        }
      } catch (err) {
        // Rejected back to the model, never partially applied (ARCHITECTURE.md's EDL section) —
        // the model sees exactly why and can retry with a corrected call next turn.
        const message = err instanceof Error ? err.message : String(err);
        rejectedCallCount++;
        verificationIssues.push(`Tool ${call.name} rejected: ${message}`);
        toolResults.push({ type: "tool_result", tool_use_id: call.id, content: `rejected: ${message}`, is_error: true });
      }
    }
    messages.push({ role: "user", content: toolResults });
  }

  // Destructive-scope-creep: did this run wipe out a track (or most of the timeline) that had
  // real content before it started? A model correctly handling "remove the boring middle part"
  // looks identical, in isolation, to one that misunderstood "trim this down" as "delete
  // everything" — the only mechanical signal available without re-reading the prompt is how much
  // of what existed before is gone now, so that's what this checks. Only fires when removals
  // actually happened; a project that started empty or a run that never called remove_clip can't
  // trip it.
  const finalClipCountByTrack = new Map(edl.tracks.map((t) => [t.id, t.clips.length]));
  if (removedClipCount > 0) {
    for (const [trackId, before] of originalClipCountByTrack) {
      const after = finalClipCountByTrack.get(trackId) ?? 0;
      if (before > 1 && after === 0) {
        alignmentIssues.push(`Track ${trackId} had ${before} clip(s) before this edit and now has none.`);
      }
    }
    const finalTotalClips = edl.tracks.reduce((sum, t) => sum + t.clips.length, 0);
    if (originalTotalClips > 0 && finalTotalClips <= originalTotalClips * 0.5) {
      alignmentIssues.push(
        `More than half the timeline's clips were removed (${originalTotalClips} → ${finalTotalClips}) — confirm this matches what was asked, not a broader cut than intended.`,
      );
    }
  }
  if (rejectedCallCount >= 3) {
    alignmentIssues.push(`${rejectedCallCount} tool call(s) were rejected as invalid — the agent may be confused or attempting unsupported edits.`);
  }
  if (finalSummary === null) {
    // The for-loop ran out its full MAX_AGENT_TURNS budget without the model ever returning
    // zero tool calls (the only way finalSummary gets set) — it never indicated it was done.
    alignmentIssues.push(`Hit the ${MAX_AGENT_TURNS}-turn budget without the agent indicating it was finished.`);
  }

  // Structural success rate: what fraction of attempted operations actually validated and
  // applied. Real and computed from this run's own data, but NOT semantic verification that the
  // result matches the user's request — see AgentPlanningStage's doc comment.
  const totalAttempted = appliedOperations.length + rejectedCallCount;
  const successRate = totalAttempted > 0 ? Math.round((appliedOperations.length / totalAttempted) * 100) : finalSummary !== null ? 100 : 0;

  const stages: AgentPlanningStage = {
    research: {
      mediaCount: media.length,
      hasSpeech,
      hasBeats,
      detectedFaces,
      summary: `${media.length} ready media item(s); speech: ${hasSpeech ? "yes" : "no"}; beats: ${hasBeats ? "yes" : "no"}; faces: ${detectedFaces}`,
    },
    plan: planSteps,
    alignment: {
      issues: alignmentIssues,
      safeToExecute: alignmentIssues.length === 0,
    },
    execution: {
      appliedCount: appliedOperations.length,
    },
    verification: {
      score: successRate,
      issues: verificationIssues,
      approved: successRate >= 70,
    },
  };

  return { edl, edlVersionId, operations: appliedOperations, summary: finalSummary, stages };
}

async function debitAgentTurn(userId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await debitCredits(client, userId, AGENT_TURN_COST_CREDITS, "agent_turn");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
