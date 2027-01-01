/**
 * How long a provider keeps a chat in its cache. While it does, a message costs
 * little; afterwards the whole chat is paid for again.
 */

import "server-only";
import { getModelConfig, listModelConfigs, modelConfigForUser } from "@/lib/db/modelConfigs";
import { getLastChatModel } from "@/lib/db/usage";
import { createConfiguredLanguageModel } from "@/lib/providers/server/registry";
import type { PromptCacheStrategy } from "@/lib/providers/server/types";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The times that the countdown and the list of breaks are worked out from. */
export type CacheLifetime = {
  /** How long the chosen cache keeps a conversation after its last use. */
  lastsMs: number;
  /**
   * How long the provider's usual cache does. Breaks are measured against this
   * one, because they show whether a longer cache is worth its price.
   */
  breakAfterMs: number;
  /** Another model gave the last reply, and models don't share a cache. */
  cold?: boolean;
};

/**
 * Translates a model's way of caching into times.
 *
 * OpenAI keeps a chat for 30 minutes, or for 12 hours if that was set in the
 * model's options; Anthropic for 5 minutes, or an hour. Each use starts the
 * time again.
 *
 * @param strategy - How the model caches, as its provider's adapter reports it.
 * @returns The times, or undefined for a provider whose cache isn't known. The
 *   clients then show no countdown, which is better than a wrong one.
 */
export function cacheLifetime(
  strategy: PromptCacheStrategy | undefined,
): CacheLifetime | undefined {
  if (strategy?.kind === "openai") {
    const usual = 30 * MINUTE_MS;
    return {
      lastsMs: strategy.ttl === "12h" ? 12 * HOUR_MS : usual,
      breakAfterMs: usual,
    };
  }
  if (strategy?.kind === "anthropic") {
    const usual = 5 * MINUTE_MS;
    return {
      lastsMs: strategy.cacheControl.ttl === "1h" ? HOUR_MS : usual,
      breakAfterMs: usual,
    };
  }
  return undefined;
}

/**
 * Finds the times for the model that a chat will use next.
 *
 * That is the model chosen in the chat. A router chooses only when a message
 * arrives, so the model that gave the last reply stands in for it.
 *
 * If another model gave the last reply, the chosen one has nothing in its
 * cache, however recent the reply is. The result then says `cold`.
 *
 * The model is set up as for a real request, because only then is it known how
 * it caches; nothing is sent. The person's own key is used where a model needs
 * one, since without a key the setup fails.
 *
 * @param chat - The chat and the model chosen in it.
 * @param userId - The chat's owner.
 * @returns The times, or undefined when the chat has no model, the model is
 *   gone or not fully set up, a router hasn't answered yet, or the cache isn't
 *   known.
 */
export async function cacheLifetimeOfChat(
  chat: { id: string; modelConfigId: string | null },
  userId: string,
): Promise<CacheLifetime | undefined> {
  const chosen = chat.modelConfigId
    ? await getModelConfig(chat.modelConfigId)
    : undefined;
  if (!chosen) return undefined;

  const last = await getLastChatModel(chat.id);
  /**
   * Whether a stored model gave the chat's last reply. Replies remember their
   * provider and the model's name, and not which entry of the list was used.
   *
   * @param config - The stored model.
   */
  const gaveLastReply = (config: { providerId: string; model: string }) =>
    config.providerId === last?.providerId && config.model === last.model;
  // A router has no cache of its own. It will probably pick the same model again.
  const config = chosen.router
    ? (await listModelConfigs()).find(gaveLastReply)
    : chosen;
  if (!config) return undefined;

  try {
    const lifetime = cacheLifetime(
      createConfiguredLanguageModel({
        ...modelConfigForUser(config, userId),
        chatId: chat.id,
        supportsImageInput: false,
      }).promptCacheStrategy,
    );
    return lifetime && last && !gaveLastReply(config)
      ? { ...lifetime, cold: true }
      : lifetime;
  } catch {
    // Such as a model that lacks its key. The other numbers are still right.
    return undefined;
  }
}
