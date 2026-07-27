import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../config/index.js";
import { COMPOUND_AGENT_TOOLS } from "./compound-tools.js";
import { AGENT_TOOLS } from "./tools.js";

const ALL_TOOLS = [...AGENT_TOOLS, ...COMPOUND_AGENT_TOOLS];

export type AgentToolCall = { id: string; name: string; input: unknown };

export type AgentTurnResult = {
  toolCalls: AgentToolCall[];
  reasoningText: string | null;
  stopReason: string | null;
};

export type AgentMessage = { role: "user" | "assistant"; content: unknown };

/**
 * Interface-injected per TESTING.md Priority 3 ("mock Claude client injectable via interface",
 * mirroring Ode's AIClient pattern) — services/agent/loop.ts depends on this, not on the
 * Anthropic SDK directly, so the loop's control flow (validation, retry-on-invalid-call,
 * max-turns) can be tested without a live API key.
 */
export interface AgentClient {
  planTurn(systemPrompt: string, messages: AgentMessage[]): Promise<AgentTurnResult>;
}

export class AnthropicAgentClient implements AgentClient {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async planTurn(systemPrompt: string, messages: AgentMessage[]): Promise<AgentTurnResult> {
    const response = await this.client.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 4096,
      system: systemPrompt,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: messages as any,
      tools: ALL_TOOLS as Anthropic.Tool[],
    });

    const toolCalls: AgentToolCall[] = [];
    let reasoningText: string | null = null;

    for (const block of response.content) {
      if (block.type === "text") {
        reasoningText = reasoningText ? `${reasoningText}\n${block.text}` : block.text;
      } else if (block.type === "tool_use") {
        toolCalls.push({ id: block.id, name: block.name, input: block.input });
      }
    }

    return { toolCalls, reasoningText, stopReason: response.stop_reason };
  }
}

/**
 * Deterministic, zero-cost stand-in for local dev / tests (STUB_AGENT=true, same pattern as
 * Ode's STUB_AI_ANALYSIS — see ARCHITECTURE.md "Dev vs Prod"). Proves the loop's mechanics
 * (validation, EDL commit, operation logging, termination) without needing an Anthropic API key.
 * It is NOT a substitute for testing real prompt quality — it always does the same trivial
 * thing regardless of the user's prompt.
 */
export class StubAgentClient implements AgentClient {
  async planTurn(_systemPrompt: string, messages: AgentMessage[]): Promise<AgentTurnResult> {
    const turnNumber = messages.filter((m) => m.role === "user").length;

    if (turnNumber === 1) {
      return {
        reasoningText: "[stub agent] adding a text overlay to prove the tool-calling loop works end-to-end.",
        toolCalls: [
          {
            id: "stub-call-1",
            name: "add_text_overlay",
            input: {
              track_id: "caption-1",
              clip: {
                id: "stub-clip-1",
                media_id: null,
                in_point_sec: 0,
                out_point_sec: 2,
                start_time_sec: 0,
                effects: [],
                keyframes: [],
                text: { text: "stub agent edit", style_preset: "bold_pop_on" },
              },
            },
          },
        ],
        stopReason: "tool_use",
      };
    }

    return { reasoningText: "[stub agent] done.", toolCalls: [], stopReason: "end_turn" };
  }
}

export function createAgentClient(): AgentClient {
  if (config.stubAgent) return new StubAgentClient();
  if (!config.anthropicApiKey) {
    throw new Error("ANTHROPIC_API_KEY is required when STUB_AGENT is not true");
  }
  return new AnthropicAgentClient(config.anthropicApiKey);
}
