import type { Identity, Usage } from "./types.ts";

/** Sliding-window rate limiter. `check` counts the call when it is allowed. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private limit: number;
  private windowMs: number;
  private now: () => number;

  constructor(limit: number, windowMs = 60_000, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  check(key: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return { ok: false, retryAfterMs: this.windowMs - (t - recent[0]!) };
    }
    recent.push(t);
    this.hits.set(key, recent);
    return { ok: true };
  }
}

export type Price = { inputPerMTok: number; outputPerMTok: number };
export type UsageTotals = { requests: number; inputTokens: number; outputTokens: number; costUsd: number };

export type UsageOptions = {
  price?: Price;
  maxTokensPerDay?: number;
  maxUsdPerDay?: number;
  now?: () => number;
};

/** Counts tokens and cost per user per UTC day and enforces daily caps. */
export class UsageTracker {
  private totalsByKey = new Map<string, UsageTotals>();
  private options: UsageOptions;
  private now: () => number;

  constructor(options: UsageOptions = {}) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  private day(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private key(identity: Identity, day = this.day()): string {
    return `${identity.tenantId}|${identity.userId}|${day}`;
  }

  record(identity: Identity, usage: Usage): void {
    const key = this.key(identity);
    const t = this.totalsByKey.get(key) ?? { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    t.requests += 1;
    t.inputTokens += usage.inputTokens;
    t.outputTokens += usage.outputTokens;
    const price = this.options.price;
    if (price) {
      t.costUsd +=
        (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000;
    }
    this.totalsByKey.set(key, t);
  }

  totals(identity: Identity): UsageTotals {
    return (
      this.totalsByKey.get(this.key(identity)) ?? { requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }
    );
  }

  /** A message when today's cap is reached, otherwise null. */
  exceeded(identity: Identity): string | null {
    const t = this.totals(identity);
    const { maxTokensPerDay, maxUsdPerDay } = this.options;
    if (maxTokensPerDay !== undefined && t.inputTokens + t.outputTokens >= maxTokensPerDay) {
      return `the daily limit of ${maxTokensPerDay} tokens was reached`;
    }
    if (maxUsdPerDay !== undefined && t.costUsd >= maxUsdPerDay) {
      return `the daily spending limit of $${maxUsdPerDay} was reached`;
    }
    return null;
  }

  report(): (UsageTotals & { tenantId: string; userId: string; day: string })[] {
    return [...this.totalsByKey].map(([key, totals]) => {
      const [tenantId = "", userId = "", day = ""] = key.split("|");
      return { tenantId, userId, day, ...totals };
    });
  }
}
