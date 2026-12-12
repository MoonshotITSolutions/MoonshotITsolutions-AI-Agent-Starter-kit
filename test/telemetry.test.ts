import { test } from "node:test";
import assert from "node:assert/strict";
import { Metrics, OtlpTracer } from "../src/telemetry.ts";

test("metrics render in Prometheus text format", () => {
  const m = new Metrics();
  m.inc("requests_total", { outcome: "ok" });
  m.inc("requests_total", { outcome: "ok" });
  m.inc("requests_total", { outcome: 'we"ird' });
  m.observe("duration_seconds", {}, 0.02);
  m.observe("duration_seconds", {}, 3);
  const text = m.render();
  assert.match(text, /# TYPE requests_total counter/);
  assert.match(text, /requests_total\{outcome="ok"\} 2/);
  assert.match(text, /outcome="we\\"ird"/);
  assert.match(text, /duration_seconds_bucket\{le="0.025"\} 1/);
  assert.match(text, /duration_seconds_bucket\{le="\+Inf"\} 2/);
  assert.match(text, /duration_seconds_sum 3.02/);
  assert.match(text, /duration_seconds_count 2/);
});

test("tracer exports nested spans as OTLP/HTTP JSON with parent links and error status", async () => {
  const posts: { url: string; body: any }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    posts.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const tracer = new OtlpTracer({ endpoint: "http://collector:4318/", fetchImpl, flushIntervalMs: 0, serviceName: "svc" });

  await tracer.span("outer", { tenant: "t1", count: 3 }, async (outer) => {
    outer.setAttribute("extra", true);
    await tracer.span("inner", {}, async () => {});
    await assert.rejects(tracer.span("failing", {}, async () => { throw new Error("boom"); }));
  });
  await tracer.flush();

  assert.equal(posts[0]!.url, "http://collector:4318/v1/traces");
  const spans = posts[0]!.body.resourceSpans[0].scopeSpans[0].spans as any[];
  const by = (name: string) => spans.find((s) => s.name === name);
  assert.equal(spans.length, 3);
  assert.equal(by("inner").parentSpanId, by("outer").spanId);
  assert.equal(by("inner").traceId, by("outer").traceId);
  assert.equal(by("outer").parentSpanId, undefined);
  assert.equal(by("failing").status.code, 2);
  assert.equal(by("outer").status.code, 1);
  assert.match(by("outer").traceId, /^[0-9a-f]{32}$/);
  assert.match(by("outer").spanId, /^[0-9a-f]{16}$/);
  assert.deepEqual(by("outer").attributes.find((a: any) => a.key === "count").value, { intValue: "3" });
  assert.deepEqual(by("outer").attributes.find((a: any) => a.key === "extra").value, { boolValue: true });
  assert.equal(posts[0]!.body.resourceSpans[0].resource.attributes[0].value.stringValue, "svc");
  assert.ok(BigInt(by("outer").endTimeUnixNano) >= BigInt(by("outer").startTimeUnixNano));
});

test("export failures are reported, never thrown into the request", async () => {
  const errors: string[] = [];
  const fetchImpl = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  const tracer = new OtlpTracer({ endpoint: "http://x", fetchImpl, flushIntervalMs: 0, onError: (e) => errors.push(e.message) });
  await tracer.span("a", {}, async () => "fine");
  await tracer.flush();
  assert.match(errors[0]!, /500/);
});
