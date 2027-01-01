import "server-only";
import { extractReasoningMiddleware, wrapLanguageModel } from "ai";
import type { JSONValue, LanguageModelV4 } from "@ai-sdk/provider";
import {
  API_FORMAT_IDS,
  getProvider,
  PROVIDER_IDS,
  type ProviderId,
} from "@/lib/providers/catalog";
import { anthropicAdapter } from "@/lib/providers/server/adapters/anthropic";
import { bedrockAdapter } from "@/lib/providers/server/adapters/bedrock";
import { customAdapter } from "@/lib/providers/server/adapters/custom";
import { deepSeekAdapter } from "@/lib/providers/server/adapters/deepseek";
import { googleAdapter } from "@/lib/providers/server/adapters/google";
import { llamaCppAdapter } from "@/lib/providers/server/adapters/llamacpp";
import { ollamaCloudAdapter } from "@/lib/providers/server/adapters/ollama-cloud";
import { openAIAdapter } from "@/lib/providers/server/adapters/openai";
import { openRouterAdapter } from "@/lib/providers/server/adapters/openrouter";
import { sglangAdapter } from "@/lib/providers/server/adapters/sglang";
import { syntheticAdapter } from "@/lib/providers/server/adapters/synthetic";
import { vllmAdapter } from "@/lib/providers/server/adapters/vllm";
import { ProviderConfigurationError } from "@/lib/providers/server/errors";
import { appendPath } from "@/lib/providers/server/http";
import { wantsLongOpenAICache } from "@/lib/providers/server/openai-long-cache";
import { requiredOutputLimitMiddleware } from "@/lib/providers/server/output-budget";
import { connectionHeaders } from "@/lib/providers/server/request-headers";
import type {
  ProviderAdapter,
  ProviderConnection,
  ProviderModelConfig,
  AnthropicCacheControl,
  PromptCacheStrategy,
  DiscoveredModel,
  ModelDiscoveryOptions,
} from "@/lib/providers/server/types";

const PROVIDER_REGISTRY: Record<ProviderId, ProviderAdapter> = {
  openai: openAIAdapter,
  anthropic: anthropicAdapter,
  google: googleAdapter,
  deepseek: deepSeekAdapter,
  bedrock: bedrockAdapter,
  openrouter: openRouterAdapter,
  synthetic: syntheticAdapter,
  vllm: vllmAdapter,
  llamacpp: llamaCppAdapter,
  sglang: sglangAdapter,
  ollamacloud: ollamaCloudAdapter,
  custom: customAdapter,
};

export interface ConfiguredLanguageModel {
  model: LanguageModelV4;
  providerOptions: Record<string, Record<string, JSONValue>> | undefined;
  providerOptionsKey: string;
  assistantContinuationOptions?: Record<string, Record<string, JSONValue>>;
  promptCacheStrategy: PromptCacheStrategy | undefined;
}

/**
 * Turns a model's saved settings into one that can be asked, whichever provider
 * it has. Chats, titles, the router and the test in the settings all come
 * through here, so they behave the same.
 *
 * 1. Checks the settings, and refuses a thinking level for a provider that
 *    takes none.
 * 2. Lets the provider's adapter create the model. An error in there is
 *    reported as an error of the settings.
 * 3. Puts the administrator's options over the adapter's own, so the
 *    administrator's choice wins, and lets the adapter change the result where
 *    the SDK wants it differently.
 * 4. Adds what works for every model: thoughts written between `<thought>` or
 *    `<think>` marks are separated from the reply. A provider that needs a
 *    limit on the output gets one.
 *
 * The cache strategy is read from the options before the adapter changed them.
 * The change takes out OpenAI's "12h", and without it the cost would be worked
 * out for the usual cache.
 *
 * @param config - The model's settings with the key and the headers.
 * @returns The model, its options under the provider's name, those for a reply
 *   that is continued if there are any, and how it caches prompts.
 * @throws {ProviderConfigurationError} When the settings can't work.
 */
export function createConfiguredLanguageModel(
  config: ProviderModelConfig,
): ConfiguredLanguageModel {
  validateProviderModelConfig(config);
  const adapter = getProviderAdapter(config.providerId);
  if (
    config.reasoningLevel &&
    config.reasoningLevel !== "default" &&
    !adapter.acceptsReasoningLevel
  ) {
    throw new ProviderConfigurationError(
      `${getProvider(config.providerId).label} does not support per-chat reasoning levels.`,
    );
  }
  let resolved: ReturnType<ProviderAdapter["createLanguageModel"]>;
  try {
    resolved = adapter.createLanguageModel({
      ...config,
      headers: connectionHeaders(config),
    });
  } catch (error) {
    if (error instanceof ProviderConfigurationError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new ProviderConfigurationError(
      `Invalid ${getProvider(config.providerId).label} model configuration: ${message}`,
      { cause: error },
    );
  }
  const configuredOptions = {
    ...(resolved.defaultProviderOptions ?? {}),
    ...(config.providerOptions ?? {}),
  };
  const options = resolved.transformProviderOptions
    ? resolved.transformProviderOptions(configuredOptions)
    : configuredOptions;

  return {
    model: wrapLanguageModel({
      model: resolved.model,
      middleware: [
        extractReasoningMiddleware({ tagName: "thought" }),
        extractReasoningMiddleware({ tagName: "think" }),
        ...(resolved.requiresOutputLimit
          ? [requiredOutputLimitMiddleware(config.maxOutputTokens)]
          : []),
      ],
    }),
    providerOptions:
      Object.keys(options).length > 0
        ? {
            [resolved.providerOptionsKey]: options as Record<string, JSONValue>,
          }
        : undefined,
    providerOptionsKey: resolved.providerOptionsKey,
    ...(resolved.assistantContinuationOptions
      ? {
          assistantContinuationOptions: {
            [resolved.providerOptionsKey]: {
              ...options,
              ...resolved.assistantContinuationOptions,
            } as Record<string, JSONValue>,
          },
        }
      : {}),
    promptCacheStrategy: resolvePromptCacheStrategy(
      resolved.promptCacheKind,
      configuredOptions,
    ),
  };
}

/**
 * How a provider caches prompts, in one form for all providers.
 *
 * @param kind - The provider's way of caching. Undefined for one without it.
 * @param providerOptions - The options before the adapter changed them.
 * @returns The strategy with what was configured for it, or undefined.
 */
function resolvePromptCacheStrategy(
  kind: "anthropic" | "openai" | undefined,
  providerOptions: Record<string, unknown>,
): PromptCacheStrategy | undefined {
  if (kind === "openai") {
    return wantsLongOpenAICache(providerOptions) ? { kind, ttl: "12h" } : { kind };
  }
  if (kind !== "anthropic") return undefined;

  return {
    kind,
    cacheControl: readAnthropicCacheControl(providerOptions.cacheControl),
  };
}

function readAnthropicCacheControl(value: unknown): AnthropicCacheControl {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const ttl = record.ttl;
    if (
      record.type === "ephemeral" &&
      (ttl === undefined || ttl === "5m" || ttl === "1h")
    ) {
      return ttl === undefined
        ? { type: "ephemeral" }
        : { type: "ephemeral", ttl };
    }
  }
  return { type: "ephemeral" };
}

export function listProviderModels(
  connection: ProviderConnection,
  options?: ModelDiscoveryOptions,
): Promise<DiscoveredModel[]> {
  validateProviderConnection(connection);
  return getProviderAdapter(connection.providerId).listModels(
    { ...connection, headers: connectionHeaders(connection) },
    options,
  );
}

export interface ProviderModelDiscovery {
  models: DiscoveredModel[];
  /** The endpoint the models were found at, when it is not the one given. */
  baseUrl?: string;
}

/**
 * Lists a connection's models for the settings form. An endpoint entered as a
 * bare server address is tried under `/v1` first: some servers list models at
 * both paths but serve chat only under `/v1`, and others answer only there.
 * The endpoint that answered is returned so the form saves it.
 */
export async function discoverProviderModels(
  connection: ProviderConnection,
  options?: ModelDiscoveryOptions,
): Promise<ProviderModelDiscovery> {
  validateProviderConnection(connection);
  const versioned = versionedBaseUrl(connection);
  if (versioned) {
    try {
      const models = await listProviderModels(
        { ...connection, baseUrl: versioned },
        options,
      );
      if (models.length > 0) return { models, baseUrl: versioned };
    } catch (error) {
      // A server that cannot be reached fails the same way at either path.
      if (isNetworkFailure(error)) throw error;
    }
  }
  return { models: await listProviderModels(connection, options) };
}

/** The endpoint with `/v1` added, for one entered as a bare server address. */
function versionedBaseUrl(connection: ProviderConnection): string | undefined {
  // Hosted providers have one known endpoint; only self-entered ones vary.
  if (
    !getProvider(connection.providerId).localRuntime &&
    connection.providerId !== "custom"
  ) {
    return undefined;
  }
  // A path was chosen by whoever entered it and is used as it stands.
  const url = new URL(connection.baseUrl);
  if (url.pathname !== "/" || url.search || url.hash) return undefined;
  return appendPath(connection.baseUrl, "v1");
}

function isNetworkFailure(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && error.name === "TimeoutError")
  );
}

export function getProviderAdapter(providerId: ProviderId): ProviderAdapter {
  const adapter = (
    PROVIDER_REGISTRY as Partial<Record<string, ProviderAdapter>>
  )[providerId];
  if (!adapter) {
    throw new ProviderConfigurationError(
      `Unsupported model provider "${providerId}".`,
    );
  }
  return adapter;
}

export function validateProviderConnection(
  connection: ProviderConnection,
): void {
  if (!PROVIDER_IDS.includes(connection.providerId)) {
    throw new ProviderConfigurationError(
      `Unsupported model provider "${connection.providerId}".`,
    );
  }
  if (!API_FORMAT_IDS.includes(connection.apiFormat)) {
    throw new ProviderConfigurationError(
      `Unsupported API format "${connection.apiFormat}".`,
    );
  }

  assertHttpEndpoint(connection.baseUrl);
  const provider = getProvider(connection.providerId);
  if (provider.requiresApiKey && !connection.apiKey?.trim()) {
    throw new ProviderConfigurationError(
      `${provider.label} requires an API key.`,
    );
  }

  if (connection.providerId === "custom") {
    if (connection.apiFormat === "auto") {
      throw new ProviderConfigurationError(
        "Custom providers require an explicit API format.",
      );
    }
  } else if (connection.apiFormat !== "auto") {
    throw new ProviderConfigurationError(
      `${connection.providerId} manages its API format automatically.`,
    );
  }

  getProviderAdapter(connection.providerId).validateConnection?.(connection);
}

export function validateProviderModelConfig(config: ProviderModelConfig): void {
  validateProviderConnection(config);
  if (!config.model?.trim()) {
    throw new ProviderConfigurationError("Model is required.");
  }
  if (
    config.providerOptions != null &&
    (typeof config.providerOptions !== "object" ||
      Array.isArray(config.providerOptions))
  ) {
    throw new ProviderConfigurationError(
      "Provider options must be a JSON object.",
    );
  }
  getProviderAdapter(config.providerId).validateModelConfig?.(config);
}

function assertHttpEndpoint(baseUrl: string): void {
  let endpoint: URL;
  try {
    endpoint = new URL(baseUrl);
  } catch {
    throw new ProviderConfigurationError(
      "Endpoint must be an absolute HTTP or HTTPS URL.",
    );
  }
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
    throw new ProviderConfigurationError("Endpoint must use HTTP or HTTPS.");
  }
}
