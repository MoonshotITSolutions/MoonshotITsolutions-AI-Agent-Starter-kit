import { test } from "node:test";
import assert from "node:assert/strict";
import { AnthropicLLM, assembleStream } from "../src/llm/anthropic.ts";
import { OpenAICompatibleLLM } from "../src/llm/openai.ts";
import { MockLLM } from "../src/llm/mock.ts";
import { CircuitBreaker, ResilientLLM } from "../src/llm/resilient.ts";
import { createProvider } from "../src/llm/index.ts";
import { parseSse } from "../src/llm/sse.ts";
import { CircuitOpenError, LlmError } from "../src/errors.ts";
import type { LLM, LlmRequest, LlmResponse } from "../src/types.ts";
import { say } from "./helpers.ts";

const request: LlmRequest = {
  system: "be nice",
  messages: [
    { role: "user", content: [{ type: "text", text: "what is 2+2" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "calculator", input: { expression: "2+2" } }] },
    { role: "user", content: [{ type: "tool_result", toolUseId: "t1", content: "4" }] },
  ],
  tools: [{ name: "calculator", description: "calc", inputSchema: { type: "object", properties: { expression: { type: "string" } } } }],
};

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit; body: any }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    if (init.signal?.aborted) throw init.signal.reason;
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

// ---- the contract every adapter must meet ------------------------------

async function contract(name: string, llm: LLM) {
  const response = await llm.complete(request);
  assert.ok(Array.isArray(response.content), `${name}: content is an array`);
  assert.ok(["end_turn", "tool_use", "max_tokens"].includes(response.stopReason), `${name}: stop reason`);
  for (const block of response.content) {
    assert.ok(["text", "tool_use"].includes(block.type), `${name}: block type`);
    if (block.type === "tool_use") {
      assert.ok(block.id && block.name && typeof block.input === "object", `${name}: tool_use shape`);
    }
  }
  if (response.usage) assert.ok(response.usage.inputTokens >= 0 && response.usage.outputTokens >= 0);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(llm.complete({ ...request, signal: aborted.signal }));
}

test("adapter contract: mock, anthropic and openai-compatible", async () => {
  await contract("mock", new MockLLM());
  const a = fakeFetch(() => json({ content: [{ type: "text", text: "4" }], stop_reason: "end_turn", usage: { input_tokens: 9, output_tokens: 1 } }));
  await contract("anthropic", new AnthropicLLM({ apiKey: "k", fetchImpl: a.impl }));
  const o = fakeFetch(() => json({ choices: [{ message: { content: "4" }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 1 } }));
  await contract("openai", new OpenAICompatibleLLM({ apiKey: "k", model: "m", fetchImpl: o.impl }));
});

// ---- anthropic ---------------------------------------------------------

test("anthropic: request mapping, headers and usage", async () => {
  const f = fakeFetch(() => json({ content: [{ type: "tool_use", id: "t2", name: "calculator", input: { expression: "1" } }], stop_reason: "tool_use", usage: { input_tokens: 12, output_tokens: 5 } }));
  const llm = new AnthropicLLM({ apiKey: "secret-key", model: "m1", fetchImpl: f.impl });
  const res = await llm.complete(request);
  const sent = f.calls[0]!;
  assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
  assert.equal((sent.init.headers as Record<string, string>)["x-api-key"], "secret-key");
  assert.equal(sent.body.model, "m1");
  assert.equal(sent.body.messages[2].content[0].tool_use_id, "t1");
  assert.equal(sent.body.tools[0].input_schema.type, "object");
  assert.equal(res.stopReason, "tool_use");
  assert.deepEqual(res.usage, { inputTokens: 12, outputTokens: 5 });
});

test("anthropic: errors carry a retryable flag and never include the key", async () => {
  for (const [status, retryable] of [[429, true], [500, true], [400, false], [401, false]] as const) {
    const f = fakeFetch(() => new Response("nope", { status }));
    const err = await new AnthropicLLM({ apiKey: "secret-key", fetchImpl: f.impl }).complete(request).catch((e) => e);
    assert.ok(err instanceof LlmError);
    assert.equal(err.retryable, retryable, `status ${status}`);
    assert.ok(!err.message.includes("secret-key"));
  }
  const down = fakeFetch(() => { throw new TypeError("fetch failed"); });
  const err = await new AnthropicLLM({ apiKey: "k", fetchImpl: down.impl }).complete(request).catch((e) => e);
  assert.equal(err.retryable, true);
});

const sse = (events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const streamBody = (text: string, chunkSize = 17) => {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
      controller.close();
    },
  });
};

const FIXTURE = sse([
  { type: "message_start", message: { usage: { input_tokens: 25 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me " } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "check." } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tu1", name: "calculator", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"expres' } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'sion":"2+2"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 14 } },
  { type: "message_stop" },
]);

test("SSE parser handles events split across arbitrary chunks", async () => {
  const events: unknown[] = [];
  for await (const e of parseSse(streamBody(FIXTURE, 5) as unknown as AsyncIterable<Uint8Array>)) events.push(e);
  assert.equal(events.length, 11);
});

test("anthropic streaming: text deltas, tool input assembled from JSON fragments, usage", async () => {
  const chunks: string[] = [];
  const res = await assembleStream(parseSse(streamBody(FIXTURE, 7) as unknown as AsyncIterable<Uint8Array>), (c) => chunks.push(c));
  assert.deepEqual(chunks, ["Let me ", "check."]);
  assert.deepEqual(res.content, [
    { type: "text", text: "Let me check." },
    { type: "tool_use", id: "tu1", name: "calculator", input: { expression: "2+2" } },
  ]);
  assert.equal(res.stopReason, "tool_use");
  assert.deepEqual(res.usage, { inputTokens: 25, outputTokens: 14 });
});

test("anthropic stream(): sends stream:true and forwards text", async () => {
  const f = fakeFetch(() => new Response(streamBody(FIXTURE), { status: 200 }));
  const chunks: string[] = [];
  const res = await new AnthropicLLM({ apiKey: "k", fetchImpl: f.impl }).stream(request, (c) => chunks.push(c));
  assert.equal(f.calls[0]!.body.stream, true);
  assert.equal(chunks.join(""), "Let me check.");
  assert.equal(res.stopReason, "tool_use");
});

test("anthropic stream error events become LlmError", async () => {
  const body = sse([{ type: "error", error: { type: "overloaded_error" } }]);
  const err = await assembleStream(parseSse(streamBody(body) as unknown as AsyncIterable<Uint8Array>), () => {}).catch((e) => e);
  assert.ok(err instanceof LlmError && err.retryable);
});

// ---- openai-compatible -------------------------------------------------

test("openai-compatible: maps tools, tool calls, tool results and usage", async () => {
  const f = fakeFetch(() =>
    json({
      choices: [{ message: { content: null, tool_calls: [{ id: "c1", function: { name: "calculator", arguments: '{"expression":"2+2"}' } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 20, completion_tokens: 6 },
    }),
  );
  const llm = new OpenAICompatibleLLM({ apiKey: "k", model: "gpt-x", baseUrl: "https://gateway.example/v1/", fetchImpl: f.impl });
  const res = await llm.complete(request);
  const sent = f.calls[0]!;
  assert.equal(sent.url, "https://gateway.example/v1/chat/completions");
  assert.equal(sent.body.messages[0].role, "system");
  assert.equal(sent.body.messages[2].tool_calls[0].function.arguments, '{"expression":"2+2"}');
  assert.deepEqual(sent.body.messages[3], { role: "tool", tool_call_id: "t1", content: "4" });
  assert.equal(sent.body.tools[0].function.name, "calculator");
  assert.deepEqual(res.content, [{ type: "tool_use", id: "c1", name: "calculator", input: { expression: "2+2" } }]);
  assert.equal(res.stopReason, "tool_use");
  assert.deepEqual(res.usage, { inputTokens: 20, outputTokens: 6 });
});

test("openai-compatible: bad tool arguments become empty input, errors are classified", async () => {
  const bad = fakeFetch(() => json({ choices: [{ message: { tool_calls: [{ id: "c", function: { name: "x", arguments: "{not json" } }] }, finish_reason: "tool_calls" }] }));
  const res = await new OpenAICompatibleLLM({ apiKey: "k", model: "m", fetchImpl: bad.impl }).complete(request);
  assert.deepEqual((res.content[0] as { input: unknown }).input, {});
  const err = await new OpenAICompatibleLLM({ apiKey: "k", model: "m", fetchImpl: fakeFetch(() => new Response("x", { status: 503 })).impl }).complete(request).catch((e) => e);
  assert.equal(err.retryable, true);
});

test("provider factory validates its inputs", () => {
  assert.ok(createProvider({ provider: "mock" }) instanceof MockLLM);
  assert.throws(() => createProvider({ provider: "anthropic" }), /ANTHROPIC_API_KEY/);
  assert.throws(() => createProvider({ provider: "openai-compatible", apiKey: "k" }), /AGENT_MODEL/);
});

// ---- resilience --------------------------------------------------------

const retryable = () => new LlmError("busy", { status: 503, retryable: true });
const fatal = () => new LlmError("bad request", { status: 400, retryable: false });

function flaky(failures: number, error = retryable): LLM & { calls: number } {
  return {
    calls: 0,
    async complete(): Promise<LlmResponse> {
      if (this.calls++ < failures) throw error();
      return say("ok");
    },
  };
}
const noWait = { sleep: async () => {}, random: () => 0.5 };

test("retries transient errors with backoff and then succeeds", async () => {
  const waits: number[] = [];
  const llm = flaky(2);
  const r = new ResilientLLM(llm, { retries: 2, baseDelayMs: 100, sleep: async (ms) => void waits.push(ms), random: () => 1 });
  assert.equal((await r.complete(request)).stopReason, "end_turn");
  assert.equal(llm.calls, 3);
  assert.deepEqual(waits, [100, 200], "exponential, capped, jittered");
});

test("does not retry client errors or aborted requests", async () => {
  const bad = flaky(5, fatal);
  await assert.rejects(new ResilientLLM(bad, noWait).complete(request), /bad request/);
  assert.equal(bad.calls, 1);

  const c = new AbortController();
  c.abort();
  const llm = flaky(0);
  await assert.rejects(new ResilientLLM(llm, noWait).complete({ ...request, signal: c.signal }));
  assert.equal(llm.calls, 0);
});

test("circuit breaker opens, rejects fast, then probes and recovers", async () => {
  let now = 0;
  const breaker = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 1000, now: () => now });
  const llm = flaky(3);
  const r = new ResilientLLM(llm, { ...noWait, retries: 0, breaker });
  for (let i = 0; i < 3; i++) await assert.rejects(r.complete(request));
  assert.equal(breaker.state, "open");
  await assert.rejects(r.complete(request), CircuitOpenError);
  assert.equal(llm.calls, 3, "no call while open");
  now = 1500;
  assert.equal((await r.complete(request)).stopReason, "end_turn");
  assert.equal(breaker.state, "closed");
});

test("a failed probe reopens the circuit immediately", async () => {
  let now = 0;
  const breaker = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 100, now: () => now });
  const r = new ResilientLLM(flaky(99), { ...noWait, retries: 0, breaker });
  await assert.rejects(r.complete(request));
  now = 200;
  await assert.rejects(r.complete(request));
  assert.equal(breaker.state, "open");
});

test("falls back to a second provider when the first keeps failing or is open", async () => {
  const primary = flaky(99);
  const fallback: LLM = { complete: async () => say("from fallback") };
  const r = new ResilientLLM(primary, { ...noWait, retries: 1, fallback, breaker: new CircuitBreaker({ failureThreshold: 2 }) });
  assert.match(((await r.complete(request)).content[0] as { text: string }).text, /fallback/);
  assert.equal(primary.calls, 2);
  assert.match(((await r.complete(request)).content[0] as { text: string }).text, /fallback/);
  assert.equal(primary.calls, 2, "breaker is open so the primary is skipped");
});

test("streaming retries only before any text was sent", async () => {
  let calls = 0;
  const early: LLM = {
    complete: async () => say("x"),
    async stream(_r, onText) {
      if (calls++ === 0) throw retryable();
      onText("hello");
      return say("hello");
    },
  };
  const chunks: string[] = [];
  await new ResilientLLM(early, noWait).stream(request, (c) => chunks.push(c));
  assert.deepEqual(chunks, ["hello"]);

  let late = 0;
  const midway: LLM = {
    complete: async () => say("x"),
    async stream(_r, onText) {
      late++;
      onText("partial");
      throw retryable();
    },
  };
  await assert.rejects(new ResilientLLM(midway, noWait).stream(request, () => {}));
  assert.equal(late, 1, "no retry after text reached the user");
});
