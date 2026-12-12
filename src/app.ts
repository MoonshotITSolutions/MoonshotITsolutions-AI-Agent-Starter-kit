import { readFile } from "node:fs/promises";
import type http from "node:http";
import { AuditLog, nullAudit, type AuditSink } from "./audit.ts";
import type { ApprovalHandler } from "./agent.ts";
import type { AppConfig } from "./config.ts";
import { redactSecretsOnly } from "./guardrails.ts";
import { loadTokens } from "./http/auth.ts";
import { createHttpServer } from "./http/server.ts";
import { createResilientProvider } from "./llm/index.ts";
import { RateLimiter, UsageTracker } from "./limits.ts";
import { Logger } from "./logger.ts";
import { loadPolicy, type PolicyEngine } from "./policy.ts";
import { AgentService } from "./service.ts";
import {
  applyRetention,
  EncryptedStore,
  FileStore,
  InMemoryStore,
  SqliteStore,
  type MemoryStore,
} from "./store.ts";
import { Metrics, noopTracer, OtlpTracer, type Tracer } from "./telemetry.ts";
import { serverTools } from "./tools/index.ts";

export async function createStore(config: AppConfig): Promise<MemoryStore> {
  const base =
    config.store.kind === "memory"
      ? new InMemoryStore()
      : config.store.kind === "sqlite"
        ? await SqliteStore.open(config.store.path)
        : new FileStore(config.store.path);
  return config.encryptionKey ? new EncryptedStore(base, config.encryptionKey) : base;
}

export type App = {
  service: AgentService;
  server: http.Server;
  store: MemoryStore;
  logger: Logger;
  shutdown(): Promise<void>;
};

/** Wire every component together from configuration. Used by the server and by tests. */
export async function buildApp(config: AppConfig, overrides: { approve?: ApprovalHandler; audit?: AuditSink } = {}): Promise<App> {
  const logger = new Logger({
    level: config.logLevel,
    write: (line) => void process.stdout.write(line + "\n"),
    redact: redactSecretsOnly,
  });
  const metrics = new Metrics();
  const tracer: Tracer = config.otlpEndpoint
    ? new OtlpTracer({
        endpoint: config.otlpEndpoint,
        onError: (e) => logger.warn("trace export failed", { error: e.message }),
      })
    : noopTracer;

  const store = await createStore(config);
  const audit = overrides.audit ?? (config.auditLogPath ? await AuditLog.open(config.auditLogPath) : nullAudit);
  const policy: PolicyEngine | undefined = config.policyFile ? await loadPolicy(config.policyFile) : undefined;
  const tokens = config.tokensFile ? await loadTokens(config.tokensFile) : [];

  const usage = new UsageTracker({
    ...(config.price ? { price: config.price } : {}),
    ...(config.maxTokensPerDay !== undefined ? { maxTokensPerDay: config.maxTokensPerDay } : {}),
    ...(config.maxUsdPerDay !== undefined ? { maxUsdPerDay: config.maxUsdPerDay } : {}),
  });

  const service = new AgentService({
    llm: createResilientProvider(config.provider, config.fallback),
    store,
    tools: serverTools,
    ...(policy ? { policy } : {}),
    ...(overrides.approve ? { approve: overrides.approve } : {}),
    limits: {
      requests: new RateLimiter(config.requestsPerMinute),
      toolCalls: new RateLimiter(config.toolCallsPerMinute),
    },
    usage,
    audit,
    logger,
    tracer,
    metrics,
    maxSteps: config.maxSteps,
    maxContextTokens: config.maxContextTokens,
    guardrails: { customPatterns: config.customPatterns },
  });

  const server = createHttpServer({
    service,
    tokens,
    mcpTools: serverTools,
    ...(policy ? { policy } : {}),
    metrics,
    logger,
    audit,
    maxRequestBytes: config.maxRequestBytes,
    allowedOrigins: config.allowedOrigins,
    ...(config.tls
      ? { tls: { cert: await readFile(config.tls.certFile, "utf8"), key: await readFile(config.tls.keyFile, "utf8") } }
      : {}),
    ready: async () => {
      try {
        await store.load({ tenantId: "_health", userId: "_health" });
        return true;
      } catch {
        return false;
      }
    },
  });

  let retentionTimer: NodeJS.Timeout | undefined;
  if (config.retentionDays) {
    const days = config.retentionDays;
    const run = () =>
      applyRetention(store, days)
        .then((n) => n && logger.info("retention purge", { removed: n }))
        .catch((e: Error) => logger.error("retention purge failed", { error: e.message }));
    void run();
    retentionTimer = setInterval(run, 3_600_000);
    retentionTimer.unref();
  }

  return {
    service,
    server,
    store,
    logger,
    async shutdown() {
      if (retentionTimer) clearInterval(retentionTimer);
      await new Promise<void>((resolve) => {
        const force = setTimeout(() => server.closeAllConnections(), 10_000);
        server.close(() => {
          clearTimeout(force);
          resolve();
        });
        server.closeIdleConnections();
      });
      await tracer.flush();
      await store.close?.();
    },
  };
}
