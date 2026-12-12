import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkInput,
  clearRegisteredSecrets,
  compileCustomPatterns,
  redact,
  redactDeep,
  redactPII,
  registerSecret,
  sanitizeToolOutput,
  validateToolInput,
} from "../src/guardrails.ts";
import { calculator } from "../src/tools/index.ts";

test("blocks empty and oversized input", async () => {
  assert.equal((await checkInput("   ")).ok, false);
  assert.equal((await checkInput("a".repeat(5000))).ok, false);
});

test("redacts emails and valid card numbers, keeps other numbers", () => {
  const out = redactPII("mail me at jane.doe@example.com, card 4111 1111 1111 1111, order 1234567890123");
  assert.match(out, /\[email\]/);
  assert.match(out, /\[card-number\]/);
  assert.match(out, /order 1234567890123/);
});

test("redacts phone numbers and government ids", () => {
  const out = redactPII("call +91 98765 43210 or 9876543210; SSN 123-45-6789; Aadhaar 2345 6789 0123; PAN ABCDE1234F");
  for (const tag of ["[phone]", "[ssn]", "[aadhaar]", "[pan]"]) assert.ok(out.includes(tag), `missing ${tag} in ${out}`);
  assert.ok(!/9876543210|98765 43210|123-45-6789|ABCDE1234F/.test(out));
});

test("redacts API keys and registered secrets, and reports counts without values", () => {
  clearRegisteredSecrets();
  registerSecret("my-very-private-value");
  const report = redact("key sk-ant-api03-abcdefghijklmnopqrstuvwx and my-very-private-value and AKIAABCDEFGHIJKLMNOP");
  assert.ok(!report.text.includes("sk-ant"));
  assert.ok(!report.text.includes("my-very-private-value"));
  assert.ok(!report.text.includes("AKIA"));
  assert.equal(report.counts["anthropic-key"], 1);
  assert.equal(report.counts["known-secret"], 1);
  assert.ok(!JSON.stringify(report.counts).includes("abcdefgh"));
  clearRegisteredSecrets();
});

test("custom patterns work and bad patterns fail fast", () => {
  const out = redact("employee EMP-123456 reported", { customPatterns: [{ name: "employee-id", pattern: "EMP-\\d{6}" }] });
  assert.match(out.text, /\[employee-id\]/);
  assert.throws(() => compileCustomPatterns([{ name: "bad", pattern: "(" }]), /not a valid regular expression/);
});

test("redactDeep masks nested strings", () => {
  const out = redactDeep({ a: ["x@y.com"], b: { c: "ok" } });
  assert.deepEqual(out, { a: ["[email]"], b: { c: "ok" } });
});

test("validates tool arguments against the schema", () => {
  assert.equal(validateToolInput(calculator.inputSchema, { expression: "1+1" }), null);
  assert.match(validateToolInput(calculator.inputSchema, {})!, /Missing required/);
  assert.match(validateToolInput(calculator.inputSchema, { expression: 5 })!, /must be a string/);
  assert.match(validateToolInput(calculator.inputSchema, { expression: "1", extra: "x" })!, /Unexpected/);
});

test("truncates large tool output", () => {
  const out = sanitizeToolOutput("x".repeat(10_000));
  assert.ok(out.length < 4100);
  assert.match(out, /truncated/);
});
