/** How long each side has spoken in the calls of a chat, and how fast. */

import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { wordsPerMinute, type SpeakingTimes } from "@overtchat/shared/chat-times";
import { db } from "@/lib/db/client";
import { chatGenerations, messages, voiceSpeaking } from "@/lib/db/schema";
import { countWords } from "@/lib/usage/words";

/** One turn of a call, with how long each side spoke in milliseconds. */
export type SpokenTurn = {
  /** The user message's ID. */
  id: string;
  userMs: number;
  assistantMs: number;
  /** The message was typed during the call, so its words weren't spoken. */
  typed?: true;
  /** The reply was stopped before its end, so not all its words were spoken. */
  cut?: true;
};

/**
 * What a client has measured in a call so far. `userMs` and `assistantMs` are
 * the totals, in milliseconds.
 */
export type SpokenInCall = {
  sessionId: string;
  chatId: string;
  userMs: number;
  assistantMs: number;
  turns: SpokenTurn[];
};

/** How many ids go into one query, so that it stays under SQLite's limit. */
const IDS_PER_QUERY = 500;

/**
 * When more counts than this are remembered, all are forgotten. They can be
 * counted again.
 */
const MAX_REMEMBERED = 20_000;

/**
 * The counted words by message id. Counting words is slow, and most messages
 * never change again. The length of the stored message tells whether it did; an
 * edit that keeps the exact length isn't noticed.
 */
const remembered = new Map<string, { length: number; words: number }>();

/**
 * Keeps the totals of a call so far.
 *
 * Each call has one row, which every request replaces with newer totals.
 * Requests can overtake each other, so an older one must not win: all numbers
 * only grow during a call, and a request is ignored if any of them is smaller
 * than what is stored.
 *
 * @param call - The totals. The caller has checked that the call and the chat
 *   belong to the person.
 * @returns When it is stored or ignored.
 */
export async function saveSpokenInCall(call: SpokenInCall): Promise<void> {
  const { sessionId, chatId, ...totals } = call;
  await db
    .insert(voiceSpeaking)
    .values({ sessionId, chatId, ...totals })
    .onConflictDoUpdate({
      target: voiceSpeaking.sessionId,
      set: totals,
      // A slow request may arrive after a newer one, and all of these only grow.
      setWhere: sql`${voiceSpeaking.userMs} <= ${totals.userMs} and ${voiceSpeaking.assistantMs} <= ${totals.assistantMs} and json_array_length(${voiceSpeaking.turns}) <= ${totals.turns.length}`,
    });
}

/**
 * Adds up a chat's calls. Those before this was measured are left out. The pace
 * comes only from messages that are still as they were spoken, and from replies
 * that were heard to the end.
 *
 * Times and pace have different rules on purpose. All measured time counts as
 * time. For the pace, words and time must belong together: a message that was
 * edited has words that nobody said in that time, and a reply that was cut
 * short has words that nobody heard.
 *
 * @param chatId - The chat. The caller has checked that it belongs to the
 *   person.
 * @returns Both totals in milliseconds and both paces in words per minute, each
 *   missing if there is too little to go by; or undefined for a chat without a
 *   measured call.
 */
export async function getSpeakingTimes(
  chatId: string,
): Promise<SpeakingTimes | undefined> {
  const calls = await db
    .select()
    .from(voiceSpeaking)
    .where(eq(voiceSpeaking.chatId, chatId));
  if (calls.length === 0) return undefined;

  const spoken = calls.flatMap((call) => call.turns);
  const replies = await spokenReplies(chatId, spoken.map(({ id }) => id));
  const words = await wordsOf(chatId, [...replies.keys(), ...replies.values()]);
  const user = { words: 0, ms: 0 };
  const assistant = { words: 0, ms: 0 };
  for (const turn of spoken) {
    add(user, turn.typed ? undefined : words.get(turn.id), turn.userMs);
    const replyId = replies.get(turn.id);
    add(assistant, turn.cut || !replyId ? undefined : words.get(replyId), turn.assistantMs);
  }

  return {
    userMs: calls.reduce((sum, call) => sum + call.userMs, 0),
    assistantMs: calls.reduce((sum, call) => sum + call.assistantMs, 0),
    userWordsPerMinute: wordsPerMinute(user.words, user.ms),
    assistantWordsPerMinute: wordsPerMinute(assistant.words, assistant.ms),
  };
}

/**
 * Adds one turn to a pace, unless its words or its time are unknown. One
 * without the other would shift the average.
 *
 * @param pace - The sum so far, which is changed.
 * @param words - The turn's words; undefined leaves the turn out.
 * @param ms - How long they took, in milliseconds.
 */
function add(pace: { words: number; ms: number }, words: number | undefined, ms: number): void {
  if (!words || ms === 0) return;
  pace.words += words;
  pace.ms += ms;
}

/**
 * The reply that each spoken message got, without messages that were edited
 * since.
 *
 * A spoken message has the same id as the request that was made for it, which
 * leads to the reply. An edit gives a message a new time, so one that is newer
 * than the end of its own reply was edited afterwards.
 *
 * @param chatId - The chat.
 * @param ids - The spoken messages.
 * @returns The reply's id for each message that still counts. It is empty when
 *   the message counts and its reply doesn't, and a message is missing if it
 *   was edited, deleted, or never led to a request.
 */
async function spokenReplies(
  chatId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const replies = new Map<string, string>();
  for (const some of inGroups(ids)) {
    const rows = await db
      .select({ id: messages.id, replyId: chatGenerations.responseMessageId })
      .from(messages)
      .innerJoin(
        chatGenerations,
        and(
          eq(chatGenerations.clientRequestId, messages.id),
          eq(chatGenerations.chatId, chatId),
          sql`${messages.createdAt} <= coalesce(${chatGenerations.completedAt}, ${messages.createdAt})`,
        ),
      )
      .where(and(eq(messages.chatId, chatId), inArray(messages.id, some)));
    for (const { id, replyId } of rows) replies.set(id, replyId ?? "");
  }

  // "Continue" adds words to a reply that nobody spoke. Such a reply has more
  // than one request.
  for (const some of inGroups([...replies.values()].filter(Boolean))) {
    const continued = await db
      .select({ replyId: chatGenerations.responseMessageId })
      .from(chatGenerations)
      .where(and(eq(chatGenerations.chatId, chatId), inArray(chatGenerations.responseMessageId, some)))
      .groupBy(chatGenerations.responseMessageId)
      .having(sql`count(*) > 1`);
    const ids = new Set(continued.map(({ replyId }) => replyId));
    for (const [id, replyId] of replies) if (ids.has(replyId)) replies.set(id, "");
  }
  return replies;
}

/**
 * Counts the words of messages.
 *
 * The lengths are read first, which is cheap. Only messages that aren't
 * remembered with the same length are loaded and counted.
 *
 * @param chatId - The chat the messages are in.
 * @param ids - The messages; empty ids are passed over.
 * @returns The words by message id. A message that no longer exists is missing.
 */
async function wordsOf(chatId: string, ids: string[]): Promise<Map<string, number>> {
  const words = new Map<string, number>();
  const unknown: string[] = [];
  for (const some of inGroups(ids)) {
    const rows = await db
      .select({ id: messages.id, length: sql<number>`length(${messages.parts})` })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), inArray(messages.id, some)));
    for (const { id, length } of rows) {
      const known = remembered.get(id);
      if (known?.length === length) words.set(id, known.words);
      else unknown.push(id);
    }
  }
  if (remembered.size > MAX_REMEMBERED) remembered.clear();

  for (const some of inGroups(unknown)) {
    const rows = await db
      .select({ id: messages.id, parts: messages.parts, length: sql<number>`length(${messages.parts})` })
      .from(messages)
      .where(and(eq(messages.chatId, chatId), inArray(messages.id, some)));
    for (const { id, parts, length } of rows) {
      const count = countWords(parts);
      words.set(id, count);
      remembered.set(id, { length, words: count });
    }
  }
  return words;
}

/**
 * Splits ids into groups that fit into one query, and leaves out empty ones.
 *
 * @param ids - Any number of ids.
 * @returns The groups, none of them empty.
 */
function inGroups(ids: string[]): string[][] {
  const wanted = ids.filter(Boolean);
  return Array.from({ length: Math.ceil(wanted.length / IDS_PER_QUERY) }, (_, group) =>
    wanted.slice(group * IDS_PER_QUERY, (group + 1) * IDS_PER_QUERY));
}
