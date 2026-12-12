import { test } from "node:test";
import assert from "node:assert/strict";
import { handleRequest, selectMcpTools } from "../src/mcp/server.ts";
import { McpClient } from "../src/mcp/client.ts";
import { PolicyEngine } from "../src/policy.ts";
import { ConversationMemory } from "../src/memory.ts";
import { noteTools, serverTools, statelessTools } from "../src/tools/index.ts";
import { LOCAL_IDENTITY } from "../src/types.ts";

const ctx = { identity: LOCAL_IDENTITY };
const call = (req: unknown) => handleRequest(statelessTools, req, ctx) as Promise<any>;

test("server answers initialize, tools/list and tools/call", async () => {
  const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  const old = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(old.result.protocolVersion, "2025-06-18", "unknown versions get the newest supported one");
  assert.deepEqual((await call({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools.map((t: any) => t.name).sort(), ["calculator", "current_time"]);
  const out = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "calculator", arguments: { expression: "6*7" } } });
  assert.equal(out.result.content[0].text, "42");
  assert.equal(out.result.isError, false);
});

test("server validates arguments, reports tool failures and unknown methods", async () => {
  const noArgs = await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "calculator", arguments: {} } });
  assert.equal(noArgs.result.isError, true);
  assert.match(noArgs.result.content[0].text, /Missing required/);
  assert.equal((await call({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "calculator", arguments: { expression: "1/0" } } })).result.isError, true);
  assert.equal((await call({ jsonrpc: "2.0", id: 6, method: "nope" })).error.code, -32601);
  assert.equal((await call({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "ghost" } })).error.code, -32602);
  assert.equal(await call({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("server rejects malformed requests", async () => {
  for (const bad of [null, 5, "x", [], {}, { jsonrpc: "1.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 1 }, { jsonrpc: "2.0", id: 1, method: 7 }]) {
    assert.equal((await call(bad)).error.code, -32600, JSON.stringify(bad));
  }
  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "ping", params: "x" })).error.code, -32602);
  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: 5 } })).error.code, -32602);
  assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calculator", arguments: [] } })).error.code, -32602);
});

test("tools that need approval are never exposed over MCP; policy and allowlist narrow the list", () => {
  const all = [...serverTools, ...noteTools(new ConversationMemory())];
  const names = (tools: { name: string }[]) => tools.map((t) => t.name).sort();
  assert.ok(!names(selectMcpTools(all)).includes("delete_note"));
  assert.deepEqual(names(selectMcpTools(all, { allowlist: ["calculator", "delete_note"] })), ["calculator"]);
  const policy = new PolicyEngine({ roles: { viewer: { allow: ["current_time"] } } });
  assert.deepEqual(names(selectMcpTools(all, { policy, role: "viewer" })), ["current_time"]);
  assert.deepEqual(names(selectMcpTools(all, { policy, role: "unknown" })), []);
});

test("client talks to a real server process over stdio and shuts it down cleanly", async () => {
  const client = await McpClient.connect(process.execPath, ["--experimental-strip-types", new URL("../src/mcp/server.ts", import.meta.url).pathname]);
  try {
    const tools = await client.listTools();
    assert.equal(tools.length, 2);
    assert.equal(await client.callTool("calculator", { expression: "2^10" }), "1024");
    await assert.rejects(client.callTool("calculator", { expression: "1/0" }), /Division by zero/);
  } finally {
    await client.close();
  }
  await client.close(); // closing twice is safe
});

test("stdio server survives garbage input and exits when stdin closes", async () => {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["--experimental-strip-types", new URL("../src/mcp/server.ts", import.meta.url).pathname], { stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  child.stdin.write("this is not json\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "calculator", arguments: { expression: "1+1" } } }) + "\n");
  await new Promise((r) => setTimeout(r, 400));
  child.stdin.end();
  const code = await new Promise((r) => child.once("exit", r));
  assert.equal(code, 0);
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines[0].error.code, -32700);
  assert.deepEqual(lines[1], { jsonrpc: "2.0", id: 1, result: {} });
  assert.equal(lines[2].result.content[0].text, "2");
});
