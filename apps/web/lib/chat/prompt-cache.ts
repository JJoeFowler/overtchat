import { createHash } from "node:crypto";
import type { ModelMessage, SystemModelMessage } from "ai";
import type { SharedV4ProviderOptions as ProviderOptions } from "@ai-sdk/provider";
import type { AnthropicCacheControl } from "@/lib/providers/server/types";

const DEFAULT_ANTHROPIC_CACHE_CONTROL: AnthropicCacheControl = {
  type: "ephemeral",
};

/**
 * Add Anthropic's AI SDK cache breakpoint without changing the prompt text.
 */
export function markAnthropicCacheBoundary<T extends ModelMessage>(
  message: T,
  cacheControl: AnthropicCacheControl = DEFAULT_ANTHROPIC_CACHE_CONTROL,
): T {
  return {
    ...message,
    providerOptions: {
      ...message.providerOptions,
      anthropic: {
        ...message.providerOptions?.anthropic,
        cacheControl,
      },
    },
  };
}

/**
 * Mark the latest user message. Anthropic writes the growing conversation
 * through that turn, so the next request can reuse the complete prior prefix
 * while the prompt itself remains append-only and byte-for-byte unchanged.
 */
export function markAnthropicConversationCacheBoundary(
  messages: ModelMessage[],
  cacheControl?: AnthropicCacheControl,
): ModelMessage[] {
  const boundaryIndex = messages.findLastIndex(
    (message) => message.role === "user",
  );
  if (boundaryIndex < 0) return messages;

  return messages.map((message, index) =>
    index === boundaryIndex
      ? markAnthropicCacheBoundary(message, cacheControl)
      : message,
  );
}

/** Mark the stable tools + system prefix for Anthropic prompt caching. */
export function markAnthropicSystemCacheBoundary(
  message: SystemModelMessage,
  cacheControl?: AnthropicCacheControl,
): SystemModelMessage {
  return markAnthropicCacheBoundary(message, cacheControl);
}

/** Add a stable per-chat routing key without overriding an admin setting. */
export function withOpenAIPromptCacheKey(
  providerOptions: ProviderOptions | undefined,
  cacheKey: string,
): ProviderOptions {
  const configuredCacheKey = providerOptions?.openai?.promptCacheKey;
  return {
    ...providerOptions,
    openai: {
      ...providerOptions?.openai,
      promptCacheKey:
        configuredCacheKey !== undefined ? configuredCacheKey : cacheKey,
    },
  };
}

/**
 * Forbid tools for one request while leaving them in the cached prompt.
 *
 * The list of tools stands at the start of a request. Taking one out for a
 * spoken message would change that start, and OpenAI would charge the whole
 * chat again, and once more when the person types. This setting isn't part of
 * the start, so the list can stay the same.
 *
 * @param providerOptions - The options so far, which aren't changed.
 * @param toolNames - The tools the model may use this time, at least one. The
 *   model still decides whether to use any.
 * @returns The options with the setting for OpenAI added.
 */
export function withOpenAIAllowedTools(
  providerOptions: ProviderOptions | undefined,
  toolNames: string[],
): ProviderOptions {
  return {
    ...providerOptions,
    openai: {
      ...providerOptions?.openai,
      allowedTools: { toolNames, mode: "auto" },
    },
  };
}

/** Keep client-supplied chat IDs out of provider routing metadata. */
export function promptCacheKeyForChat(chatId: string): string {
  const digest = createHash("sha256").update(chatId).digest("base64url");
  return `chat:${digest}`;
}

/**
 * Whether requests go to OpenAI itself, and not to a gateway that imitates it.
 *
 * Some settings are only known to OpenAI, and a gateway could refuse a request
 * because of them. The name of the host is compared, not the whole address. It
 * must be "api.openai.com" or end in ".api.openai.com", so
 * "api.openai.com.example.com" doesn't pass.
 *
 * @param baseUrl - The address in the model's settings. None means OpenAI's
 *   own.
 * @returns False for any other host and for an address that can't be read.
 */
export function isOpenAIHost(baseUrl: string | null | undefined): boolean {
  if (!baseUrl) return true;
  if (!URL.canParse(baseUrl)) return false;
  const { hostname } = new URL(baseUrl);
  // Regional addresses look like eu.api.openai.com.
  return hostname === "api.openai.com" || hostname.endsWith(".api.openai.com");
}
