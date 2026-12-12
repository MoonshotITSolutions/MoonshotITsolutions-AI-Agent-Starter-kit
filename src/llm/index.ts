import { ConfigError } from "../errors.ts";
import type { LLM } from "../types.ts";
import { AnthropicLLM } from "./anthropic.ts";
import { MockLLM } from "./mock.ts";
import { OpenAICompatibleLLM } from "./openai.ts";
import { ResilientLLM } from "./resilient.ts";

export type ProviderName = "anthropic" | "openai-compatible" | "mock";
export type ProviderConfig = { provider: ProviderName; model?: string; baseUrl?: string; apiKey?: string };

/** Build a model client from configuration. Add a new provider by adding a case here. */
export function createProvider(config: ProviderConfig): LLM {
  switch (config.provider) {
    case "mock":
      return new MockLLM();
    case "anthropic":
      if (!config.apiKey) throw new ConfigError(["the anthropic provider needs ANTHROPIC_API_KEY"]);
      return new AnthropicLLM({
        apiKey: config.apiKey,
        ...(config.model ? { model: config.model } : {}),
        ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      });
    case "openai-compatible":
      if (!config.apiKey || !config.model) {
        throw new ConfigError(["the openai-compatible provider needs an API key and AGENT_MODEL"]);
      }
      return new OpenAICompatibleLLM({
        apiKey: config.apiKey,
        model: config.model,
        ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
      });
    default:
      throw new ConfigError([`unknown provider "${String(config.provider)}"`]);
  }
}

/** Primary provider wrapped with retries and a circuit breaker, plus an optional fallback provider. */
export function createResilientProvider(primary: ProviderConfig, fallback?: ProviderConfig): LLM {
  return new ResilientLLM(createProvider(primary), fallback ? { fallback: createProvider(fallback) } : {});
}
