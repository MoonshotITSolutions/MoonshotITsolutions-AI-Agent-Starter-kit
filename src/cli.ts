import { createInterface } from "node:readline/promises";
import type { ApprovalHandler, AgentEvent } from "./agent.ts";
import { createStore } from "./app.ts";
import { loadConfig } from "./config.ts";
import { ConfigError } from "./errors.ts";
import { createResilientProvider } from "./llm/index.ts";
import { Logger } from "./logger.ts";
import { McpClient } from "./mcp/client.ts";
import { AgentService } from "./service.ts";
import { InMemoryStore, type MemoryStore } from "./store.ts";
import { statelessTools } from "./tools/index.ts";
import { LOCAL_IDENTITY } from "./types.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

let config;
try {
  config = await loadConfig();
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : String(error));
  process.exit(1);
}
if (flag("mock")) config.provider = { provider: "mock" };

const store: MemoryStore = flag("fresh") ? new InMemoryStore() : await createStore(config);
const llm = createResilientProvider(config.provider, config.fallback);

// Tools can come from this process or from an MCP server over stdio.
let mcp: McpClient | undefined;
let tools = statelessTools;
if (flag("mcp")) {
  mcp = await McpClient.connect(process.execPath, [
    "--experimental-strip-types",
    new URL("./mcp/server.ts", import.meta.url).pathname,
  ]);
  tools = await mcp.listTools();
}

const rl = process.stdin.isTTY || !option("prompt") ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;

/** Ask the person at the terminal before a sensitive tool runs. Non-interactive runs need --yes. */
const approve: ApprovalHandler = async ({ tool, input }) => {
  if (flag("yes")) return true;
  if (!rl || !process.stdin.isTTY) return false;
  const answer = await rl.question(`Approve ${tool}(${JSON.stringify(input)})? [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
};

const log = (event: AgentEvent) => {
  if (event.type === "tool_call") console.error(`  [tool] ${event.name}(${JSON.stringify(event.input)})`);
  if (event.type === "input_blocked") console.error(`  [guardrail] blocked: ${event.reason}`);
  if (event.type === "tool_denied") console.error(`  [denied] ${event.name}: ${event.reason}`);
};

const service = new AgentService({
  llm,
  store,
  tools,
  approve,
  logger: new Logger({ level: process.env.AGENT_LOG_LEVEL ? config.logLevel : "silent" }),
  maxSteps: config.maxSteps,
  maxContextTokens: config.maxContextTokens,
  guardrails: { customPatterns: config.customPatterns },
  onEvent: log,
});
console.error(
  `Model: ${config.provider.provider === "mock" ? "offline mock model, no API key needed. See README to use a real model" : config.provider.provider} | Tools via ${mcp ? "MCP" : "in-process"}`,
);

let current: AbortController | undefined;
process.on("SIGINT", () => {
  if (current) {
    current.abort();
    console.error("\n  [cancelled]");
  } else {
    process.exit(130);
  }
});

async function ask(prompt: string) {
  current = new AbortController();
  try {
    let streamed = false;
    const result = await service.chat(LOCAL_IDENTITY, prompt, {
      signal: current.signal,
      onText: (chunk) => {
        streamed = true;
        process.stdout.write(chunk);
      },
    });
    console.log(streamed && !result.blocked ? "" : result.text);
  } catch (error) {
    if (current.signal.aborted) return;
    console.error(`Error: ${(error as Error).message}`);
    process.exitCode = 1;
  } finally {
    current = undefined;
  }
}

const oneShot = option("prompt");
if (oneShot) {
  await ask(oneShot);
} else if (rl) {
  console.log("Type a message, or 'exit' to quit. Ctrl+C cancels a running request.");
  // Iterating lines (instead of rl.question) also works when input is piped in.
  rl.setPrompt("you> ");
  rl.prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    if (line === "exit" || line === "quit") break;
    if (line) await ask(line);
    rl.prompt();
  }
}
rl?.close();
await mcp?.close();
await store.close?.();
