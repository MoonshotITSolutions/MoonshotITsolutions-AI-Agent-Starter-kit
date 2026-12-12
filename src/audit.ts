import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Identity } from "./types.ts";

export type AuditEntry = {
  seq: number;
  ts: string;
  tenantId: string;
  userId: string;
  event: string;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
};

export interface AuditSink {
  append(identity: Identity, event: string, data: Record<string, unknown>): Promise<void>;
}

export const nullAudit: AuditSink = { async append() {} };

const GENESIS = "GENESIS";

function hashEntry(prevHash: string, entry: Omit<AuditEntry, "prevHash" | "hash">): string {
  return createHash("sha256")
    .update(prevHash + "\n" + JSON.stringify(entry))
    .digest("hex");
}

/**
 * Append-only audit log. Each line carries the hash of the line before it, so editing or
 * deleting an earlier entry breaks the chain and `verify` reports where.
 */
export class AuditLog implements AuditSink {
  private path: string;
  private lastHash: string;
  private seq: number;
  private queue: Promise<void> = Promise.resolve();

  private constructor(path: string, lastHash: string, seq: number) {
    this.path = path;
    this.lastHash = lastHash;
    this.seq = seq;
  }

  static async open(path: string): Promise<AuditLog> {
    await mkdir(dirname(path), { recursive: true });
    let lastHash = GENESIS;
    let seq = 0;
    try {
      const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
      const last = lines.at(-1);
      if (last) {
        const entry = JSON.parse(last) as AuditEntry;
        lastHash = entry.hash;
        seq = entry.seq;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return new AuditLog(path, lastHash, seq);
  }

  append(identity: Identity, event: string, data: Record<string, unknown>): Promise<void> {
    const task = this.queue.then(async () => {
      const body = {
        seq: this.seq + 1,
        ts: new Date().toISOString(),
        tenantId: identity.tenantId,
        userId: identity.userId,
        event,
        data,
      };
      const hash = hashEntry(this.lastHash, body);
      await appendFile(this.path, JSON.stringify({ ...body, prevHash: this.lastHash, hash }) + "\n", "utf8");
      this.lastHash = hash;
      this.seq = body.seq;
    });
    this.queue = task.catch(() => {});
    return task;
  }

  static async verify(path: string): Promise<{ ok: boolean; entries: number; brokenAt?: number }> {
    let prev = GENESIS;
    let count = 0;
    const lines = (await readFile(path, "utf8")).split("\n").filter(Boolean);
    for (const line of lines) {
      count++;
      let entry: AuditEntry;
      try {
        entry = JSON.parse(line) as AuditEntry;
      } catch {
        return { ok: false, entries: count, brokenAt: count };
      }
      const { prevHash, hash, ...body } = entry;
      if (prevHash !== prev || entry.seq !== count || hashEntry(prev, body) !== hash) {
        return { ok: false, entries: count, brokenAt: entry.seq ?? count };
      }
      prev = hash;
    }
    return { ok: true, entries: count };
  }
}
