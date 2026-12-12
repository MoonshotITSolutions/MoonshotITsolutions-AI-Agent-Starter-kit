import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { validateToolInput } from "../guardrails.ts";
import type { PolicyEngine } from "../policy.ts";
import { statelessTools } from "../tools/index.ts";
import { LOCAL_IDENTITY, type Identity, type Tool } from "../types.ts";

export type JsonRpcRequest = { jsonrpc: "2.0"; id?: number | string | null; method: string; params?: unknown };
export type McpContext = { identity: Identity; signal?: AbortSignal };

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_LINE_BYTES = 1024 * 1024;

/**
 * Tools an MCP client may see. Tools that need human approval are never exposed, because
 * MCP has no approval channel. An optional allowlist and the role policy narrow the list further.
 */
export function selectMcpTools(
  tools: Tool[],
  options: { policy?: PolicyEngine; role?: string; allowlist?: string[] } = {},
): Tool[] {
  return tools.filter(
    (t) =>
      !t.requiresApproval &&
      (!options.allowlist || options.allowlist.includes(t.name)) &&
      (!options.policy || options.policy.check(options.role ?? "", t.name, {}) === null),
  );
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Minimal Model Context Protocol server logic (JSON-RPC 2.0). It implements initialize, ping,
 * tools/list and tools/call, which is enough for MCP clients to discover and use the tools.
 * Resources, prompts and sampling are not implemented. See docs/MCP.md.
 */
export async function handleRequest(
  tools: Tool[],
  request: unknown,
  context: McpContext = { identity: LOCAL_IDENTITY },
): Promise<object | null> {
  const rawId = isObject(request) ? request.id : undefined;
  const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result });
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (!isObject(request) || request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return error(-32600, "Invalid request");
  }
  const req = request as JsonRpcRequest;
  if (req.params !== undefined && !isObject(req.params)) return error(-32602, "params must be an object");
  const params = (req.params ?? {}) as Record<string, unknown>;

  // Notifications have no id and get no response.
  if (req.id === undefined) return null;

  switch (req.method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return reply({
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "ai-agent-starter-kit", version: "0.2.0" },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case "tools/call": {
      if (typeof params.name !== "string") return error(-32602, "name must be a string");
      if (params.arguments !== undefined && !isObject(params.arguments)) {
        return error(-32602, "arguments must be an object");
      }
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return error(-32602, `Unknown tool: ${params.name}`);
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const invalid = validateToolInput(tool.inputSchema, args);
      if (invalid) return reply({ content: [{ type: "text", text: invalid }], isError: true });
      try {
        const text = await tool.run(args, context);
        return reply({ content: [{ type: "text", text }], isError: false });
      } catch (e) {
        const text = e instanceof Error ? e.message : "Tool failed";
        return reply({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return error(-32601, `Method not found: ${req.method}`);
  }
}

/** Serve MCP over stdio: one JSON message per line. Closes cleanly when stdin ends. */
export function serve(tools: Tool[]): void {
  const inflight = new Map<string | number, AbortController>();
  const write = (message: object) => process.stdout.write(JSON.stringify(message) + "\n");
  const lines = createInterface({ input: process.stdin });

  lines.on("line", async (line) => {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Message too large" } });
    }
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    // Cancellation: the client tells us to stop work on an earlier request.
    if (isObject(message) && message.method === "notifications/cancelled" && isObject(message.params)) {
      const target = message.params.requestId;
      if (typeof target === "string" || typeof target === "number") inflight.get(target)?.abort();
      return;
    }
    const id = isObject(message) && (typeof message.id === "string" || typeof message.id === "number") ? message.id : undefined;
    const controller = new AbortController();
    if (id !== undefined) inflight.set(id, controller);
    try {
      const response = await handleRequest(tools, message, { identity: LOCAL_IDENTITY, signal: controller.signal });
      if (response && !controller.signal.aborted) write(response);
    } finally {
      if (id !== undefined) inflight.delete(id);
    }
  });
  lines.on("close", () => process.exit(0));
}

// Run as a program: `npm run mcp-server`. Logs go to stderr; stdout is the protocol channel.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serve(selectMcpTools(statelessTools));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
  console.error("ai-agent-starter-kit MCP server ready on stdio");
}
