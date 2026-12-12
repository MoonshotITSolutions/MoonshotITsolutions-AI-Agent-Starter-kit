import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyRetention,
  deleteUserData,
  EncryptedStore,
  exportUserData,
  FileStore,
  InMemoryStore,
  KeyedLock,
  loadMemory,
  saveMemory,
  SqliteStore,
  type MemoryStore,
  type Scope,
} from "../src/store.ts";
import { ConversationMemory } from "../src/memory.ts";

const a: Scope = { tenantId: "t1", userId: "alice" };
const b: Scope = { tenantId: "t2", userId: "alice" };

async function withStores(fn: (name: string, make: () => Promise<MemoryStore>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "store-"));
  try {
    await fn("memory", async () => new InMemoryStore());
    await fn("file", async () => new FileStore(join(dir, "files")));
    await fn("sqlite", async () => SqliteStore.open(join(dir, "db", "agent.sqlite")));
    await fn("encrypted-file", async () => new EncryptedStore(new FileStore(join(dir, "enc")), randomBytes(32)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("every store: save, load, overwrite, delete", async () => {
  await withStores(async (name, make) => {
    const store = await make();
    assert.equal(await store.load(a), undefined, name);
    await store.save(a, "one");
    await store.save(a, "two");
    assert.equal(await store.load(a), "two", name);
    assert.equal(await store.delete(a), true, name);
    assert.equal(await store.delete(a), false, name);
    assert.equal(await store.load(a), undefined, name);
    await store.close?.();
  });
});

test("every store: tenants are isolated even with the same user id", async () => {
  await withStores(async (name, make) => {
    const store = await make();
    await store.save(a, "A data");
    await store.save(b, "B data");
    assert.equal(await store.load(a), "A data", name);
    assert.equal(await store.load(b), "B data", name);
    await store.delete(a);
    assert.equal(await store.load(b), "B data", name);
    await store.close?.();
  });
});

test("retention purges records older than the cutoff", async () => {
  const dir = await mkdtemp(join(tmpdir(), "retain-"));
  try {
    let now = 1_000_000_000_000;
    const stores: MemoryStore[] = [new InMemoryStore(() => now), await SqliteStore.open(join(dir, "r.sqlite"), () => now)];
    for (const store of stores) {
      await store.save(a, "old");
      now += 40 * 86_400_000;
      await store.save(b, "new");
      assert.equal(await applyRetention(store, 30, now), 1);
      assert.equal(await store.load(a), undefined);
      assert.equal(await store.load(b), "new");
      now -= 40 * 86_400_000;
      await store.close?.();
    }
    const files = new FileStore(join(dir, "f"));
    await files.save(a, "old");
    const past = new Date(Date.now() - 40 * 86_400_000);
    for (const name of await readdir(join(dir, "f"))) await utimes(join(dir, "f", name), past, past);
    await files.save(b, "new");
    assert.equal(await applyRetention(files, 30), 1);
    assert.equal(await files.load(a), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("file store names files by hash so ids cannot escape the directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "trav-"));
  try {
    const store = new FileStore(join(dir, "data"));
    await store.save({ tenantId: "../../etc", userId: "passwd/../x" }, "x");
    const names = await readdir(join(dir, "data"));
    assert.equal(names.length, 1);
    assert.match(names[0]!, /^[0-9a-f]{24}-[0-9a-f]{24}\.json$/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("encryption: data on disk is not readable, wrong key and tampering are rejected", async () => {
  const dir = await mkdtemp(join(tmpdir(), "enc-"));
  try {
    const key = randomBytes(32);
    const inner = new FileStore(dir);
    const store = new EncryptedStore(inner, key);
    await store.save(a, "top secret conversation");
    const raw = await readFile(join(dir, (await readdir(dir))[0]!), "utf8");
    assert.ok(raw.startsWith("enc:v1:"));
    assert.ok(!raw.includes("top secret"));
    assert.equal(await store.load(a), "top secret conversation");
    await assert.rejects(new EncryptedStore(inner, randomBytes(32)).load(a));
    await inner.save(a, "enc:v1:" + Buffer.from("tampered tampered tampered tampered").toString("base64"));
    await assert.rejects(store.load(a));
    await inner.save(a, "plain text");
    await assert.rejects(store.load(a), /not encrypted/);
    assert.throws(() => new EncryptedStore(inner, Buffer.alloc(5)), /32 bytes/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("export and delete a user's data", async () => {
  const store = new InMemoryStore();
  const memory = new ConversationMemory();
  memory.setNote("k", "v");
  await saveMemory(store, a, memory);
  const exported = (await exportUserData(store, a)) as { notes: [string, string][] };
  assert.deepEqual(exported.notes, [["k", "v"]]);
  assert.equal((await loadMemory(store, a)).notes.get("k"), "v");
  assert.equal(await deleteUserData(store, a), true);
  assert.equal(await exportUserData(store, a), null);
  assert.equal((await loadMemory(store, a)).notes.size, 0);
});

test("KeyedLock runs the same key in order and different keys in parallel", async () => {
  const lock = new KeyedLock();
  const log: string[] = [];
  const slow = (name: string, ms: number) => async () => {
    log.push(`${name}:start`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`${name}:end`);
  };
  await Promise.all([lock.run("k", slow("a", 30)), lock.run("k", slow("b", 1)), lock.run("other", slow("c", 1))]);
  assert.ok(log.indexOf("a:end") < log.indexOf("b:start"), "same key is sequential");
  assert.ok(log.indexOf("c:end") < log.indexOf("a:end"), "other key is not blocked");
  await assert.rejects(lock.run("k", async () => { throw new Error("boom"); }));
  assert.equal(await lock.run("k", async () => "still works"), "still works");
});
