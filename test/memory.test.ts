import { test } from "node:test";
import assert from "node:assert/strict";
import { ConversationMemory, estimateTokens } from "../src/memory.ts";
import type { Message } from "../src/types.ts";

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string): Message => ({ role: "assistant", content: [{ type: "text", text }] });

test("window never starts with an orphaned tool result", () => {
  const m = new ConversationMemory();
  m.add(user("q1"));
  m.add({ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "calculator", input: {} }] });
  m.add({ role: "user", content: [{ type: "tool_result", toolUseId: "t1", content: "4" }] });
  m.add(assistant("4"));
  assert.equal(m.window(2).length, 0);
  assert.equal(m.window(10)[0]?.role, "user");
});

test("notes are capped, trimmed and deletable", () => {
  const m = new ConversationMemory();
  m.setNote("  lang ", "  TypeScript  ");
  assert.equal(m.notes.get("lang"), "TypeScript");
  assert.throws(() => m.setNote("   ", "x"));
  assert.equal(m.deleteNote("lang"), true);
  assert.equal(m.deleteNote("lang"), false);
  for (let i = 0; i < 50; i++) m.setNote(`k${i}`, "v");
  assert.throws(() => m.setNote("one-too-many", "v"), /limit/);
});

test("compact drops whole old turns, keeps the latest, and writes a summary", () => {
  const m = new ConversationMemory();
  for (let i = 0; i < 10; i++) {
    m.add(user(`question number ${i} ${"x".repeat(200)}`));
    m.add({ role: "assistant", content: [{ type: "tool_use", id: `t${i}`, name: "calculator", input: {} }] });
    m.add({ role: "user", content: [{ type: "tool_result", toolUseId: `t${i}`, content: "42" }] });
    m.add(assistant(`answer ${i}`));
  }
  const dropped = m.compact(300);
  assert.ok(dropped > 0);
  assert.equal(m.messages[0]?.role, "user");
  assert.ok(m.messages[0]?.content.every((b) => b.type === "text"), "starts at a turn boundary");
  const text = JSON.stringify(m.messages);
  assert.ok(text.includes("question number 9"), "latest turn kept");
  assert.match(m.summary, /question number 0/);
  // a tool call and its result are never separated
  const uses = m.messages.flatMap((x) => x.content).filter((b) => b.type === "tool_use").length;
  const results = m.messages.flatMap((x) => x.content).filter((b) => b.type === "tool_result").length;
  assert.equal(uses, results);
});

test("compact keeps a single oversized turn instead of emptying memory", () => {
  const m = new ConversationMemory();
  m.add(user("x".repeat(10_000)));
  assert.equal(m.compact(10), 0);
  assert.equal(m.messages.length, 1);
  assert.ok(estimateTokens(m.messages[0]!) > 1000);
});

test("snapshot round trip keeps notes, summary and completed calls", () => {
  const m = new ConversationMemory();
  m.setNote("a", "b");
  m.summary = "earlier";
  m.rememberCall("tool:1", "done");
  m.add(user("hi"));
  const copy = ConversationMemory.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
  assert.equal(copy.notes.get("a"), "b");
  assert.equal(copy.summary, "earlier");
  assert.equal(copy.completed.get("tool:1"), "done");
  assert.equal(copy.messages.length, 1);
});
