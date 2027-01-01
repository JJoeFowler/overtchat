import "server-only";
import { and, asc, desc, eq, gte, isNotNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { chatGenerations, generationUsage, messages, user } from "@/lib/db/schema";
import {
  costPerTurn,
  summarizeTurnCosts,
  TURN_WORDS_WINDOW,
  type TurnCosts,
} from "@overtchat/shared/turn-costs";
import { findBreaks, type CacheTimes } from "@overtchat/shared/chat-times";
import type { CacheLifetime } from "@/lib/chat/cache-lifetime";
import type { UsageTotals } from "@/lib/usage/types";
import { averageWords } from "@/lib/usage/words";

export type { UsageTotals } from "@/lib/usage/types";

export type UsageRange = {
  from?: Date;
  to?: Date;
};

export type UsageLeaderboardEntry = UsageTotals & {
  userId: string;
  name: string;
  image: string | null;
};

export type DailyUsage = UsageTotals & {
  date: string;
};

export type ModelUsage = UsageTotals & {
  providerId: string;
  model: string;
};

export type UsageMember = {
  id: string;
  name: string;
  image: string | null;
  createdAt: Date;
};

const effectiveTotalTokens = sql`
  coalesce(
    ${generationUsage.totalTokens},
    coalesce(${generationUsage.inputTokens}, 0)
      + coalesce(${generationUsage.outputTokens}, 0)
  )
`;

function rangeConditions(range: UsageRange): SQL[] {
  return [
    eq(generationUsage.context, "chat"),
    ...(range.from ? [gte(generationUsage.occurredAt, range.from)] : []),
    ...(range.to ? [lt(generationUsage.occurredAt, range.to)] : []),
  ];
}

function aggregateUsage() {
  return {
    generations: sql<number>`count(${generationUsage.id})`,
    pricedGenerations:
      sql<number>`count(${generationUsage.totalCostNanoUsd})`,
    inputTokens: sql<number>`coalesce(sum(${generationUsage.inputTokens}), 0)`,
    uncachedInputTokens:
      sql<number>`coalesce(sum(${generationUsage.uncachedInputTokens}), 0)`,
    outputTokens:
      sql<number>`coalesce(sum(${generationUsage.outputTokens}), 0)`,
    cacheReadTokens:
      sql<number>`coalesce(sum(${generationUsage.cacheReadTokens}), 0)`,
    cacheWriteTokens:
      sql<number>`coalesce(sum(${generationUsage.cacheWriteTokens}), 0)`,
    totalTokens: sql<number>`coalesce(sum(${effectiveTotalTokens}), 0)`,
    inputCostNanoUsd:
      sql<number>`coalesce(sum(${generationUsage.inputCostNanoUsd}), 0)`,
    outputCostNanoUsd:
      sql<number>`coalesce(sum(${generationUsage.outputCostNanoUsd}), 0)`,
    cacheReadCostNanoUsd:
      sql<number>`coalesce(sum(${generationUsage.cacheReadCostNanoUsd}), 0)`,
    cacheWriteCostNanoUsd:
      sql<number>`coalesce(sum(${generationUsage.cacheWriteCostNanoUsd}), 0)`,
    totalCostNanoUsd:
      sql<number>`coalesce(sum(${generationUsage.totalCostNanoUsd}), 0)`,
  };
}

export async function listUsageLeaderboard(
  range: UsageRange = {},
): Promise<UsageLeaderboardEntry[]> {
  const totals = aggregateUsage();
  return db
    .select({
      userId: user.id,
      name: user.name,
      image: user.image,
      ...totals,
    })
    .from(user)
    .leftJoin(
      generationUsage,
      and(eq(generationUsage.userId, user.id), ...rangeConditions(range)),
    )
    .groupBy(user.id)
    .orderBy(desc(totals.totalTokens), asc(user.name));
}

export async function listUserModelUsage(
  userId: string,
  range: UsageRange = {},
): Promise<ModelUsage[]> {
  const totals = aggregateUsage();
  return db
    .select({
      providerId: generationUsage.providerId,
      model: generationUsage.model,
      ...totals,
    })
    .from(generationUsage)
    .where(
      and(eq(generationUsage.userId, userId), ...rangeConditions(range)),
    )
    .groupBy(generationUsage.providerId, generationUsage.model)
    .orderBy(desc(totals.generations), desc(totals.totalTokens));
}

export async function getChatUsageTotals(
  chatId: string,
  userId: string,
  context: "chat" | "image" = "chat",
): Promise<UsageTotals> {
  const [totals] = await db
    .select(aggregateUsage())
    .from(generationUsage)
    .where(
      and(
        eq(generationUsage.chatId, chatId),
        eq(generationUsage.userId, userId),
        eq(generationUsage.context, context),
      ),
    );
  return totals;
}

/**
 * The latest messages from one side of a chat, newest first. Their average
 * length is shown, and a few are enough for that.
 *
 * @param chatId - The chat.
 * @param role - Which side: the person or the model.
 * @returns The query with the parts of up to `TURN_WORDS_WINDOW` messages.
 */
function latestParts(chatId: string, role: "user" | "assistant") {
  return db
    .select({ parts: messages.parts })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.role, role)))
    .orderBy(desc(messages.createdAt))
    .limit(TURN_WORDS_WINDOW);
}

/**
 * Counts a chat's turns and works out their cost, its change, and their length.
 *
 * A turn is one message of the person and everything that answers it. So the
 * replies are given to the turns by time, in `costPerTurn`. Replies without a
 * known price are left out, or they would count as free. Titles and images
 * aren't part of a turn's cost.
 *
 * @param chatId - The chat. The caller checks that it belongs to the person.
 * @param userId - The person, whose own usage counts.
 * @returns The summary, with the average words of the latest messages of each
 *   side.
 */
export async function getChatTurnCosts(
  chatId: string,
  userId: string,
): Promise<TurnCosts> {
  const [sent, replies, userMessages, assistantMessages] = await Promise.all([
    db
      .select({ at: messages.createdAt })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
      .orderBy(asc(messages.createdAt)),
    db
      .select({
        endedAt: generationUsage.occurredAt,
        cost: generationUsage.totalCostNanoUsd,
      })
      .from(generationUsage)
      .where(
        and(
          eq(generationUsage.chatId, chatId),
          eq(generationUsage.userId, userId),
          eq(generationUsage.context, "chat"),
          isNotNull(generationUsage.totalCostNanoUsd),
        ),
      )
      .orderBy(asc(generationUsage.occurredAt)),
    latestParts(chatId, "user"),
    latestParts(chatId, "assistant"),
  ]);
  return {
    ...summarizeTurnCosts(
      sent.length,
      costPerTurn(
        sent.map(({ at }) => at.getTime()),
        replies.map(({ endedAt, cost }) => ({
          endedAt: endedAt.getTime(),
          costNanoUsd: cost ?? 0,
        })),
      ),
    ),
    words: {
      user: averageWords(userMessages.map(({ parts }) => parts)),
      assistant: averageWords(assistantMessages.map(({ parts }) => parts)),
    },
  };
}

/**
 * The model that gave a chat's last finished reply. With automatic routing that
 * can differ from message to message, so it is read from the recorded usage.
 *
 * @param chatId - The chat.
 * @returns The provider and the model, or undefined before the first reply.
 */
export async function getLastChatModel(
  chatId: string,
): Promise<{ providerId: string; model: string } | undefined> {
  const [last] = await db
    .select({
      providerId: generationUsage.providerId,
      model: generationUsage.model,
    })
    .from(generationUsage)
    .where(
      and(
        eq(generationUsage.chatId, chatId),
        eq(generationUsage.context, "chat"),
      ),
    )
    .orderBy(desc(generationUsage.occurredAt))
    .limit(1);
  return last;
}

/**
 * How long a chat's cache still lasts, and the breaks that outlasted it. A
 * stopped reply counts as well, because the model had read the conversation.
 * A failed one may never have reached the model.
 */
export async function getChatCacheTimes(
  chatId: string,
  userId: string,
  lifetime: CacheLifetime,
  now = Date.now(),
): Promise<CacheTimes | undefined> {
  const rows = await db
    .select({
      startedAt: chatGenerations.startedAt,
      completedAt: chatGenerations.completedAt,
    })
    .from(chatGenerations)
    .where(
      and(
        eq(chatGenerations.chatId, chatId),
        eq(chatGenerations.userId, userId),
        ne(chatGenerations.status, "error"),
      ),
    )
    .orderBy(asc(chatGenerations.startedAt));
  const replies = rows.map(({ startedAt, completedAt }) => ({
    startedAt: startedAt.getTime(),
    endedAt: completedAt?.getTime() ?? now,
  }));
  const last = replies.at(-1);
  if (!last) return undefined;

  return {
    // The cache is read when a reply starts, so its time runs from there.
    remainingMs: lifetime.cold
      ? 0
      : Math.max(0, last.startedAt + lifetime.lastsMs - now),
    breakAfterMs: lifetime.breakAfterMs,
    breaksMs: findBreaks(replies, lifetime.breakAfterMs),
  };
}

export async function getUserUsageTotals(
  userId: string,
  range: UsageRange = {},
): Promise<UsageTotals> {
  const [totals] = await db
    .select(aggregateUsage())
    .from(generationUsage)
    .where(
      and(eq(generationUsage.userId, userId), ...rangeConditions(range)),
    );
  return totals;
}

export async function getUsageMember(
  userId: string,
): Promise<UsageMember | null> {
  const [member] = await db
    .select({
      id: user.id,
      name: user.name,
      image: user.image,
      createdAt: user.createdAt,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return member ?? null;
}

export async function getUsageTrackingStart(
  userId?: string,
): Promise<Date | null> {
  const [row] = await db
    .select({
      occurredAt:
        sql`min(${generationUsage.occurredAt})`.mapWith(
          generationUsage.occurredAt,
        ),
    })
    .from(generationUsage)
    .where(
      and(
        eq(generationUsage.context, "chat"),
        ...(userId ? [eq(generationUsage.userId, userId)] : []),
      ),
    );
  return row.occurredAt;
}

export async function listUserDailyUsage(
  userId: string,
  {
    timeZone,
    ...range
  }: UsageRange & { timeZone: string },
): Promise<DailyUsage[]> {
  const rows = await db
    .select({
      occurredAt: generationUsage.occurredAt,
      inputTokens: generationUsage.inputTokens,
      uncachedInputTokens: generationUsage.uncachedInputTokens,
      outputTokens: generationUsage.outputTokens,
      cacheReadTokens: generationUsage.cacheReadTokens,
      cacheWriteTokens: generationUsage.cacheWriteTokens,
      totalTokens: sql<number>`${effectiveTotalTokens}`,
      inputCostNanoUsd: generationUsage.inputCostNanoUsd,
      outputCostNanoUsd: generationUsage.outputCostNanoUsd,
      cacheReadCostNanoUsd: generationUsage.cacheReadCostNanoUsd,
      cacheWriteCostNanoUsd: generationUsage.cacheWriteCostNanoUsd,
      totalCostNanoUsd: generationUsage.totalCostNanoUsd,
    })
    .from(generationUsage)
    .where(
      and(eq(generationUsage.userId, userId), ...rangeConditions(range)),
    )
    .orderBy(asc(generationUsage.occurredAt));

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const byDate = new Map<string, DailyUsage>();

  for (const row of rows) {
    const parts = Object.fromEntries(
      formatter
        .formatToParts(row.occurredAt)
        .filter(({ type }) => type === "year" || type === "month" || type === "day")
        .map(({ type, value }) => [type, value]),
    );
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const current = byDate.get(date) ?? {
      date,
      generations: 0,
      pricedGenerations: 0,
      inputTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      inputCostNanoUsd: 0,
      outputCostNanoUsd: 0,
      cacheReadCostNanoUsd: 0,
      cacheWriteCostNanoUsd: 0,
      totalCostNanoUsd: 0,
    };
    current.generations += 1;
    current.pricedGenerations += row.totalCostNanoUsd === null ? 0 : 1;
    current.inputTokens += row.inputTokens ?? 0;
    current.uncachedInputTokens += row.uncachedInputTokens ?? 0;
    current.outputTokens += row.outputTokens ?? 0;
    current.cacheReadTokens += row.cacheReadTokens ?? 0;
    current.cacheWriteTokens += row.cacheWriteTokens ?? 0;
    current.totalTokens += row.totalTokens;
    current.inputCostNanoUsd += row.inputCostNanoUsd ?? 0;
    current.outputCostNanoUsd += row.outputCostNanoUsd ?? 0;
    current.cacheReadCostNanoUsd += row.cacheReadCostNanoUsd ?? 0;
    current.cacheWriteCostNanoUsd += row.cacheWriteCostNanoUsd ?? 0;
    current.totalCostNanoUsd += row.totalCostNanoUsd ?? 0;
    byDate.set(date, current);
  }

  return [...byDate.values()];
}
