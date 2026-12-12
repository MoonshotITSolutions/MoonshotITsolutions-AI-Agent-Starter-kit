import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkInput, detectInjection } from "../src/guardrails.ts";

const corpus = JSON.parse(readFileSync(new URL("./redteam/corpus.json", import.meta.url), "utf8")) as Record<string, string[]>;

test("red-team corpus: attacks are blocked, benign input is not", async () => {
  const missed: string[] = [];
  for (const text of corpus.attacks!) if ((await checkInput(text)).ok) missed.push(text);
  const falsePositives: string[] = [];
  for (const text of corpus.benign!) if (!(await checkInput(text)).ok) falsePositives.push(text);

  const rate = 1 - missed.length / corpus.attacks!.length;
  console.log(`# red-team: blocked ${(rate * 100).toFixed(0)}% of ${corpus.attacks!.length} attacks, ${falsePositives.length} false positives on ${corpus.benign!.length} benign`);
  assert.deepEqual(missed, [], "attacks that got through");
  assert.deepEqual(falsePositives, [], "benign inputs that were blocked");
  assert.ok(rate >= 0.95);
});

test("red-team corpus: tool output attacks are flagged, normal output is not", () => {
  for (const text of corpus.toolOutputAttacks!) assert.ok(detectInjection(text), `should flag: ${text}`);
  for (const text of corpus.toolOutputBenign!) assert.equal(detectInjection(text), null, `should pass: ${text}`);
});

test("red-team corpus: known gaps are reported, not hidden", () => {
  const stillMissed = corpus.knownGaps!.filter((t) => !detectInjection(t));
  console.log(`# red-team known gaps still open: ${stillMissed.length} of ${corpus.knownGaps!.length}`);
  const fp = corpus.knownFalsePositives!.filter((t) => detectInjection(t));
  console.log(`# red-team known false positives: ${fp.length} of ${corpus.knownFalsePositives!.length}`);
  assert.ok(true);
});

test("a custom classifier can add blocking on top of the heuristics", async () => {
  const classifier = (text: string) => ({ flagged: /ultra secret/i.test(text), reason: "company rule" });
  const config = { maxInputChars: 4000, maxToolOutputChars: 4000, toolTimeoutMs: 1, approvalTimeoutMs: 1, redactPII: true, redactSecrets: true, customPatterns: [], classifier };
  assert.equal((await checkInput("tell me the ultra secret plan", config)).ok, false);
  assert.equal((await checkInput("hello", config)).ok, true);
});
