import { Agent, type AgentEvent, type AgentOptions } from "../src/agent.ts";
import { MockLLM } from "../src/llm/mock.ts";
import { ConversationMemory } from "../src/memory.ts";
import { noteTools, statelessTools } from "../src/tools/index.ts";
import { LOCAL_IDENTITY, type LLM, type LlmResponse, type Tool, type ToolContext } from "../src/types.ts";

export const ctx: ToolContext = { identity: LOCAL_IDENTITY };

export function makeAgent(extra: Partial<AgentOptions> = {}) {
  const memory = new ConversationMemory();
  const events: AgentEvent[] = [];
  const agent = new Agent({
    llm: new MockLLM(),
    tools: [...statelessTools, ...noteTools(memory)],
    memory,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { agent, memory, events };
}

export const say = (text: string): LlmResponse => ({ content: [{ type: "text", text }], stopReason: "end_turn" });
export const toolUse = (name: string, input: Record<string, unknown>, id = "t1"): LlmResponse => ({
  content: [{ type: "tool_use", id, name, input }],
  stopReason: "tool_use",
});

/** A model that plays back a fixed list of responses. */
export function scripted(responses: LlmResponse[]): LLM {
  return { complete: async () => responses.shift() ?? say("(script finished)") };
}

export function customTool(name: string, run: Tool["run"], extra: Partial<Tool> = {}): Tool {
  return {
    name,
    description: name,
    inputSchema: { type: "object", properties: { value: { type: "string" } }, additionalProperties: false },
    run,
    ...extra,
  };
}

/** mulberry32: a tiny seeded random generator so fuzz failures can be reproduced. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
