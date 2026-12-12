import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { runSandboxed } from "../src/sandbox.ts";
import { wordCount } from "../src/tools/sandboxed.ts";
import { ctx } from "./helpers.ts";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test("sandboxed word_count tool works", async () => {
  assert.equal(await wordCount.run({ text: "one two  three\nfour" }, ctx), "4");
});

test("sandbox blocks file reads and child processes", async () => {
  await assert.rejects(runSandboxed({ script: fixture("evil-read.mjs"), input: {} }), /failed/);
  await assert.rejects(runSandboxed({ script: fixture("evil-exec.mjs"), input: {} }), /failed/);
});

test("sandbox enforces timeout, output cap and an empty environment", async () => {
  await assert.rejects(runSandboxed({ script: fixture("hang.mjs"), input: {}, timeoutMs: 300 }), /timed out/);
  await assert.rejects(runSandboxed({ script: fixture("flood.mjs"), input: {}, maxOutputBytes: 1000 }), /too much output/);
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-should-not-leak";
  process.env.AGENT_MEMORY_KEY = "should-not-leak";
  try {
    const out = (await runSandboxed({ script: fixture("env.mjs"), input: {} })) as { keys: string[] };
    // Nothing from our environment reaches the tool. The operating system or the test runner may add
    // its own variables (macOS adds __CF_USER_TEXT_ENCODING, coverage runs add NODE_V8_COVERAGE).
    const ours = out.keys.filter((k) => /^(AGENT_|ANTHROPIC_|OPENAI_|OTEL_|PATH$|HOME$|USER$)/.test(k));
    assert.deepEqual(ours, []);
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.AGENT_MEMORY_KEY;
  }
});

test("sandbox stops when the request is cancelled", async () => {
  const c = new AbortController();
  const run = runSandboxed({ script: fixture("hang.mjs"), input: {}, timeoutMs: 5000, signal: c.signal });
  setTimeout(() => c.abort(new Error("cancelled")), 50);
  await assert.rejects(run, /cancelled/);
});
