import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuditLog } from "../src/audit.ts";
import { Logger } from "../src/logger.ts";
import { loadPolicy, PolicyEngine, validatePolicy } from "../src/policy.ts";
import { ConfigError } from "../src/errors.ts";
import { redactSecretsOnly } from "../src/guardrails.ts";
import { ChainSecretProvider, EnvSecretProvider, FileSecretProvider } from "../src/secrets.ts";

const id = { tenantId: "t", userId: "u", role: "r" };

test("audit log chains entries and detects edits, deletions and reordering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "audit-"));
  try {
    const path = join(dir, "audit.jsonl");
    const log = await AuditLog.open(path);
    await Promise.all([log.append(id, "a", { n: 1 }), log.append(id, "b", { n: 2 }), log.append(id, "c", { n: 3 })]);
    assert.deepEqual(await AuditLog.verify(path), { ok: true, entries: 3 });

    const reopened = await AuditLog.open(path);
    await reopened.append(id, "d", {});
    assert.deepEqual(await AuditLog.verify(path), { ok: true, entries: 4 }, "chain continues after restart");

    const lines = (await readFile(path, "utf8")).trim().split("\n");
    await writeFile(path, [lines[0], lines[1]!.replace('"n":2', '"n":99'), ...lines.slice(2)].join("\n") + "\n");
    const edited = await AuditLog.verify(path);
    assert.equal(edited.ok, false);
    assert.equal(edited.brokenAt, 2);

    await writeFile(path, [lines[0], ...lines.slice(2)].join("\n") + "\n");
    assert.equal((await AuditLog.verify(path)).ok, false, "deleting an entry is detected");
    await writeFile(path, [lines[1], lines[0], ...lines.slice(2)].join("\n") + "\n");
    assert.equal((await AuditLog.verify(path)).ok, false, "reordering is detected");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("policy: deny by default, deny list wins, wildcard, validation", () => {
  const p = new PolicyEngine({ roles: { a: { allow: ["x", "y"], deny: ["y"] }, b: { allow: "*", deny: ["z"] } } });
  assert.equal(p.check("a", "x", {}), null);
  assert.match(p.check("a", "y", {})!, /may not use/);
  assert.match(p.check("a", "q", {})!, /may not use/);
  assert.match(p.check("ghost", "x", {})!, /no permissions/);
  assert.equal(p.check("b", "anything", {}), null);
  assert.match(p.check("b", "z", {})!, /may not/);
  assert.deepEqual(p.allowedTools("a", ["x", "y", "q"]), ["x"]);
  assert.throws(() => validatePolicy({}), ConfigError);
  assert.throws(() => validatePolicy({ roles: { a: { allow: "some" } } }), ConfigError);
  assert.throws(() => validatePolicy({ roles: { a: { allow: [], maxStringArgLength: 0 } } }), ConfigError);
});

test("policy file loads and validates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pol-"));
  try {
    await writeFile(join(dir, "p.json"), JSON.stringify({ roles: { user: { allow: ["calculator"] } } }));
    assert.equal((await loadPolicy(join(dir, "p.json"))).check("user", "calculator", {}), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("logger writes JSON, respects levels, adds child fields and masks secrets", () => {
  const lines: string[] = [];
  const log = new Logger({ level: "info", write: (l) => lines.push(l), redact: redactSecretsOnly });
  log.debug("hidden");
  log.child({ requestId: "r1" }).warn("careful", { key: "sk-ant-api03-abcdefghijklmnopqrstuvwx" });
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]!);
  assert.equal(entry.level, "warn");
  assert.equal(entry.requestId, "r1");
  assert.ok(!lines[0]!.includes("sk-ant"));
  assert.ok(entry.time);
});

test("secret providers: env, files (with traversal guard) and chain", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sec-"));
  try {
    await writeFile(join(dir, "API_KEY"), "from-file\n");
    const files = new FileSecretProvider(dir);
    assert.equal(await files.get("API_KEY"), "from-file");
    assert.equal(await files.get("MISSING"), undefined);
    await assert.rejects(files.get("../../etc/passwd"), /Invalid secret name/);
    const env = new EnvSecretProvider({ API_KEY: "from-env", EMPTY: "" });
    assert.equal(await env.get("EMPTY"), undefined);
    assert.equal(await new ChainSecretProvider([env, files]).get("API_KEY"), "from-env");
    assert.equal(await new ChainSecretProvider([new EnvSecretProvider({}), files]).get("API_KEY"), "from-file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
