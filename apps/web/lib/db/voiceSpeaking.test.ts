/**
 * Checks the speaking times and the words per minute of calls, with a real
 * database that has the app's own migrations.
 *
 * The words per minute are easily wrong without anybody seeing it. So each test
 * makes the words that must not count far more numerous than the others.
 */

import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import path from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { SpokenTurn } from "./voiceSpeaking";

vi.mock("server-only", () => ({}));
const fixture = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./client", () => fixture);

const raw = new Database(":memory:");
raw.pragma("foreign_keys = ON");
fixture.db = drizzle(raw);
migrate(fixture.db as ReturnType<typeof drizzle>, {
  migrationsFolder: path.resolve("drizzle"),
});
const { getSpeakingTimes, saveSpokenInCall } = await import("./voiceSpeaking");

// In milliseconds.
const MINUTE = 60_000;
// A call without any turns, for tests that only need the totals.
const call = { sessionId: "call", chatId: "chat", turns: [] };

// How many messages there are, which also serves as their time.
let messages = 0;
/**
 * Stores a message in the test chat.
 *
 * @param id - Its id.
 * @param role - "user" or "assistant".
 * @param words - How many words it has.
 */
function add(id: string, role: string, words: number) {
  raw
    .prepare(
      "INSERT INTO messages (id, chat_id, role, parts, created_at) VALUES (?, 'chat', ?, ?, ?)",
    )
    .run(
      id,
      role,
      JSON.stringify([{ type: "text", text: "word ".repeat(words) }]),
      messages++,
    );
}

afterAll(() => raw.close());
beforeEach(() => {
  messages = 0;
  raw.exec(`DELETE FROM chats; DELETE FROM user;
    INSERT INTO user (id, name, email) VALUES ('owner', 'Owner', 'owner@example.test');
    INSERT INTO chats (id, user_id, title, kind) VALUES ('chat', 'owner', 'Walk', 'text');`);
});

/**
 * The client sends its totals again and again. If they were added up, a call
 * would seem many times as long; if the last to arrive always won, a request
 * that was held up would shorten it.
 */
it("adds up the calls of a chat, and keeps the newest totals of each", async () => {
  // Arrange: a call that grows.
  await saveSpokenInCall({ ...call, userMs: MINUTE, assistantMs: 1_000 });
  await saveSpokenInCall({ ...call, userMs: 2 * MINUTE, assistantMs: MINUTE });
  // A request that was held up on the way.
  await saveSpokenInCall({ ...call, userMs: MINUTE, assistantMs: 5_000 });
  // After a crash, the app begins a new call with new totals.
  await saveSpokenInCall({
    ...call,
    sessionId: "after-a-crash",
    userMs: MINUTE,
    assistantMs: MINUTE,
  });

  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({
    userMs: 3 * MINUTE,
    assistantMs: 2 * MINUTE,
  });
});

/**
 * A message that was spoken in the call, with its reply. Both sides speak for a
 * minute, so the number of words is also the pace.
 *
 * @param turn - A name for the ids. The id of the message has the form that the
 *   voice bridge gives it.
 * @param words - The words of the message.
 * @param replyWords - The words of the reply.
 * @param end - When the reply ended. A message that is newer counts as edited.
 * @returns The turn as the client would report it.
 */
function exchange(turn: string, words: number, replyWords: number, end = 1_000) {
  const id = `voice:call:${turn}`;
  add(id, "user", words);
  add(`reply-${turn}`, "assistant", replyWords);
  raw.prepare(
    `INSERT INTO chat_generations (id, chat_id, user_id, client_request_id, request_fingerprint, status, response_message_id, completed_at)
     VALUES (?, 'chat', 'owner', ?, '', 'complete', ?, ?)`,
  ).run(id, id, `reply-${turn}`, end);
  return { id, userMs: MINUTE, assistantMs: MINUTE };
}
/**
 * Saves the test call with these turns, and with totals that fit them.
 *
 * @param turns - The times of each spoken turn.
 * @returns What `saveSpokenInCall` returns.
 */
const save = (turns: SpokenTurn[]) => saveSpokenInCall({ ...call, turns,
  userMs: turns.reduce((sum, turn) => sum + turn.userMs, 0),
  assistantMs: turns.reduce((sum, turn) => sum + turn.assistantMs, 0) });

/**
 * Most chats are typed and spoken in turns. Typed words took no speaking time,
 * so counting them would make somebody seem to talk at an impossible speed. The
 * reply to a typed message is still spoken aloud and does count.
 */
it("counts only the words that were spoken in the measured calls", async () => {
  // Arrange: a typed message before the call, a spoken one, and one that was
  // typed during it.
  add("typed-before", "user", 1_000);
  add("typed-before-reply", "assistant", 1_000);
  const one = exchange("one", 200, 300);
  const typed = exchange("typed", 1_000, 100);
  await save([one, { ...typed, userMs: 0, typed: true }]);

  // Act and Assert: the 1,000 typed words are nowhere, and both replies are.
  await expect(getSpeakingTimes("chat")).resolves.toEqual({
    userMs: MINUTE,
    assistantMs: 2 * MINUTE,
    userWordsPerMinute: 200,
    assistantWordsPerMinute: 200,
  });
});

/**
 * Nobody heard all of its words, so the pace would be too high. The time it was
 * heard is still real.
 */
it("leaves a reply that was cut short out of the pace, but not out of the time", async () => {
  await save([exchange("one", 100, 180), { ...exchange("two", 100, 900), cut: true }]);
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({
    assistantMs: 2 * MINUTE,
    assistantWordsPerMinute: 180,
  });
});

/**
 * All three change words after they were spoken, while the measured times stay.
 * The pace must go on with what is still as it was spoken.
 */
it("keeps the pace right when messages are edited, regenerated or deleted", async () => {
  // Arrange: three turns at the same pace, so that any mistake shows.
  await save([exchange("one", 160, 160), exchange("two", 160, 160), exchange("three", 160, 160)]);
  const pace = { userMs: 3 * MINUTE, userWordsPerMinute: 160, assistantWordsPerMinute: 160 };
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject(pace);

  // Act: the first is regenerated as text. The message is as it was, and nobody
  // heard the new reply.
  raw.exec("DELETE FROM messages WHERE id = 'reply-one'");
  add("typed-reply", "assistant", 5_000);
  // Act: the second is edited in place, long after it was spoken.
  raw.prepare("UPDATE messages SET parts = ?, created_at = 5000 WHERE id = 'voice:call:two'")
    .run(JSON.stringify([{ type: "text", text: "word ".repeat(9_000) }]));
  // Assert: the same pace, from what is left.
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject(pace);
  // Act and Assert: the last message is deleted with its reply. The time stays,
  // because it was spoken.
  raw.exec("DELETE FROM messages WHERE id IN ('voice:call:three', 'reply-three')");
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({ userMs: 3 * MINUTE, userWordsPerMinute: 160 });
});

/**
 * Counted words are remembered. A reply is first counted while it is being
 * written, so without a check of its length the pace would stay at the first
 * number.
 */
it("counts a reply again after it has grown", async () => {
  // Arrange: a reply that was counted when it was short.
  await save([exchange("one", 100, 50)]);
  await getSpeakingTimes("chat");
  // Act: it grows.
  raw.prepare("UPDATE messages SET parts = ? WHERE id = 'reply-one'")
    .run(JSON.stringify([{ type: "text", text: "word ".repeat(170) }]));
  // Assert: the new number of words.
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({ assistantWordsPerMinute: 170 });
});

/**
 * "Continue" adds written words to a spoken reply, which keeps its id. Only the
 * second request for the same reply gives it away.
 */
it("leaves out a reply that was continued later without being spoken", async () => {
  // Arrange: two turns, of which the first reply is continued.
  await save([exchange("one", 100, 50), exchange("two", 100, 170)]);
  raw.prepare(
    `INSERT INTO chat_generations (id, chat_id, user_id, client_request_id, request_fingerprint, status, response_message_id, completed_at)
     VALUES ('continued', 'chat', 'owner', 'continue-one', '', 'complete', 'reply-one', 1)`,
  ).run();
  // Act and Assert: only the other reply sets the pace, and both messages still
  // count.
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({ userWordsPerMinute: 100, assistantWordsPerMinute: 170 });
});

/**
 * SQLite limits how many values one query may have. A long call would otherwise
 * fail, and with it the numbers of the whole chat.
 */
it("handles a call with more messages than one query can take", async () => {
  // Arrange: 1,200 turns, more than two groups.
  await save(Array.from({ length: 1_200 }, (_, turn) => exchange(`many-${turn}`, 150, 170, 1e9)));
  await expect(getSpeakingTimes("chat")).resolves.toMatchObject({
    userMs: 1_200 * MINUTE, userWordsPerMinute: 150, assistantWordsPerMinute: 170,
  });
});

/**
 * The totals can be the same in both requests, when somebody only types. Then
 * just the length of the list tells which is older.
 */
it("ignores an older list that arrives late", async () => {
  // Arrange: two turns without any speaking time.
  const one = { ...exchange("one", 100, 100), userMs: 0, assistantMs: 0 };
  await save([one, { ...one, id: "voice:call:two", typed: true }]);
  // Act: the request from before the second turn arrives last.
  await save([one]);
  // Assert: both turns are still there.
  expect(raw.prepare("SELECT json_array_length(turns) AS n FROM voice_speaking").get()).toEqual({ n: 2 });
});

/**
 * Without a call, the app must show nothing instead of zeros. And times that
 * outlive their chat would keep data that somebody meant to delete.
 */
it("has nothing for a chat without a measured call, or after it is deleted", async () => {
  // Act and Assert: no call yet.
  await expect(getSpeakingTimes("chat")).resolves.toBeUndefined();

  // Act and Assert: the times go with the chat.
  await saveSpokenInCall({ ...call, userMs: MINUTE, assistantMs: 0 });
  raw.exec("DELETE FROM chats");
  await expect(getSpeakingTimes("chat")).resolves.toBeUndefined();
});
