import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

// ------------------------------------------------------------------ metrics

const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

type Labels = Record<string, string>;
const labelKey = (labels: Labels) =>
  Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`)
    .join(",");

/** Counters and histograms rendered in the Prometheus text format (also readable by an OpenTelemetry Collector). */
export class Metrics {
  private counters = new Map<string, Map<string, number>>();
  private histograms = new Map<string, Map<string, { buckets: number[]; sum: number; count: number }>>();

  inc(name: string, labels: Labels = {}, by = 1): void {
    const series = this.counters.get(name) ?? new Map<string, number>();
    const key = labelKey(labels);
    series.set(key, (series.get(key) ?? 0) + by);
    this.counters.set(name, series);
  }

  observe(name: string, labels: Labels, value: number): void {
    const series = this.histograms.get(name) ?? new Map();
    const key = labelKey(labels);
    const h = series.get(key) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => {
      if (value <= b) h.buckets[i]++;
    });
    h.sum += value;
    h.count++;
    series.set(key, h);
    this.histograms.set(name, series);
  }

  render(): string {
    const lines: string[] = [];
    for (const [name, series] of this.counters) {
      lines.push(`# TYPE ${name} counter`);
      for (const [key, value] of series) lines.push(`${name}${key ? `{${key}}` : ""} ${value}`);
    }
    for (const [name, series] of this.histograms) {
      lines.push(`# TYPE ${name} histogram`);
      for (const [key, h] of series) {
        const sep = key ? `${key},` : "";
        BUCKETS.forEach((b, i) => lines.push(`${name}_bucket{${sep}le="${b}"} ${h.buckets[i]}`));
        lines.push(`${name}_bucket{${sep}le="+Inf"} ${h.count}`);
        lines.push(`${name}_sum${key ? `{${key}}` : ""} ${h.sum}`);
        lines.push(`${name}_count${key ? `{${key}}` : ""} ${h.count}`);
      }
    }
    return lines.join("\n") + "\n";
  }
}

// ------------------------------------------------------------------- tracing

export type AttrValue = string | number | boolean;
export interface SpanHandle {
  setAttribute(key: string, value: AttrValue): void;
}

export interface Tracer {
  span<T>(name: string, attrs: Record<string, AttrValue>, fn: (span: SpanHandle) => Promise<T>): Promise<T>;
  flush(): Promise<void>;
}

export const noopTracer: Tracer = {
  span: (_name, _attrs, fn) => fn({ setAttribute() {} }),
  async flush() {},
};

type FinishedSpan = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  start: bigint;
  end: bigint;
  attrs: Record<string, AttrValue>;
  error?: string;
};

export type OtlpOptions = {
  /** Base URL of an OTLP/HTTP collector, for example http://localhost:4318 */
  endpoint: string;
  serviceName?: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  flushIntervalMs?: number;
  maxBatch?: number;
  onError?: (error: Error) => void;
};

const nowNano = () => BigInt(Date.now()) * 1_000_000n;

/** Lightweight OpenTelemetry-compatible tracer that exports spans as OTLP/HTTP JSON. */
export class OtlpTracer implements Tracer {
  private storage = new AsyncLocalStorage<{ traceId: string; spanId: string }>();
  private buffer: FinishedSpan[] = [];
  private options: OtlpOptions;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: OtlpOptions) {
    this.options = options;
    const interval = options.flushIntervalMs ?? 5000;
    if (interval > 0) {
      this.timer = setInterval(() => void this.flush(), interval);
      this.timer.unref();
    }
  }

  async span<T>(name: string, attrs: Record<string, AttrValue>, fn: (span: SpanHandle) => Promise<T>): Promise<T> {
    const parent = this.storage.getStore();
    const ctx = {
      traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
    };
    const record: FinishedSpan = {
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      name,
      start: nowNano(),
      end: 0n,
      attrs: { ...attrs },
    };
    if (parent) record.parentSpanId = parent.spanId;
    try {
      return await this.storage.run(ctx, () => fn({ setAttribute: (k, v) => void (record.attrs[k] = v) }));
    } catch (error) {
      record.error = error instanceof Error ? error.message : "error";
      throw error;
    } finally {
      record.end = nowNano();
      this.buffer.push(record);
      if (this.buffer.length >= (this.options.maxBatch ?? 64)) void this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.buffer.length === 0) return;
    const spans = this.buffer.splice(0);
    try {
      const response = await (this.options.fetchImpl ?? fetch)(
        `${this.options.endpoint.replace(/\/$/, "")}/v1/traces`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...this.options.headers },
          body: JSON.stringify(this.payload(spans)),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!response.ok) throw new Error(`OTLP export failed with status ${response.status}`);
    } catch (error) {
      this.options.onError?.(error instanceof Error ? error : new Error("OTLP export failed"));
    }
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  private payload(spans: FinishedSpan[]) {
    const attr = (key: string, value: AttrValue) => ({
      key,
      value:
        typeof value === "string"
          ? { stringValue: value }
          : typeof value === "boolean"
            ? { boolValue: value }
            : Number.isInteger(value)
              ? { intValue: String(value) }
              : { doubleValue: value },
    });
    return {
      resourceSpans: [
        {
          resource: { attributes: [attr("service.name", this.options.serviceName ?? "ai-agent-starter-kit")] },
          scopeSpans: [
            {
              scope: { name: "ai-agent-starter-kit" },
              spans: spans.map((s) => ({
                traceId: s.traceId,
                spanId: s.spanId,
                ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
                name: s.name,
                kind: 1,
                startTimeUnixNano: s.start.toString(),
                endTimeUnixNano: s.end.toString(),
                attributes: Object.entries(s.attrs).map(([k, v]) => attr(k, v)),
                status: s.error ? { code: 2, message: s.error } : { code: 1 },
              })),
            },
          ],
        },
      ],
    };
  }
}
