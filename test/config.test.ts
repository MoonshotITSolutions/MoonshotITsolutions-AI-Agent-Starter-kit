import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { loadConfig } from "../src/config.ts";
import { ConfigError } from "../src/errors.ts";
import { clearRegisteredSecrets, redact } from "../src/guardrails.ts";

test("defaults are safe and need no configuration", async () => {
  const c = await loadConfig({});
  assert.equal(c.provider.provider, "mock");
  assert.equal(c.host, "127.0.0.1");
  assert.equal(c.store.kind, "file");
  assert.equal(c.requestsPerMinute, 30);
});

test("picks anthropic when a key is present and registers it as a secret", async () => {
  clearRegisteredSecrets();
  const c = await loadConfig({ ANTHROPIC_API_KEY: "abcd-secret-value-1234" });
  assert.equal(c.provider.provider, "anthropic");
  assert.ok(!redact("leaked abcd-secret-value-1234 here").text.includes("abcd-secret"));
  clearRegisteredSecrets();
});

test("reads everything from the environment and the memory key", async () => {
  const c = await loadConfig({
    AGENT_PROVIDER: "openai-compatible", AGENT_API_KEY: "k", AGENT_MODEL: "m", AGENT_BASE_URL: "https://gw/v1",
    AGENT_FALLBACK_PROVIDER: "mock", AGENT_PORT: "9000", AGENT_STORE: "sqlite", AGENT_RETENTION_DAYS: "30",
    AGENT_MEMORY_KEY: randomBytes(32).toString("base64"), AGENT_PRICE_INPUT_PER_MTOK: "3", AGENT_PRICE_OUTPUT_PER_MTOK: "15",
    AGENT_MAX_USD_PER_DAY: "5", AGENT_ALLOWED_ORIGINS: "https://a.example, https://b.example",
    AGENT_CUSTOM_PATTERNS: '[{"name":"emp","pattern":"EMP-\\\\d+"}]',
  });
  assert.equal(c.provider.baseUrl, "https://gw/v1");
  assert.equal(c.port, 9000);
  assert.equal(c.store.kind, "sqlite");
  assert.equal(c.retentionDays, 30);
  assert.equal(c.encryptionKey?.length, 32);
  assert.deepEqual(c.allowedOrigins, ["https://a.example", "https://b.example"]);
  assert.equal(c.customPatterns[0]?.name, "emp");
  assert.equal(c.fallback?.provider, "mock");
  clearRegisteredSecrets();
});

test("reports every problem at once, without echoing secret values", async () => {
  const err = await loadConfig({
    AGENT_PROVIDER: "anthropic", AGENT_PORT: "99999", AGENT_STORE: "oracle", AGENT_MEMORY_KEY: "c2hvcnQ=",
    AGENT_TLS_CERT_FILE: "/x.pem", AGENT_MAX_USD_PER_DAY: "5", AGENT_CUSTOM_PATTERNS: "not json",
  }).catch((e) => e);
  assert.ok(err instanceof ConfigError);
  const text = err.problems.join("\n");
  for (const expected of ["ANTHROPIC_API_KEY", "AGENT_PORT", "AGENT_STORE", "AGENT_MEMORY_KEY", "TLS", "price", "AGENT_CUSTOM_PATTERNS"]) {
    assert.match(text, new RegExp(expected), `expected a problem about ${expected}`);
  }
  assert.ok(!text.includes("c2hvcnQ="));
});
