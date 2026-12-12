import type { ContentBlock, LLM, LlmRequest, LlmResponse } from "../types.ts";

/**
 * Deterministic offline "model" for demos, tests and the evaluation harness. It maps a few
 * phrases to tool calls so the full agent loop runs without an API key.
 */
export class MockLLM implements LLM {
  readonly model = "mock";
  private counter = 0;

  async complete(request: LlmRequest): Promise<LlmResponse> {
    request.signal?.throwIfAborted();
    const response = this.decide(request);
    const chars = JSON.stringify(request.messages).length;
    const out = JSON.stringify(response.content).length;
    return { ...response, usage: { inputTokens: Math.ceil(chars / 4), outputTokens: Math.ceil(out / 4) } };
  }

  async stream(request: LlmRequest, onText: (chunk: string) => void): Promise<LlmResponse> {
    const response = await this.complete(request);
    for (const block of response.content) {
      if (block.type !== "text") continue;
      for (const word of block.text.split(/(?<=\s)/)) onText(word);
    }
    return response;
  }

  private decide(request: LlmRequest): LlmResponse {
    const last = request.messages.at(-1);
    if (!last) return text("Hello! Ask me to calculate something, tell the time, or remember a fact.");

    const results = last.content.filter((b) => b.type === "tool_result");
    if (results.length > 0) {
      const joined = results.map((r) => r.content).join("\n");
      return text(`Result: ${joined}`);
    }

    const userText = last.content.map((b) => (b.type === "text" ? b.text : "")).join(" ");
    const has = (name: string) => request.tools.some((t) => t.name === name);

    const remember = /remember (?:that )?([\w ]{1,40}?) (?:is|=) (.+)/i.exec(userText);
    if (remember && has("save_note")) return this.call("save_note", { key: remember[1]!, value: remember[2]! });

    const forget = /\b(?:forget|delete) (?:the )?note ([\w ]{1,40})$/i.exec(userText.trim());
    if (forget && has("delete_note")) return this.call("delete_note", { key: forget[1]!.trim() });

    if (/\b(list|show) (my )?notes\b/i.test(userText) && has("list_notes")) return this.call("list_notes", {});

    if (/\b(what time|current time|time is it)\b/i.test(userText) && has("current_time")) {
      const tz = /\bin ([A-Za-z]+\/[A-Za-z_]+)/.exec(userText);
      return this.call("current_time", tz ? { timezone: tz[1]! } : {});
    }

    const words = /\bcount (?:the )?words in:?\s+(.+)$/i.exec(userText.trim());
    if (words && has("word_count")) return this.call("word_count", { text: words[1]! });

    const calc = /(?:calculate|compute|what is|what's)\s+([-+*/^().\d\s]+)\??\s*$/i.exec(userText);
    if (calc && has("calculator")) return this.call("calculator", { expression: calc[1]!.trim() });

    return text(
      "I am the offline mock model. Try: 'What is (12 + 8) * 3?', 'What time is it in Asia/Kolkata?' or 'Remember my language is TypeScript'.",
    );
  }

  private call(name: string, input: Record<string, unknown>): LlmResponse {
    const block: ContentBlock = { type: "tool_use", id: `toolu_mock_${++this.counter}`, name, input };
    return { content: [block], stopReason: "tool_use" };
  }
}

function text(value: string): LlmResponse {
  return { content: [{ type: "text", text: value }], stopReason: "end_turn" };
}
