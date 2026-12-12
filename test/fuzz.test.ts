import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../src/tools/calculator.ts";
import { checkInput, redact, validateToolInput } from "../src/guardrails.ts";
import { PolicyEngine } from "../src/policy.ts";
import { handleRequest } from "../src/mcp/server.ts";
import { statelessTools } from "../src/tools/index.ts";
import { LOCAL_IDENTITY } from "../src/types.ts";
import { rng } from "./helpers.ts";

const ITERATIONS = Number(process.env.FUZZ_ITERATIONS ?? 3000);

// A random expression tree, printed with the minimum parentheses its precedence needs.
type Node = { k: "num"; v: string } | { k: "neg"; a: Node } | { k: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: Node; b: Node };
const PREC = { "+": 1, "-": 1, "*": 2, "/": 2, neg: 3, "^": 4, num: 5 } as const;

function gen(r: () => number, depth: number): Node {
  if (depth <= 0 || r() < 0.25) return { k: "num", v: r() < 0.3 ? `${Math.floor(r() * 9)}.${Math.floor(r() * 99)}` : String(Math.floor(r() * 12)) };
  if (r() < 0.15) return { k: "neg", a: gen(r, depth - 1) };
  const ops = ["+", "-", "*", "/", "^"] as const;
  return { k: "bin", op: ops[Math.floor(r() * ops.length)]!, a: gen(r, depth - 1), b: gen(r, depth - 1) };
}
const prec = (n: Node) => (n.k === "bin" ? PREC[n.op] : PREC[n.k]);

function print(n: Node, min: number, r: () => number): string {
  const sp = () => (r() < 0.3 ? " " : "");
  let text: string;
  if (n.k === "num") text = n.v;
  else if (n.k === "neg") text = `-${sp()}${print(n.a, 3, r)}`;
  else if (n.op === "^") text = `${print(n.a, 5, r)}${sp()}^${sp()}${print(n.b, 3, r)}`;
  else text = `${print(n.a, PREC[n.op], r)}${sp()}${n.op}${sp()}${print(n.b, PREC[n.op] + 1, r)}`;
  return prec(n) < min ? `(${text})` : text;
}

function reference(n: Node): number {
  if (n.k === "num") return Number(n.v);
  if (n.k === "neg") return -reference(n.a);
  const a = reference(n.a);
  const b = reference(n.b);
  switch (n.op) {
    case "+": return a + b;
    case "-": return a - b;
    case "*": return a * b;
    case "/": if (b === 0) throw new Error("div0"); return a / b;
    case "^": return Math.pow(a, b);
  }
}

test(`fuzz: calculator parses what a printer prints (${ITERATIONS} random expressions)`, () => {
  for (let seed = 1; seed <= ITERATIONS; seed++) {
    const r = rng(seed);
    const tree = gen(r, 1 + Math.floor(r() * 5));
    const text = print(tree, 0, r);
    let expected: number | "throws";
    try {
      const v = reference(tree);
      expected = Number.isFinite(v) ? v : "throws";
    } catch {
      expected = "throws";
    }
    if (expected === "throws") assert.throws(() => evaluate(text), Error, `seed ${seed}: ${text}`);
    else assert.equal(evaluate(text), expected, `seed ${seed}: ${text}`);
  }
});

function junk(r: () => number): string {
  const alphabet = "0123456789+-*/^() .\t\n$;`'\"\\{}[]<>abcxyz,%!eE\u0000\u00e9\u202e";
  const len = Math.floor(r() * 60);
  return Array.from({ length: len }, () => alphabet[Math.floor(r() * alphabet.length)]).join("");
}

test("fuzz: calculator never throws anything but an Error, and always finishes quickly", () => {
  const start = Date.now();
  for (let seed = 1; seed <= ITERATIONS; seed++) {
    const text = junk(rng(seed));
    try {
      const v = evaluate(text);
      assert.ok(Number.isFinite(v), `seed ${seed}`);
    } catch (e) {
      assert.ok(e instanceof Error, `seed ${seed}: ${JSON.stringify(text)}`);
    }
  }
  assert.ok(Date.now() - start < 5000, "no pathological slowdown");
});

test("fuzz: redaction never throws, is idempotent, and leaves no emails behind", () => {
  for (let seed = 1; seed <= ITERATIONS; seed++) {
    const r = rng(seed);
    const pieces = ["bob@example.com", "4111 1111 1111 1111", "+91 98765 43210", "hello", "12345", "sk-ant-api03-abcdefghijklmnopqrstuvwx", junk(r), "\n"];
    const text = Array.from({ length: 1 + Math.floor(r() * 6) }, () => pieces[Math.floor(r() * pieces.length)]).join(" ");
    const once = redact(text).text;
    assert.equal(redact(once).text, once, `seed ${seed}: not idempotent`);
    assert.ok(!once.includes("bob@example.com"), `seed ${seed}`);
    assert.ok(!once.includes("sk-ant-api03"), `seed ${seed}`);
  }
});

test("fuzz: input checks, schema validation, policy and MCP handlers never throw on junk", async () => {
  const policy = new PolicyEngine({ roles: { a: { allow: ["x"], maxStringArgLength: 5 } } });
  const schema = statelessTools[0]!.inputSchema;
  for (let seed = 1; seed <= 500; seed++) {
    const r = rng(seed);
    const text = junk(r);
    await checkInput(text);
    const input: Record<string, unknown> = {};
    for (let i = 0; i < 3; i++) input[junk(r).slice(0, 8)] = [text, 5, null, true, {}, [1]][Math.floor(r() * 6)];
    validateToolInput(schema, input);
    policy.check(junk(r).slice(0, 5), "x", input);
    const msg = [null, text, 5, [], { jsonrpc: "2.0", id: text, method: text, params: input }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calculator", arguments: input } }][Math.floor(r() * 6)];
    const out = (await handleRequest(statelessTools, msg, { identity: LOCAL_IDENTITY })) as object | null;
    assert.ok(out === null || typeof out === "object");
  }
});
