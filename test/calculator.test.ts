import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../src/tools/calculator.ts";

test("respects operator precedence and parentheses", () => {
  assert.equal(evaluate("2 + 3 * 4"), 14);
  assert.equal(evaluate("(2 + 3) * 4"), 20);
  assert.equal(evaluate("(12 + 8) * 3 ^ 2"), 180);
});

test("handles unary minus, powers and decimals", () => {
  assert.equal(evaluate("-2 ^ 2"), -4);
  assert.equal(evaluate("2 ^ -1"), 0.5);
  assert.equal(evaluate("1.5 * 4"), 6);
});

test("rejects bad input instead of executing it", () => {
  for (const bad of ["process.exit()", "2 +", "(1 + 2", "1 / 0", "", "2 $ 3", "1 2"]) {
    assert.throws(() => evaluate(bad), Error, `should reject: ${bad}`);
  }
});

test("rejects oversized and deeply nested expressions", () => {
  assert.throws(() => evaluate("1+".repeat(200) + "1"), /too long/);
  assert.throws(() => evaluate("(".repeat(80) + "1" + ")".repeat(80)), /nested too deeply/);
});
