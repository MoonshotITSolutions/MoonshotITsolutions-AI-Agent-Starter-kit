import { ConfigError } from "./errors.ts";
import { registerSecret, type CustomPattern } from "./guardrails.ts";
import type { ProviderConfig, ProviderName } from "./llm/index.ts";
import type { Price } from "./limits.ts";
import type { LogLevel } from "./logger.ts";
import { ChainSecretProvider, EnvSecretProvider, FileSecretProvider, type SecretProvider } from "./secrets.ts";

export type AppConfig = {
  provider: ProviderConfig;
  fallback?: ProviderConfig;
  logLevel: LogLevel;
  host: string;
  port: number;
  maxRequestBytes: number;
  allowedOrigins: string[];
  store: { kind: "file" | "sqlite" | "memory"; path: string };
  encryptionKey?: Buffer;
  retentionDays?: number;
  policyFile?: string;
  tokensFile?: string;
  auditLogPath?: string;
  otlpEndpoint?: string;
  requestsPerMinute: number;
  toolCallsPerMinute: number;
  maxTokensPerDay?: number;
  maxUsdPerDay?: number;
  price?: Price;
  maxSteps: number;
  maxContextTokens: number;
  customPatterns: CustomPattern[];
  tls?: { certFile: string; keyFile: string };
};

/** Environment variables are documented in docs/CONFIGURATION.md. */
export async function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  secrets: SecretProvider = new ChainSecretProvider([
    new EnvSecretProvider(env),
    ...(env.AGENT_SECRETS_DIR ? [new FileSecretProvider(env.AGENT_SECRETS_DIR)] : []),
  ]),
): Promise<AppConfig> {
  const problems: string[] = [];

  const text = (name: string): string | undefined => env[name]?.trim() || undefined;
  const num = (name: string, fallback: number, min: number, max: number): number => {
    const raw = text(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) {
      problems.push(`${name} must be a number between ${min} and ${max}`);
      return fallback;
    }
    return value;
  };
  const optNum = (name: string, min: number, max: number): number | undefined =>
    text(name) === undefined ? undefined : num(name, 0, min, max);
  const oneOf = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => {
    const raw = text(name);
    if (raw === undefined) return fallback;
    if (!allowed.includes(raw as T)) {
      problems.push(`${name} must be one of: ${allowed.join(", ")}`);
      return fallback;
    }
    return raw as T;
  };

  const anthropicKey = await secrets.get("ANTHROPIC_API_KEY");
  const genericKey = (await secrets.get("AGENT_API_KEY")) ?? (await secrets.get("OPENAI_API_KEY"));
  const providers = ["anthropic", "openai-compatible", "mock"] as const;
  const defaultProvider: ProviderName = anthropicKey ? "anthropic" : "mock";
  const provider: ProviderConfig = { provider: oneOf("AGENT_PROVIDER", providers, defaultProvider) };
  const model = text("AGENT_MODEL") ?? text("ANTHROPIC_MODEL");
  if (model) provider.model = model;
  if (text("AGENT_BASE_URL")) provider.baseUrl = text("AGENT_BASE_URL")!;
  const key = provider.provider === "anthropic" ? (anthropicKey ?? genericKey) : genericKey;
  if (key) provider.apiKey = key;
  if (provider.provider === "anthropic" && !provider.apiKey) problems.push("AGENT_PROVIDER=anthropic needs ANTHROPIC_API_KEY");
  if (provider.provider === "openai-compatible" && (!provider.apiKey || !provider.model)) {
    problems.push("AGENT_PROVIDER=openai-compatible needs AGENT_API_KEY and AGENT_MODEL");
  }

  let fallback: ProviderConfig | undefined;
  if (text("AGENT_FALLBACK_PROVIDER")) {
    fallback = { provider: oneOf("AGENT_FALLBACK_PROVIDER", providers, "mock") };
    if (text("AGENT_FALLBACK_MODEL")) fallback.model = text("AGENT_FALLBACK_MODEL")!;
    if (text("AGENT_FALLBACK_BASE_URL")) fallback.baseUrl = text("AGENT_FALLBACK_BASE_URL")!;
    const fk = await secrets.get("AGENT_FALLBACK_API_KEY");
    if (fk) fallback.apiKey = fk;
    if (fallback.provider !== "mock" && !fallback.apiKey) problems.push("the fallback provider needs AGENT_FALLBACK_API_KEY");
  }

  let encryptionKey: Buffer | undefined;
  const rawKey = await secrets.get("AGENT_MEMORY_KEY");
  if (rawKey) {
    encryptionKey = Buffer.from(rawKey, "base64");
    if (encryptionKey.length !== 32) {
      problems.push("AGENT_MEMORY_KEY must be 32 bytes encoded as base64 (generate one with: openssl rand -base64 32)");
      encryptionKey = undefined;
    }
  }

  let customPatterns: CustomPattern[] = [];
  if (text("AGENT_CUSTOM_PATTERNS")) {
    try {
      const parsed = JSON.parse(text("AGENT_CUSTOM_PATTERNS")!) as CustomPattern[];
      if (!Array.isArray(parsed) || parsed.some((p) => typeof p?.name !== "string" || typeof p?.pattern !== "string")) {
        throw new Error("bad shape");
      }
      for (const p of parsed) new RegExp(p.pattern, p.flags);
      customPatterns = parsed;
    } catch {
      problems.push('AGENT_CUSTOM_PATTERNS must be a JSON list like [{"name":"employee-id","pattern":"EMP-\\\\d{6}"}] with valid regular expressions');
    }
  }

  const priceIn = optNum("AGENT_PRICE_INPUT_PER_MTOK", 0, 1e6);
  const priceOut = optNum("AGENT_PRICE_OUTPUT_PER_MTOK", 0, 1e6);
  const certFile = text("AGENT_TLS_CERT_FILE");
  const keyFile = text("AGENT_TLS_KEY_FILE");
  if (!!certFile !== !!keyFile) problems.push("set both AGENT_TLS_CERT_FILE and AGENT_TLS_KEY_FILE, or neither");

  const storeKind = oneOf("AGENT_STORE", ["file", "sqlite", "memory"] as const, "file");
  const config: AppConfig = {
    provider,
    logLevel: oneOf("AGENT_LOG_LEVEL", ["debug", "info", "warn", "error", "silent"] as const, "info"),
    host: text("AGENT_HOST") ?? "127.0.0.1",
    port: num("AGENT_PORT", 8080, 1, 65535),
    maxRequestBytes: num("AGENT_MAX_REQUEST_BYTES", 64 * 1024, 1024, 10 * 1024 * 1024),
    allowedOrigins: (text("AGENT_ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    store: {
      kind: storeKind,
      path: text("AGENT_STORE_PATH") ?? (storeKind === "sqlite" ? "data/agent.sqlite" : "data/memory"),
    },
    requestsPerMinute: num("AGENT_REQUESTS_PER_MINUTE", 30, 1, 100000),
    toolCallsPerMinute: num("AGENT_TOOL_CALLS_PER_MINUTE", 120, 1, 1000000),
    maxSteps: num("AGENT_MAX_STEPS", 6, 1, 50),
    maxContextTokens: num("AGENT_MAX_CONTEXT_TOKENS", 8000, 500, 1_000_000),
    customPatterns,
  };
  if (fallback) config.fallback = fallback;
  if (encryptionKey) config.encryptionKey = encryptionKey;
  const set = <K extends keyof AppConfig>(key: K, value: AppConfig[K] | undefined) => {
    if (value !== undefined) config[key] = value as AppConfig[K];
  };
  set("retentionDays", optNum("AGENT_RETENTION_DAYS", 1, 36500));
  set("policyFile", text("AGENT_POLICY_FILE"));
  set("tokensFile", text("AGENT_TOKENS_FILE"));
  set("auditLogPath", text("AGENT_AUDIT_LOG"));
  set("otlpEndpoint", text("OTEL_EXPORTER_OTLP_ENDPOINT"));
  set("maxTokensPerDay", optNum("AGENT_MAX_TOKENS_PER_DAY", 1, 1e12));
  set("maxUsdPerDay", optNum("AGENT_MAX_USD_PER_DAY", 0.01, 1e9));
  if (priceIn !== undefined && priceOut !== undefined) config.price = { inputPerMTok: priceIn, outputPerMTok: priceOut };
  else if (priceIn !== undefined || priceOut !== undefined) problems.push("set both AGENT_PRICE_INPUT_PER_MTOK and AGENT_PRICE_OUTPUT_PER_MTOK");
  if (config.maxUsdPerDay !== undefined && !config.price) problems.push("AGENT_MAX_USD_PER_DAY needs both price settings");
  if (certFile && keyFile) config.tls = { certFile, keyFile };

  if (problems.length) throw new ConfigError(problems);

  // Make sure these values are masked wherever they might be printed.
  for (const secret of [provider.apiKey, fallback?.apiKey, rawKey]) if (secret) registerSecret(secret);
  return config;
}
