import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ConversationMemory } from "./memory.ts";

export type Scope = { tenantId: string; userId: string };

/** Where conversation memory lives. Implement this to use any database. Data is one string per scope. */
export interface MemoryStore {
  load(scope: Scope): Promise<string | undefined>;
  save(scope: Scope, data: string): Promise<void>;
  delete(scope: Scope): Promise<boolean>;
  /** Remove every record last written before `timestampMs`. Returns how many were removed. */
  purgeOlderThan(timestampMs: number): Promise<number>;
  close?(): Promise<void>;
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const scopeKey = (scope: Scope) => `${sha(scope.tenantId).slice(0, 24)}-${sha(scope.userId).slice(0, 24)}`;

export class InMemoryStore implements MemoryStore {
  private rows = new Map<string, { data: string; updatedAt: number }>();
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  async load(scope: Scope) {
    return this.rows.get(scopeKey(scope))?.data;
  }
  async save(scope: Scope, data: string) {
    this.rows.set(scopeKey(scope), { data, updatedAt: this.now() });
  }
  async delete(scope: Scope) {
    return this.rows.delete(scopeKey(scope));
  }
  async purgeOlderThan(timestampMs: number) {
    let removed = 0;
    for (const [key, row] of this.rows) {
      if (row.updatedAt < timestampMs) {
        this.rows.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

/** One JSON file per user. File names are hashes, so ids can never escape the directory. Writes are atomic. */
export class FileStore implements MemoryStore {
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  private path(scope: Scope) {
    return join(this.dir, `${scopeKey(scope)}.json`);
  }
  async load(scope: Scope) {
    try {
      return await readFile(this.path(scope), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  async save(scope: Scope, data: string) {
    const file = this.path(scope);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, data, { encoding: "utf8", mode: 0o600 });
    await rename(tmp, file);
  }
  async delete(scope: Scope) {
    try {
      await unlink(this.path(scope));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  async purgeOlderThan(timestampMs: number) {
    let removed = 0;
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    for (const name of names.filter((n) => n.endsWith(".json"))) {
      const file = join(this.dir, name);
      if ((await stat(file)).mtimeMs < timestampMs) {
        await unlink(file);
        removed++;
      }
    }
    return removed;
  }
}

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...p: unknown[]): unknown;
    run(...p: unknown[]): { changes: number | bigint };
  };
  close(): void;
};

/** SQLite store using Node's built-in `node:sqlite`. Suits a single server instance. */
export class SqliteStore implements MemoryStore {
  private db: SqliteDb;
  private now: () => number;

  private constructor(db: SqliteDb, now: () => number) {
    this.db = db;
    this.now = now;
  }

  static async open(path: string, now: () => number = Date.now): Promise<SqliteStore> {
    if (path !== ":memory:") await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path) as unknown as SqliteDb;
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    db.exec(
      `CREATE TABLE IF NOT EXISTS memory (
         tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
         PRIMARY KEY (tenant_id, user_id))`,
    );
    return new SqliteStore(db, now);
  }

  async load(scope: Scope) {
    const row = this.db
      .prepare("SELECT data FROM memory WHERE tenant_id = ? AND user_id = ?")
      .get(scope.tenantId, scope.userId) as { data: string } | undefined;
    return row?.data;
  }
  async save(scope: Scope, data: string) {
    this.db
      .prepare(
        `INSERT INTO memory (tenant_id, user_id, data, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(scope.tenantId, scope.userId, data, this.now());
  }
  async delete(scope: Scope) {
    const r = this.db.prepare("DELETE FROM memory WHERE tenant_id = ? AND user_id = ?").run(scope.tenantId, scope.userId);
    return Number(r.changes) > 0;
  }
  async purgeOlderThan(timestampMs: number) {
    return Number(this.db.prepare("DELETE FROM memory WHERE updated_at < ?").run(timestampMs).changes);
  }
  async close() {
    this.db.close();
  }
}

const PREFIX = "enc:v1:";

/** Encrypts data at rest with AES-256-GCM before it reaches the wrapped store. Key must be 32 bytes. */
export class EncryptedStore implements MemoryStore {
  private inner: MemoryStore;
  private key: Buffer;

  constructor(inner: MemoryStore, key: Buffer) {
    if (key.length !== 32) throw new Error("Encryption key must be exactly 32 bytes");
    this.inner = inner;
    this.key = key;
  }

  async load(scope: Scope) {
    const stored = await this.inner.load(scope);
    if (stored === undefined) return undefined;
    if (!stored.startsWith(PREFIX)) throw new Error("Stored memory is not encrypted; refusing to read it");
    const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  }
  async save(scope: Scope, data: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(data, "utf8"), cipher.final()]);
    const payload = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
    await this.inner.save(scope, PREFIX + payload);
  }
  delete(scope: Scope) {
    return this.inner.delete(scope);
  }
  purgeOlderThan(timestampMs: number) {
    return this.inner.purgeOlderThan(timestampMs);
  }
  async close() {
    await this.inner.close?.();
  }
}

// ------------------------------------------------- per-user helpers

export async function loadMemory(store: MemoryStore, scope: Scope): Promise<ConversationMemory> {
  const raw = await store.load(scope);
  return raw ? ConversationMemory.fromJSON(JSON.parse(raw)) : new ConversationMemory();
}

export async function saveMemory(store: MemoryStore, scope: Scope, memory: ConversationMemory): Promise<void> {
  await store.save(scope, JSON.stringify(memory.toJSON()));
}

/** Everything stored about one user, for a data-access request. Null when nothing is stored. */
export async function exportUserData(store: MemoryStore, scope: Scope): Promise<object | null> {
  const raw = await store.load(scope);
  return raw ? (JSON.parse(raw) as object) : null;
}

export function deleteUserData(store: MemoryStore, scope: Scope): Promise<boolean> {
  return store.delete(scope);
}

/** Delete records not updated for `retentionDays`. Run this on a schedule. */
export function applyRetention(store: MemoryStore, retentionDays: number, now = Date.now()): Promise<number> {
  return store.purgeOlderThan(now - retentionDays * 86_400_000);
}

/** Runs tasks for the same key one after another, so two requests from one user cannot overwrite each other. */
export class KeyedLock {
  private tails = new Map<string, Promise<unknown>>();
  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(task);
    const tail = result.catch(() => {});
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
