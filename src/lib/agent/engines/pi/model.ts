import "server-only";
import { getModels, getProviders, type Api, type KnownProvider, type Model } from "@mariozechner/pi-ai";
import { ConfigError } from "@/lib/errors";
import type { LlmConfig } from "@/lib/settings";

export const OPENAI_COMPATIBLE = "openai-compatible";

export function listProviders(): string[] {
  const providers = getProviders().filter((p) => p !== "openai-codex" && p !== "github-copilot" && p !== "amazon-bedrock");
  return ["amazon-bedrock", ...providers, OPENAI_COMPATIBLE];
}

export function listModels(provider: string): { id: string; name: string; reasoning: boolean; contextWindow: number }[] {
  if (provider === OPENAI_COMPATIBLE) return [];
  if (!(getProviders() as string[]).includes(provider)) return [];
  return getModels(provider as KnownProvider).map((m) => ({
    id: m.id,
    name: m.name,
    reasoning: !!m.reasoning,
    contextWindow: m.contextWindow,
  }));
}

export const BEDROCK = "amazon-bedrock";

/**
 * Provider specific runtime setup.
 * Amazon Bedrock authenticates through the AWS SDK credential chain (env keys, AWS_PROFILE / SSO,
 * ECS/EKS/EC2 roles) or a Bedrock API key (bearer token). pi-ai's simple streaming API reads region,
 * profile and bearer token from the environment, so settings-provided values are applied there
 * (single-process PoC; settings take precedence over the server environment).
 */
export function applyProviderEnvironment(cfg: LlmConfig) {
  if (cfg.provider !== BEDROCK) return;
  if (cfg.awsRegion) {
    process.env.AWS_REGION = cfg.awsRegion;
    process.env.AWS_DEFAULT_REGION = cfg.awsRegion;
  }
  if (cfg.awsProfile) process.env.AWS_PROFILE = cfg.awsProfile;
  if (cfg.apiKey) process.env.AWS_BEARER_TOKEN_BEDROCK = cfg.apiKey;
}

/** API key passed to pi-ai (Bedrock uses AWS credentials instead). */
export function apiKeyFor(cfg: LlmConfig): string | undefined {
  if (cfg.provider === BEDROCK) return undefined;
  return cfg.apiKey ?? undefined;
}

/** Resolves a pi-ai Model from the configured provider/model (supports unknown ids and custom base URLs). */
export function resolveModel(cfg: LlmConfig): Model<Api> {
  if (cfg.provider === OPENAI_COMPATIBLE) {
    if (!cfg.baseUrl) throw new ConfigError("The OpenAI-compatible provider needs a base URL.");
    return {
      id: cfg.model,
      name: cfg.model,
      api: "openai-completions",
      provider: OPENAI_COMPATIBLE,
      baseUrl: cfg.baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 16_384,
    } as Model<Api>;
  }
  if (!(getProviders() as string[]).includes(cfg.provider)) {
    throw new ConfigError(`Unknown LLM provider "${cfg.provider}".`);
  }
  const models = getModels(cfg.provider as KnownProvider) as Model<Api>[];
  let model = models.find((m) => m.id === cfg.model);
  if (!model) {
    // Unknown model id for a known provider: reuse the provider's API settings with the given id.
    const template = models[0];
    if (!template) throw new ConfigError(`Provider "${cfg.provider}" has no models.`);
    model = { ...template, id: cfg.model, name: cfg.model };
  }
  if (cfg.baseUrl) model = { ...model, baseUrl: cfg.baseUrl };
  else if (cfg.provider === BEDROCK && cfg.awsRegion) {
    // Point the catalog model at the configured region's runtime endpoint.
    model = { ...model, baseUrl: `https://bedrock-runtime.${cfg.awsRegion}.amazonaws.com` };
  }
  return model;
}
