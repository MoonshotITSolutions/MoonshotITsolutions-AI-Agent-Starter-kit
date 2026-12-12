import { CircuitOpenError, LlmError } from "../errors.ts";
import type { LLM, LlmRequest, LlmResponse } from "../types.ts";

export type BreakerOptions = { failureThreshold?: number; cooldownMs?: number; now?: () => number };

/** Stops calling a failing provider for a cool-down period, then lets one request probe it. */
export class CircuitBreaker {
  state: "closed" | "open" | "half-open" = "closed";
  private failures = 0;
  private openedAt = 0;
  private threshold: number;
  private cooldownMs: number;
  private now: () => number;

  constructor(options: BreakerOptions = {}) {
    this.threshold = options.failureThreshold ?? 5;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  canRequest(): boolean {
    if (this.state === "open") {
      if (this.now() - this.openedAt < this.cooldownMs) return false;
      this.state = "half-open";
    }
    return true;
  }
  onSuccess(): void {
    this.failures = 0;
    this.state = "closed";
  }
  onFailure(): void {
    this.failures++;
    if (this.state === "half-open" || this.failures >= this.threshold) {
      this.state = "open";
      this.openedAt = this.now();
    }
  }
}

export type ResilientOptions = {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  breaker?: CircuitBreaker;
  /** Used when the primary keeps failing or its circuit is open. */
  fallback?: LLM;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

function isRetryable(error: unknown): boolean {
  if (error instanceof LlmError) return error.retryable;
  return error instanceof Error && error.name === "TimeoutError";
}

/** Wraps a model with retries (full-jitter backoff), a circuit breaker and an optional fallback model. */
export class ResilientLLM implements LLM {
  private primary: LLM;
  private options: ResilientOptions;
  private breaker: CircuitBreaker;

  constructor(primary: LLM, options: ResilientOptions = {}) {
    this.primary = primary;
    this.options = options;
    this.breaker = options.breaker ?? new CircuitBreaker();
  }

  get model(): string | undefined {
    return this.primary.model;
  }

  complete(request: LlmRequest): Promise<LlmResponse> {
    return this.run(request, (llm) => llm.complete(request), true);
  }

  stream(request: LlmRequest, onText: (chunk: string) => void): Promise<LlmResponse> {
    let emitted = false;
    const wrapped = (chunk: string) => {
      emitted = true;
      onText(chunk);
    };
    return this.run(
      request,
      (llm) => (llm.stream ? llm.stream(request, wrapped) : llm.complete(request)),
      // After text has reached the user, retrying would repeat it.
      () => !emitted,
    );
  }

  private async run(
    request: LlmRequest,
    call: (llm: LLM) => Promise<LlmResponse>,
    canRetry: boolean | (() => boolean),
  ): Promise<LlmResponse> {
    const allowRetry = typeof canRetry === "function" ? canRetry : () => canRetry;
    const retries = this.options.retries ?? 2;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const random = this.options.random ?? Math.random;
    let lastError: unknown = new CircuitOpenError();

    for (let attempt = 0; attempt <= retries; attempt++) {
      request.signal?.throwIfAborted();
      if (!this.breaker.canRequest()) {
        lastError = new CircuitOpenError();
        break;
      }
      try {
        const response = await call(this.primary);
        this.breaker.onSuccess();
        return response;
      } catch (error) {
        if (request.signal?.aborted) throw error;
        lastError = error;
        if (!isRetryable(error)) throw error;
        this.breaker.onFailure();
        if (attempt === retries || !allowRetry()) break;
        const cap = Math.min(this.options.maxDelayMs ?? 8000, (this.options.baseDelayMs ?? 400) * 2 ** attempt);
        await sleep(Math.floor(random() * cap));
      }
    }

    if (this.options.fallback) return call(this.options.fallback);
    throw lastError;
  }
}
