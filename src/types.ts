export type JsonSchema = {
  type: "object";
  properties: Record<string, { type: "string" | "number" | "boolean"; description?: string }>;
  required?: string[];
  additionalProperties?: boolean;
};

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean };

export type Message = { role: "user" | "assistant"; content: ContentBlock[] };

/** Who is making a request. Every request carries one, so storage, policy and logs are per tenant and user. */
export type Identity = { tenantId: string; userId: string; role: string };

export const LOCAL_IDENTITY: Identity = { tenantId: "default", userId: "local", role: "admin" };

export type ToolContext = { identity: Identity; signal?: AbortSignal };

export type ToolSpec = { name: string; description: string; inputSchema: JsonSchema };

export type Tool = ToolSpec & {
  /** The agent pauses and asks an approver before running this tool. */
  requiresApproval?: boolean;
  /** The tool changes state outside the agent (sends, writes, deletes). */
  sideEffects?: boolean;
  /** Return a stable key for a call. A repeated key returns the earlier result instead of running again. */
  idempotencyKey?: (input: Record<string, unknown>) => string | undefined;
  run(input: Record<string, unknown>, context: ToolContext): Promise<string>;
};

export type StopReason = "end_turn" | "tool_use" | "max_tokens";

export type Usage = { inputTokens: number; outputTokens: number };

export type LlmRequest = {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  signal?: AbortSignal;
};
export type LlmResponse = { content: ContentBlock[]; stopReason: StopReason; usage?: Usage };

/** Any model provider implements `complete`, and optionally `stream`. */
export interface LLM {
  /** Model name, used for logs and cost tables. */
  readonly model?: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
  stream?(request: LlmRequest, onText: (chunk: string) => void): Promise<LlmResponse>;
}
