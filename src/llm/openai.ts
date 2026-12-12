import { LlmError } from "../errors.ts";
import type { ContentBlock, LLM, LlmRequest, LlmResponse, StopReason } from "../types.ts";

export type OpenAIOptions = {
  apiKey: string;
  model: string;
  /** Any OpenAI-compatible endpoint, for example https://api.openai.com/v1 or a self-hosted gateway. */
  baseUrl?: string;
  maxTokens?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

type OaMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

/** Adapter for OpenAI-compatible chat-completions APIs with tool calling. */
export class OpenAICompatibleLLM implements LLM {
  readonly model: string;
  private options: OpenAIOptions;

  constructor(options: OpenAIOptions) {
    this.options = options;
    this.model = options.model;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const body = {
      model: this.model,
      max_tokens: this.options.maxTokens ?? 1024,
      messages: toOaMessages(request),
      ...(request.tools.length
        ? {
            tools: request.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
          }
        : {}),
    };
    const signals = [AbortSignal.timeout(this.options.timeoutMs ?? 60_000)];
    if (request.signal) signals.push(request.signal);

    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(
        `${(this.options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.options.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.any(signals),
        },
      );
    } catch (error) {
      if (request.signal?.aborted) throw error;
      throw new LlmError(`Could not reach the model API: ${(error as Error).name}`, { retryable: true });
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new LlmError(`Model API error ${response.status}: ${detail}`, {
        status: response.status,
        retryable: response.status === 429 || response.status >= 500,
      });
    }
    return fromOaResponse(await response.json());
  }
}

function toOaMessages(request: LlmRequest): OaMessage[] {
  const out: OaMessage[] = [{ role: "system", content: request.system }];
  for (const message of request.messages) {
    if (message.role === "assistant") {
      const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      const calls = message.content.filter((b) => b.type === "tool_use");
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length
          ? {
              tool_calls: calls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
    } else {
      for (const block of message.content) {
        if (block.type === "tool_result") {
          out.push({ role: "tool", tool_call_id: block.toolUseId, content: block.content });
        } else if (block.type === "text") {
          out.push({ role: "user", content: block.text });
        }
      }
    }
  }
  return out;
}

function fromOaResponse(json: unknown): LlmResponse {
  const data = json as {
    choices?: {
      message?: {
        content?: string | null;
        tool_calls?: { id: string; function: { name: string; arguments: string } }[];
      };
      finish_reason?: string;
    }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const choice = data.choices?.[0];
  if (!choice?.message) throw new LlmError("Model API returned no choices", { retryable: true });

  const content: ContentBlock[] = [];
  if (choice.message.content) content.push({ type: "text", text: choice.message.content });
  for (const call of choice.message.tool_calls ?? []) {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(call.function.arguments || "{}");
    } catch {
      input = {};
    }
    content.push({ type: "tool_use", id: call.id, name: call.function.name, input });
  }
  const reason = choice.finish_reason;
  const stopReason: StopReason =
    content.some((b) => b.type === "tool_use") || reason === "tool_calls"
      ? "tool_use"
      : reason === "length"
        ? "max_tokens"
        : "end_turn";
  return {
    content,
    stopReason,
    ...(data.usage
      ? { usage: { inputTokens: data.usage.prompt_tokens ?? 0, outputTokens: data.usage.completion_tokens ?? 0 } }
      : {}),
  };
}
