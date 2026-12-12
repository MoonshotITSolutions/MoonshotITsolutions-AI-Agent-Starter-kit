import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter, UsageTracker } from "../src/limits.ts";

const id = { tenantId: "t", userId: "u", role: "r" };

test("rate limiter allows the limit, then reports when to retry, per key", () => {
  let now = 0;
  const limiter = new RateLimiter(2, 1000, () => now);
  assert.equal(limiter.check("a").ok, true);
  now = 100;
  assert.equal(limiter.check("a").ok, true);
  const denied = limiter.check("a");
  assert.equal(denied.ok, false);
  assert.equal(!denied.ok && denied.retryAfterMs, 900);
  assert.equal(limiter.check("b").ok, true, "other keys are independent");
  now = 1001;
  assert.equal(limiter.check("a").ok, true);
});

test("usage tracker totals tokens and cost and enforces daily caps", () => {
  let now = Date.UTC(2026, 0, 1, 10);
  const usage = new UsageTracker({ price: { inputPerMTok: 3, outputPerMTok: 15 }, maxUsdPerDay: 0.01, now: () => now });
  usage.record(id, { inputTokens: 1000, outputTokens: 100 });
  const t = usage.totals(id);
  assert.equal(t.requests, 1);
  assert.ok(Math.abs(t.costUsd - (1000 * 3 + 100 * 15) / 1e6) < 1e-12);
  assert.equal(usage.exceeded(id), null);
  usage.record(id, { inputTokens: 2000, outputTokens: 0 });
  assert.match(usage.exceeded(id)!, /spending limit/);
  now = Date.UTC(2026, 0, 2, 1);
  assert.equal(usage.exceeded(id), null, "a new UTC day starts fresh");
  assert.equal(usage.report().length, 1);
});

test("token cap", () => {
  const usage = new UsageTracker({ maxTokensPerDay: 100 });
  usage.record(id, { inputTokens: 60, outputTokens: 40 });
  assert.match(usage.exceeded(id)!, /100 tokens/);
});
