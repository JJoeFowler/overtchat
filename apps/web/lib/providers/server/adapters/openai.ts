import "server-only";
import { listOpenAIModels } from "@/lib/providers/server/http";
import { applyOpenAIReasoningLevel } from "@/lib/providers/server/adapters/cloud-reasoning";
import { catalogCapabilitiesFor } from "@/lib/providers/server/model-catalog";
import {
  wantsLongOpenAICache,
  withoutLongOpenAICache,
} from "@/lib/providers/server/openai-long-cache";
import { createOpenAIResponsesModel } from "@/lib/providers/server/transports";
import type { ProviderAdapter } from "@/lib/providers/server/types";

export const openAIAdapter: ProviderAdapter = {
  id: "openai",
  acceptsReasoningLevel: true,
  /**
   * Connects to a model through OpenAI's Responses API.
   *
   * The 12-hour cache takes a detour: the option is noticed here, taken out of
   * the options, which the SDK would refuse, and written into the request by
   * the transport. See `openai-long-cache.ts`.
   *
   * @param config - The model's settings.
   * @returns The model, the options that it starts with, which the
   *   administrator's own options replace, and how the options are changed for
   *   the SDK.
   */
  createLanguageModel(config) {
    return {
      model: createOpenAIResponsesModel({
        providerName: "openai",
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        headers: config.headers,
        model: config.model,
        longPromptCache: wantsLongOpenAICache(config.providerOptions),
      }),
      providerOptionsKey: "openai",
      // Replies are sent back in full instead of by the ID of OpenAI's copy.
      // OpenAI keeps no copy of a reply that was cut off, so its ID would make
      // every later message in that chat fail.
      defaultProviderOptions: {
        store: false,
        // Without a copy, reasoning can only be sent back encrypted. The SDK
        // asks for that by itself only for the model names it knows.
        ...(catalogCapabilitiesFor("openai", config.model)?.reasoning
          ? { include: ["reasoning.encrypted_content"] }
          : {}),
      },
      transformProviderOptions: (options) =>
        applyOpenAIReasoningLevel(
          withoutLongOpenAICache(options),
          config.reasoningLevel,
        ),
      promptCacheKind: "openai",
    };
  },
  listModels(connection) {
    return listOpenAIModels(
        connection.baseUrl,
        connection.apiKey,
        connection.headers,
      );
  },
};
