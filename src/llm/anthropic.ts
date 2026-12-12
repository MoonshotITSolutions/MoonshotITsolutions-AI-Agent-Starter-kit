import { LlmError } from "../errors.ts";
import type { ContentBlock, LLM, LlmRequest, LlmResponse, Message, StopReason } from "../types.ts";
import { parseSse, type SseEvent } from "./sse.ts";

type ApiBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export type AnthropicOptions = {
  apiKey: string;
  model?: string;
  maxTokens?: number;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

/** Minimal Anthropic Messages API client built on fetch. No SDK needed. Retries live in ResilientLLM. */
export class AnthropicLLM implements LLM {
  readonly model: string;
  private options: AnthropicOptions;

  constructor(options: AnthropicOptions) {
    this.options = options;
    this.model = options.model ?? "claude-sonnet-5-5";
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const response = await this.post(request, false);
    return fromApiResponse(await response.json());
  }

  async stream(request: LlmRequest, onText: (chunk: string) => void): Promise<LlmResponse> {
    const response = await this.post(request, true);
    if (!response.body) throw new LlmError("Anthropic returned no stream", { retryable: true });
    return assembleStream(parseSse(response.body as unknown as AsyncIterable<Uint8Array>), onText);
  }

  private async post(request: LlmRequest, stream: boolean): Promise<Response> {
    const body = {
      model: this.model,
      max_tokens: this.options.maxTokens ?? 1024,
      system: request.system,
      messages: request.messages.map(toApiMessage),
      tools: request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
      ...(stream ? { stream: true } : {}),
    };
    const signals = [AbortSignal.timeout(this.options.timeoutMs ?? 60_000)];
    if (request.signal) signals.push(request.signal);

    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(
        `${this.options.baseUrl ?? "https://api.anthropic.com"}/v1/messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": this.options.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.any(signals),
        },
      );
    } catch (error) {
      if (request.signal?.aborted) throw error;
      throw new LlmError(`Could not reach Anthropic: ${(error as Error).name}`, { retryable: true });
    }
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new LlmError(`Anthropic API error ${response.status}: ${detail}`, {
        status: response.status,
        retryable: response.status === 429 || response.status >= 500,
      });
    }
    return response;
  }
}

function toApiMessage(message: Message): { role: string; content: ApiBlock[] } {
  return {
    role: message.role,
    content: message.content.map((block): ApiBlock => {
      if (block.type === "tool_result") {
        return {
          type: "tool_result",
          tool_use_id: block.toolUseId,
          content: block.content,
          ...(block.isError ? { is_error: true } : {}),
        };
      }
      return block;
    }),
  };
}

function toStopReason(reason: unknown): StopReason {
  return reason === "tool_use" ? "tool_use" : reason === "max_tokens" ? "max_tokens" : "end_turn";
}

function fromApiResponse(json: unknown): LlmResponse {
  const data = json as {
    content?: ApiBlock[];
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const content: ContentBlock[] = [];
  for (const block of data.content ?? []) {
    if (block.type === "text" || block.type === "tool_use") content.push(block);
  }
  const usage = data.usage
    ? { inputTokens: data.usage.input_tokens ?? 0, outputTokens: data.usage.output_tokens ?? 0 }
    : undefined;
  return { content, stopReason: toStopReason(data.stop_reason), ...(usage ? { usage } : {}) };
}

type Partial_ = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; json: string };

/** Turn a stream of Anthropic SSE events into one response, forwarding text as it arrives. */
export async function assembleStream(
  events: AsyncIterable<SseEvent>,
  onText: (chunk: string) => void,
): Promise<LlmResponse> {
  const blocks = new Map<number, Partial_>();
  let stopReason: StopReason = "end_turn";
  let inputTokens = 0;
  let outputTokens = 0;

  for await (const { data } of events) {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(data);
    } catch {
      continue;
    }
    switch (msg.type) {
      case "message_start":
        inputTokens = msg.message?.usage?.input_tokens ?? 0;
        break;
      case "content_block_start": {
        const b = msg.content_block;
        if (b?.type === "text") blocks.set(msg.index, { type: "text", text: b.text ?? "" });
        else if (b?.type === "tool_use") blocks.set(msg.index, { type: "tool_use", id: b.id, name: b.name, json: "" });
        break;
      }
      case "content_block_delta": {
        const block = blocks.get(msg.index);
        if (block?.type === "text" && msg.delta?.type === "text_delta") {
          block.text += msg.delta.text;
          onText(msg.delta.text);
        } else if (block?.type === "tool_use" && msg.delta?.type === "input_json_delta") {
          block.json += msg.delta.partial_json ?? "";
        }
        break;
      }
      case "message_delta":
        if (msg.delta?.stop_reason) stopReason = toStopReason(msg.delta.stop_reason);
        outputTokens = msg.usage?.output_tokens ?? outputTokens;
        break;
      case "error":
        throw new LlmError(`Anthropic stream error: ${msg.error?.type ?? "unknown"}`, {
          retryable: msg.error?.type === "overloaded_error",
        });
    }
  }

  const content: ContentBlock[] = [...blocks.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, b]): ContentBlock => {
      if (b.type === "text") return { type: "text", text: b.text };
      let input: Record<string, unknown> = {};
      try {
        input = b.json ? JSON.parse(b.json) : {};
      } catch {
        input = {};
      }
      return { type: "tool_use", id: b.id, name: b.name, input };
    });
  return { content, stopReason, usage: { inputTokens, outputTokens } };
}
