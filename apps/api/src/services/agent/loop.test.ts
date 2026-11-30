import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../db/pool.js";
import { createProjectWithDefaultTimeline, DEFAULT_CAPTION_TRACK_ID, DEFAULT_VIDEO_TRACK_ID } from "../projects/create.js";
import type { AgentClient, AgentMessage, AgentTurnResult } from "./client.js";
import { InsufficientCreditsError, MAX_AGENT_TURNS, runAgentEdit } from "./loop.js";

// Integration test — requires a real Postgres reachable at DATABASE_URL, migrated (per
// TESTING.md, never mocked). Uses a mock AgentClient (TESTING.md Priority 3's "mock Claude
// client injectable via interface") so the loop's control flow is tested without needing a
// live Anthropic API key or spending real tokens.

async function seedUser(creditsBalance: number): Promise<string> {
  const { rows } = await pool.query(
    "INSERT INTO users (email, password_hash, credits_balance) VALUES ($1, 'test', $2) RETURNING id",
    [`${randomUUID()}@test.local`, creditsBalance],
  );
  return rows[0].id;
}

function textOverlayCall(id: string, text: string) {
  return {
    id,
    name: "add_text_overlay",
    input: {
      track_id: DEFAULT_CAPTION_TRACK_ID,
      clip: {
        id: `clip-${id}`,
        media_id: null,
        in_point_sec: 0,
        out_point_sec: 1,
        start_time_sec: 0,
        effects: [],
        keyframes: [],
        text: { text, style_preset: "bold_pop_on" },
      },
    },
  };
}

/** Scripted mock: returns a fixed sequence of turns, one per call to planTurn. */
class ScriptedAgentClient implements AgentClient {
  private turnIndex = 0;
  constructor(private script: AgentTurnResult[]) {}

  async planTurn(_systemPrompt: string, _messages: AgentMessage[]): Promise<AgentTurnResult> {
    const result = this.script[this.turnIndex] ?? { toolCalls: [], reasoningText: null, stopReason: "end_turn" };
    this.turnIndex++;
    return result;
  }
}

/** Mock that never stops calling tools — used to prove the max-turns guard actually bites. */
class InfiniteAgentClient implements AgentClient {
  private n = 0;
  async planTurn(): Promise<AgentTurnResult> {
    this.n++;
    return { toolCalls: [textOverlayCall(`call-${this.n}`, `turn ${this.n}`)], reasoningText: `turn ${this.n}`, stopReason: "tool_use" };
  }
}

/** Runs a fixed script but also records the initial user-prompt text it was called with each turn. */
class RecordingAgentClient implements AgentClient {
  turnIndex = 0;
  seenPrompts: string[] = [];
  constructor(private script: AgentTurnResult[]) {}

  async planTurn(_systemPrompt: string, messages: AgentMessage[]): Promise<AgentTurnResult> {
    if (this.turnIndex === 0) {
      const first = messages[0]?.content as Array<{ type: string; text: string }>;
      this.seenPrompts.push(first[0]?.text ?? "");
    }
    const result = this.script[this.turnIndex] ?? { toolCalls: [], reasoningText: null, stopReason: "end_turn" };
    this.turnIndex++;
    return result;
  }
}

describe("runAgentEdit", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("applies a valid tool call through the same performOperation path manual edits use (ADR-010)", async () => {
    const userId = await seedUser(100);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test");

    const script: AgentTurnResult[] = [
      { toolCalls: [textOverlayCall("call-1", "hello from the agent")], reasoningText: "adding a hook line", stopReason: "tool_use" },
      { toolCalls: [], reasoningText: "done", stopReason: "end_turn" },
    ];

    const result = await runAgentEdit({
      projectId: project.id,
      userId,
      prompt: "add a caption",
      client: new ScriptedAgentClient(script),
    });

    expect(result.operations).toHaveLength(1);
    expect(result.operations[0].tool).toBe("add_text_overlay");
    expect(result.summary).toBe("done");

    const captionTrack = result.edl.tracks.find((t) => t.id === DEFAULT_CAPTION_TRACK_ID);
    expect(captionTrack?.clips).toHaveLength(1);

    const ops = await pool.query("SELECT actor, tool, reasoning FROM edl_operations WHERE project_id = $1 ORDER BY created_at", [
      project.id,
    ]);
    const agentOps = ops.rows.filter((r) => r.actor === "agent");
    expect(agentOps).toHaveLength(1);
    expect(agentOps[0].reasoning).toBe("adding a hook line"); // NFR-3 transparency
  });

  it("rejects an invalid tool call back to the model as a tool_result, never applying it (ARCHITECTURE.md EDL section)", async () => {
    const userId = await seedUser(100);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-invalid");

    const script: AgentTurnResult[] = [
      {
        toolCalls: [{ id: "bad-1", name: "trim_clip", input: { clip_id: "nonexistent" } }], // missing new_in/new_out
        reasoningText: "trying an incomplete trim",
        stopReason: "tool_use",
      },
      { toolCalls: [], reasoningText: "giving up", stopReason: "end_turn" },
    ];

    const result = await runAgentEdit({
      projectId: project.id,
      userId,
      prompt: "trim something",
      client: new ScriptedAgentClient(script),
    });

    expect(result.operations).toHaveLength(0); // never applied
    const versions = await pool.query("SELECT id FROM edl_versions WHERE project_id = $1", [project.id]);
    expect(versions.rows).toHaveLength(1); // only the init_project version — no corrupt/partial commit
  });

  it("stops at MAX_AGENT_TURNS against a client that never stops requesting tool calls", async () => {
    const userId = await seedUser(1000);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-maxturns");

    const result = await runAgentEdit({
      projectId: project.id,
      userId,
      prompt: "keep going forever",
      client: new InfiniteAgentClient(),
    });

    expect(result.operations).toHaveLength(MAX_AGENT_TURNS);

    const { rows } = await pool.query("SELECT credits_balance FROM users WHERE id = $1", [userId]);
    expect(rows[0].credits_balance).toBe(1000 - MAX_AGENT_TURNS); // 1 credit/turn, exactly MAX_AGENT_TURNS turns
  });

  it("surfaces prior operation reasoning in a follow-up turn's prompt (FR-11 incremental refinement)", async () => {
    const userId = await seedUser(100);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-followup");

    const firstEditScript: AgentTurnResult[] = [
      { toolCalls: [textOverlayCall("call-1", "hook line")], reasoningText: "adding a punchy hook for the intro", stopReason: "tool_use" },
      { toolCalls: [], reasoningText: "done", stopReason: "end_turn" },
    ];
    await runAgentEdit({
      projectId: project.id,
      userId,
      prompt: "add a hook caption",
      client: new ScriptedAgentClient(firstEditScript),
    });

    const followUp = new RecordingAgentClient([{ toolCalls: [], reasoningText: "no change needed", stopReason: "end_turn" }]);
    await runAgentEdit({ projectId: project.id, userId, prompt: "make the intro faster", client: followUp });

    expect(followUp.seenPrompts[0]).toContain("adding a punchy hook for the intro");
    expect(followUp.seenPrompts[0]).toContain("add_text_overlay");
  });

  it("surfaces a ready reference profile's structural pattern in the prompt (Phase 3)", async () => {
    const userId = await seedUser(100);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-reference");

    const { rows } = await pool.query(
      `INSERT INTO reference_profiles (project_id, source_url, platform, status, structural_profile)
       VALUES ($1, 'https://instagram.com/reel/x', 'stub', 'ready', $2)
       RETURNING id`,
      [project.id, JSON.stringify({ duration_sec: 4, cut_timing_offsets_sec: [2.0], pacing_curve: [], transitions: [], beat_grid: null, text_overlay_timing_pattern: null })],
    );
    const referenceProfileId = rows[0].id;

    const client = new RecordingAgentClient([{ toolCalls: [], reasoningText: "no change needed", stopReason: "end_turn" }]);
    await runAgentEdit({ projectId: project.id, userId, prompt: "match this reference's pacing", client, referenceProfileId });

    expect(client.seenPrompts[0]).toContain("Reference structural profile");
    expect(client.seenPrompts[0]).toContain("cut_timing_offsets_sec");
  });

  it("ignores a reference profile that isn't ready yet (still analyzing)", async () => {
    const userId = await seedUser(100);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-reference-pending");

    const { rows } = await pool.query(
      `INSERT INTO reference_profiles (project_id, source_url, status) VALUES ($1, 'https://instagram.com/reel/y', 'pending') RETURNING id`,
      [project.id],
    );
    const referenceProfileId = rows[0].id;

    const client = new RecordingAgentClient([{ toolCalls: [], reasoningText: "done", stopReason: "end_turn" }]);
    await runAgentEdit({ projectId: project.id, userId, prompt: "match this reference", client, referenceProfileId });

    expect(client.seenPrompts[0]).not.toContain("Reference structural profile");
  });

  it("checks and debits credit before calling the model, rejecting before any tool call on insufficient balance", async () => {
    const userId = await seedUser(0);
    const project = await createProjectWithDefaultTimeline(userId, "agent-test-no-credits");

    await expect(
      runAgentEdit({ projectId: project.id, userId, prompt: "anything", client: new InfiniteAgentClient() }),
    ).rejects.toBeInstanceOf(InsufficientCreditsError);

    const versions = await pool.query("SELECT id FROM edl_versions WHERE project_id = $1", [project.id]);
    expect(versions.rows).toHaveLength(1); // only init_project — the loop never got to apply anything
  });

  // ADR-027 addendum: alignment.issues and verification.score used to be dead/near-constant —
  // these prove the real, mechanically-computed replacements.
  describe("stages.alignment and stages.verification (ADR-027 addendum)", () => {
    function addClipCall(id: string, clipId: string) {
      return {
        id,
        name: "add_clip_to_timeline",
        input: {
          track_id: DEFAULT_VIDEO_TRACK_ID,
          clip: { id: clipId, media_id: "media-x", in_point_sec: 0, out_point_sec: 1, start_time_sec: 0, effects: [], keyframes: [] },
        },
      };
    }
    function removeClipCall(id: string, clipId: string) {
      return { id, name: "remove_clip", input: { clip_id: clipId } };
    }

    it("flags destructive scope creep when a run wipes out a track that had real content", async () => {
      const userId = await seedUser(100);
      const project = await createProjectWithDefaultTimeline(userId, "agent-test-destructive");

      // First run: populate the video track with 3 real clips.
      await runAgentEdit({
        projectId: project.id,
        userId,
        prompt: "add three clips",
        client: new ScriptedAgentClient([
          {
            toolCalls: [addClipCall("a1", "clip-a"), addClipCall("a2", "clip-b"), addClipCall("a3", "clip-c")],
            reasoningText: "building out the timeline",
            stopReason: "tool_use",
          },
          { toolCalls: [], reasoningText: "done", stopReason: "end_turn" },
        ]),
      });

      // Second run: remove all three in one turn.
      const result = await runAgentEdit({
        projectId: project.id,
        userId,
        prompt: "remove everything",
        client: new ScriptedAgentClient([
          {
            toolCalls: [removeClipCall("r1", "clip-a"), removeClipCall("r2", "clip-b"), removeClipCall("r3", "clip-c")],
            reasoningText: "clearing the timeline",
            stopReason: "tool_use",
          },
          { toolCalls: [], reasoningText: "done", stopReason: "end_turn" },
        ]),
      });

      expect(result.stages.alignment.safeToExecute).toBe(false);
      expect(result.stages.alignment.issues.some((i) => i.includes(DEFAULT_VIDEO_TRACK_ID))).toBe(true);
    });

    it("flags repeated rejected tool calls and lowers the verification score accordingly", async () => {
      const userId = await seedUser(100);
      const project = await createProjectWithDefaultTimeline(userId, "agent-test-rejected");

      const badTrim = { id: "bad", name: "trim_clip", input: { clip_id: "does-not-exist", new_in: 0, new_out: 1 } };
      const result = await runAgentEdit({
        projectId: project.id,
        userId,
        prompt: "trim something that doesn't exist",
        client: new ScriptedAgentClient([
          { toolCalls: [{ ...badTrim, id: "bad-1" }, { ...badTrim, id: "bad-2" }, { ...badTrim, id: "bad-3" }], reasoningText: "trying", stopReason: "tool_use" },
          { toolCalls: [], reasoningText: "giving up", stopReason: "end_turn" },
        ]),
      });

      expect(result.stages.alignment.issues.some((i) => i.includes("3 tool call"))).toBe(true);
      expect(result.stages.alignment.safeToExecute).toBe(false);
      expect(result.stages.verification.score).toBe(0); // 0 applied / 3 attempted
      expect(result.stages.verification.approved).toBe(false);
    });

    it("reports a clean, fully successful run as safe and fully verified", async () => {
      const userId = await seedUser(100);
      const project = await createProjectWithDefaultTimeline(userId, "agent-test-clean");

      const result = await runAgentEdit({
        projectId: project.id,
        userId,
        prompt: "add a caption",
        client: new ScriptedAgentClient([
          { toolCalls: [textOverlayCall("call-1", "hello")], reasoningText: "adding a hook", stopReason: "tool_use" },
          { toolCalls: [], reasoningText: "done", stopReason: "end_turn" },
        ]),
      });

      expect(result.stages.alignment.issues).toEqual([]);
      expect(result.stages.alignment.safeToExecute).toBe(true);
      expect(result.stages.verification.score).toBe(100);
      expect(result.stages.verification.approved).toBe(true);
    });

    it("flags exhausting the turn budget without the model ever indicating it was done", async () => {
      const userId = await seedUser(1000);
      const project = await createProjectWithDefaultTimeline(userId, "agent-test-maxturns-alignment");

      const result = await runAgentEdit({
        projectId: project.id,
        userId,
        prompt: "keep going forever",
        client: new InfiniteAgentClient(),
      });

      expect(result.summary).toBeNull();
      expect(result.stages.alignment.issues.some((i) => i.includes("turn budget"))).toBe(true);
      expect(result.stages.alignment.safeToExecute).toBe(false);
    });
  });
});
