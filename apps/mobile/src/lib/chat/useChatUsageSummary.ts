import { useMemo } from "react";
import type { UIMessage } from "ai";
import {
  getContextMeterValues,
  type ContextMeterValues,
} from "@overtchat/shared/context-meter";
import { readMessageStats } from "@overtchat/shared/message-stats";
import {
  overTurnCostLimits,
  type TurnCosts,
} from "@overtchat/shared/turn-costs";
import {
  cacheOnDevice,
  type CacheOnDevice,
  type SpeakingTimes,
} from "@overtchat/shared/chat-times";
import type { UsageTotals } from "@overtchat/shared/usage";
import { useChatPreferences } from "@/lib/chatPreferences";
import { useChatUsageTotals } from "@/lib/queries/chatUsage";

export interface ChatUsageSummary {
  /** Context-window usage measured at the last response. */
  context?: ContextMeterValues;
  /** Chat generations, present when any of them has a recorded price. */
  session?: UsageTotals;
  /** Image operations, present when any of them has a recorded price. */
  images?: UsageTotals;
  /** Turns so far and what they cost, present once a message was sent. */
  turns?: TurnCosts;
  /**
   * How long both sides spoke in calls, present once a call was timed. Worked
   * out by the server, so it survives a restart of the app.
   */
  speaking?: SpeakingTimes;
  /**
   * When the model's cache runs out, on this phone's clock, and the breaks that
   * outlasted it.
   */
  cache?: CacheOnDevice;
  /** Which of the person's own cost limits the chat has passed. */
  overLimit?: { average: boolean; rise: boolean };
}

/**
 * Gathers what the button at the top of a chat and its details show: how full
 * the context is, from the newest assistant message that reported it, and what
 * the server has recorded for the chat, which is its cost, turns, speaking
 * times and cache.
 *
 * The device's settings decide what is asked for: without the context meter,
 * that part is missing, and without the session cost, the server isn't asked at
 * all. A chat that isn't saved yet has nothing recorded either.
 *
 * The server sends how long the cache still lasts, not when it ends, because
 * its clock and the phone's can differ. The time is added to the moment the
 * answer arrived. An older server leaves out what it doesn't know, and then it
 * is missing here too.
 *
 * The result is referentially stable until a reading, the totals or a limit
 * changes, so it is safe to list as a navigation-options dependency.
 *
 * @param chatId - The chat on the screen.
 * @param persisted - Whether the server has the chat.
 * @param messages - Its messages, for the context reading.
 * @param contextWindow - The model's limit in tokens. Without it, the one
 *   reported with the message is used.
 * @returns `undefined` when there is no context, cost or turn to show. Speaking
 *   times or a cache alone don't count.
 */
export function useChatUsageSummary({
  chatId,
  persisted,
  messages,
  contextWindow,
}: {
  chatId: string;
  persisted: boolean;
  messages: UIMessage[];
  contextWindow?: number;
}): ChatUsageSummary | undefined {
  const prefs = useChatPreferences();
  const costEnabled = persisted && prefs.sessionCost;
  const totals = useChatUsageTotals(chatId, costEnabled);
  const stats = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message.role !== "assistant") continue;
      const read = readMessageStats(message);
      if (read?.contextTokens !== undefined) return read;
    }
    return undefined;
  }, [messages]);
  const contextTokens = prefs.contextMeter ? stats?.contextTokens : undefined;
  const window = contextWindow ?? stats?.contextWindow;
  const data = costEnabled ? totals.data : undefined;
  const receivedAt = totals.dataUpdatedAt;
  const { averageCostLimit, costRiseLimit } = prefs;
  return useMemo(() => {
    const context =
      contextTokens !== undefined
        ? getContextMeterValues(contextTokens, window)
        : undefined;
    const session = data?.usage.pricedGenerations ? data.usage : undefined;
    const images = data?.images?.pricedGenerations ? data.images : undefined;
    const turns = data?.turns?.turns ? data.turns : undefined;
    if (!context && !session && !images && !turns) return undefined;
    const overLimit = overTurnCostLimits(turns, {
      averageCents: averageCostLimit,
      riseCents: costRiseLimit,
    });
    const cache = data?.cache && cacheOnDevice(data.cache, receivedAt);
    return {
      context,
      session,
      images,
      turns,
      speaking: data?.speaking,
      cache,
      overLimit,
    };
  }, [contextTokens, window, data, receivedAt, averageCostLimit, costRiseLimit]);
}
