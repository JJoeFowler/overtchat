import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const databasePath = path.join(
  os.tmpdir(),
  `overtchat-usage-${process.pid}-${Date.now()}.db`,
);
process.env.DATABASE_URL = databasePath;

const raw = new Database(databasePath);
raw.exec(`
  CREATE TABLE user (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    image TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY NOT NULL,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL,
    parts TEXT NOT NULL,
    metadata TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE chat_generations (
    id TEXT PRIMARY KEY NOT NULL,
    chat_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    completed_at INTEGER
  );
  CREATE TABLE generation_usage (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL,
    chat_id TEXT,
    message_id TEXT,
    context TEXT NOT NULL DEFAULT 'chat',
    occurred_at INTEGER NOT NULL,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER,
    uncached_input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    total_tokens INTEGER,
    cost_source TEXT,
    input_cost_nano_usd INTEGER,
    output_cost_nano_usd INTEGER,
    cache_read_cost_nano_usd INTEGER,
    cache_write_cost_nano_usd INTEGER,
    total_cost_nano_usd INTEGER,
    finish_reason TEXT
  );
`);
raw.exec(`
  INSERT INTO user (id, name, image, created_at) VALUES
    ('alice', 'Alice', 'alice.png', 1000),
    ('bob', 'Bob', NULL, 2000);
`);

const insertUsage = raw.prepare(`
  INSERT INTO generation_usage (
    id,
    user_id,
    chat_id,
    context,
    occurred_at,
    provider_id,
    model,
    input_tokens,
    uncached_input_tokens,
    output_tokens,
    cache_read_tokens,
    cache_write_tokens,
    total_tokens,
    cost_source,
    input_cost_nano_usd,
    output_cost_nano_usd,
    cache_read_cost_nano_usd,
    cache_write_cost_nano_usd,
    total_cost_nano_usd,
    finish_reason
  ) VALUES (
    @id,
    @userId,
    @chatId,
    @context,
    @occurredAt,
    @providerId,
    @model,
    @inputTokens,
    @uncachedInputTokens,
    @outputTokens,
    @cacheReadTokens,
    @cacheWriteTokens,
    @totalTokens,
    @costSource,
    @inputCostNanoUsd,
    @outputCostNanoUsd,
    @cacheReadCostNanoUsd,
    @cacheWriteCostNanoUsd,
    @totalCostNanoUsd,
    'stop'
  )
`);

insertUsage.run({
  id: "alice-one",
  userId: "alice",
  chatId: "alice-chat",
  context: "chat",
  occurredAt: Date.parse("2026-07-30T01:00:00.000Z"),
  providerId: "anthropic",
  model: "claude-sonnet",
  inputTokens: 100,
  uncachedInputTokens: 20,
  outputTokens: 20,
  cacheReadTokens: 80,
  cacheWriteTokens: 5,
  totalTokens: 120,
  costSource: "models.dev",
  inputCostNanoUsd: 1_000,
  outputCostNanoUsd: 2_000,
  cacheReadCostNanoUsd: 300,
  cacheWriteCostNanoUsd: 400,
  totalCostNanoUsd: 3_700,
});
insertUsage.run({
  id: "alice-two",
  userId: "alice",
  chatId: "alice-chat",
  context: "chat",
  occurredAt: Date.parse("2026-07-30T23:00:00.000Z"),
  providerId: "anthropic",
  model: "claude-sonnet",
  inputTokens: 50,
  uncachedInputTokens: null,
  outputTokens: 10,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  totalTokens: null,
  costSource: null,
  inputCostNanoUsd: null,
  outputCostNanoUsd: null,
  cacheReadCostNanoUsd: null,
  cacheWriteCostNanoUsd: null,
  totalCostNanoUsd: null,
});
insertUsage.run({
  id: "bob-one",
  userId: "bob",
  chatId: "bob-chat",
  context: "chat",
  occurredAt: Date.parse("2026-07-29T12:00:00.000Z"),
  providerId: "openai",
  model: "gpt",
  inputTokens: 400,
  uncachedInputTokens: 400,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 500,
  costSource: "models.dev",
  inputCostNanoUsd: 4_000,
  outputCostNanoUsd: 1_000,
  cacheReadCostNanoUsd: 0,
  cacheWriteCostNanoUsd: 0,
  totalCostNanoUsd: 5_000,
});
insertUsage.run({
  id: "alice-title",
  userId: "alice",
  chatId: "alice-chat",
  context: "title",
  occurredAt: Date.parse("2026-07-28T12:00:00.000Z"),
  providerId: "anthropic",
  model: "claude-sonnet",
  inputTokens: 10_000,
  uncachedInputTokens: 10_000,
  outputTokens: 1_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 11_000,
  costSource: "models.dev",
  inputCostNanoUsd: 100_000,
  outputCostNanoUsd: 50_000,
  cacheReadCostNanoUsd: 0,
  cacheWriteCostNanoUsd: 0,
  totalCostNanoUsd: 150_000,
});

insertUsage.run({
  id: "alice-image",
  userId: "alice",
  chatId: "alice-chat",
  context: "image",
  occurredAt: Date.parse("2026-07-30T02:00:00.000Z"),
  providerId: "google",
  model: "gemini-3.1-flash-image",
  inputTokens: 10,
  uncachedInputTokens: null,
  outputTokens: 1_290,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  totalTokens: 1_300,
  costSource: "models.dev",
  inputCostNanoUsd: 5_000,
  outputCostNanoUsd: 77_400_000,
  cacheReadCostNanoUsd: 0,
  cacheWriteCostNanoUsd: 0,
  totalCostNanoUsd: 77_405_000,
});

let usage: typeof import("./usage");

beforeAll(async () => {
  usage = await import("./usage");
});

afterAll(() => {
  raw.close();
  fs.rmSync(databasePath, { force: true });
});

describe("chat usage aggregates", () => {
  it("ranks all users and applies an inclusive/exclusive date range", async () => {
    await expect(usage.listUsageLeaderboard()).resolves.toEqual([
      expect.objectContaining({
        userId: "bob",
        name: "Bob",
        generations: 1,
        totalTokens: 500,
      }),
      {
        userId: "alice",
        name: "Alice",
        image: "alice.png",
        generations: 2,
        pricedGenerations: 1,
        inputTokens: 150,
        uncachedInputTokens: 20,
        outputTokens: 30,
        cacheReadTokens: 80,
        cacheWriteTokens: 5,
        totalTokens: 180,
        inputCostNanoUsd: 1_000,
        outputCostNanoUsd: 2_000,
        cacheReadCostNanoUsd: 300,
        cacheWriteCostNanoUsd: 400,
        totalCostNanoUsd: 3_700,
      },
    ]);

    await expect(
      usage.listUsageLeaderboard({
        from: new Date("2026-07-30T00:00:00.000Z"),
        to: new Date("2026-07-31T00:00:00.000Z"),
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        userId: "alice",
        generations: 2,
        totalTokens: 180,
      }),
      expect.objectContaining({
        userId: "bob",
        generations: 0,
        totalTokens: 0,
      }),
    ]);
  });

  it("groups model usage and falls back to input plus output totals", async () => {
    await expect(usage.listUserModelUsage("alice")).resolves.toEqual([
      {
        providerId: "anthropic",
        model: "claude-sonnet",
        generations: 2,
        pricedGenerations: 1,
        inputTokens: 150,
        uncachedInputTokens: 20,
        outputTokens: 30,
        cacheReadTokens: 80,
        cacheWriteTokens: 5,
        totalTokens: 180,
        inputCostNanoUsd: 1_000,
        outputCostNanoUsd: 2_000,
        cacheReadCostNanoUsd: 300,
        cacheWriteCostNanoUsd: 400,
        totalCostNanoUsd: 3_700,
      },
    ]);
  });

  it("groups activity by the requested time zone", async () => {
    await expect(
      usage.listUserDailyUsage("alice", {
        timeZone: "America/Los_Angeles",
      }),
    ).resolves.toEqual([
      expect.objectContaining({
        date: "2026-07-29",
        generations: 1,
        totalTokens: 120,
      }),
      expect.objectContaining({
        date: "2026-07-30",
        generations: 1,
        totalTokens: 60,
      }),
    ]);
  });

  it("returns owner-scoped response usage without hidden title work", async () => {
    await expect(
      usage.getChatUsageTotals("alice-chat", "alice"),
    ).resolves.toEqual({
      generations: 2,
      pricedGenerations: 1,
      inputTokens: 150,
      uncachedInputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 80,
      cacheWriteTokens: 5,
      totalTokens: 180,
      inputCostNanoUsd: 1_000,
      outputCostNanoUsd: 2_000,
      cacheReadCostNanoUsd: 300,
      cacheWriteCostNanoUsd: 400,
      totalCostNanoUsd: 3_700,
    });
    await expect(
      usage.getChatUsageTotals("alice-chat", "bob"),
    ).resolves.toEqual({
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
    });
  });

  it("totals a chat's image operations separately from its responses", async () => {
    await expect(
      usage.getChatUsageTotals("alice-chat", "alice", "image"),
    ).resolves.toEqual({
      generations: 1,
      pricedGenerations: 1,
      inputTokens: 10,
      uncachedInputTokens: 0,
      outputTokens: 1_290,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 1_300,
      inputCostNanoUsd: 5_000,
      outputCostNanoUsd: 77_400_000,
      cacheReadCostNanoUsd: 0,
      cacheWriteCostNanoUsd: 0,
      totalCostNanoUsd: 77_405_000,
    });
    await expect(
      usage.getChatUsageTotals("alice-chat", "bob", "image"),
    ).resolves.toMatchObject({ generations: 0, totalCostNanoUsd: 0 });
  });

  /**
   * Three things could go wrong unseen: replies counted as turns, messages of
   * another chat counted along, and the price of an image, which is far higher
   * than that of a reply, spoiling the average.
   */
  it("counts a chat's own turns and averages its priced responses", async () => {
    // Arrange: two messages of the person with a reply, and one in another
    // chat. The priced replies and the image are from the setup above.
    raw.exec(`
      INSERT INTO messages (id, chat_id, role, parts, created_at) VALUES
        ('one', 'alice-chat', 'user', '[]', 1),
        ('two', 'alice-chat', 'assistant', '[]', 2),
        ('three', 'alice-chat', 'user', '[]', 3),
        ('four', 'other-chat', 'user', '[]', 4);
    `);
    // Act and Assert: the chat's image costs far more, and is not part of the
    // average. Messages without any text give no average, instead of zero
    // words.
    await expect(
      usage.getChatTurnCosts("alice-chat", "alice"),
    ).resolves.toEqual({
      turns: 2,
      averageNanoUsd: 3_700,
      words: { user: undefined, assistant: undefined },
    });
  });

  /**
   * The number should tell how long the messages are now, so old ones must drop
   * out. The replies are ten times as long here, so a mix-up of the two sides
   * would show.
   */
  it("averages the words of the last five messages on each side", async () => {
    // Arrange: six messages and six replies. The first are very long, so
    // counting them would change the average a lot.
    const add = raw.prepare(
      "INSERT INTO messages (id, chat_id, role, parts, created_at) VALUES (?, 'words', ?, ?, ?)",
    );
    // The stored form of a message with this many words.
    const text = (words: number) =>
      JSON.stringify([{ type: "text", text: "word ".repeat(words) }]);
    // The first message is too old to count.
    [500, 10, 20, 30, 40, 52].forEach((words, turn) => {
      add.run(`user-${turn}`, "user", text(words), turn * 2);
      add.run(`reply-${turn}`, "assistant", text(words * 10), turn * 2 + 1);
    });
    // Act and Assert: all six turns are counted, but only five messages are
    // averaged, and the averages are rounded.
    await expect(
      usage.getChatTurnCosts("words", "alice"),
    ).resolves.toMatchObject({ turns: 6, words: { user: 30, assistant: 304 } });
  });

  it("loads person metadata, all-time totals, and tracking start", async () => {
    await expect(usage.getUsageMember("alice")).resolves.toEqual({
      id: "alice",
      name: "Alice",
      image: "alice.png",
      createdAt: new Date(1_000),
    });
    await expect(usage.getUsageMember("missing")).resolves.toBeNull();
    await expect(usage.getUserUsageTotals("alice")).resolves.toEqual({
      generations: 2,
      pricedGenerations: 1,
      inputTokens: 150,
      uncachedInputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 80,
      cacheWriteTokens: 5,
      totalTokens: 180,
      inputCostNanoUsd: 1_000,
      outputCostNanoUsd: 2_000,
      cacheReadCostNanoUsd: 300,
      cacheWriteCostNanoUsd: 400,
      totalCostNanoUsd: 3_700,
    });
    await expect(usage.getUsageTrackingStart("alice")).resolves.toEqual(
      new Date("2026-07-30T01:00:00.000Z"),
    );
    await expect(usage.getUsageTrackingStart()).resolves.toEqual(
      new Date("2026-07-29T12:00:00.000Z"),
    );
  });

  /**
   * The countdown tells people until when the next message is cheap, and the
   * breaks show what a longer cache would have saved. All times here are in
   * minutes from an invented beginning.
   */
  describe("a chat's cache", () => {
    const minute = 60_000;
    // The usual cache of OpenAI.
    const lifetime = { lastsMs: 30 * minute, breakAfterMs: 30 * minute };
    /**
     * Asks for the numbers at a given moment.
     *
     * @param now - The moment, in minutes.
     * @param times - How long the cache lasts, in milliseconds.
     * @returns The times of the test chat.
     */
    const at = (now: number, times = lifetime) =>
      usage.getChatCacheTimes("breaks", "carol", times, now * minute);
    let replies = 0;
    /**
     * Adds a reply to the test chat.
     *
     * @param from - When it began, in minutes.
     * @param to - When it ended, or null while it is being written.
     * @param status - How it ended.
     */
    function reply(from: number, to: number | null, status = "complete") {
      raw.prepare(
        "INSERT INTO chat_generations (id, chat_id, user_id, status, started_at, completed_at) VALUES (?, 'breaks', 'carol', ?, ?, ?)",
      ).run(`reply-${replies++}`, status, from * minute, to === null ? null : to * minute);
    }
    beforeEach(() => raw.exec("DELETE FROM chat_generations"));

    /**
     * The usual case. The countdown must begin when the last reply began and
     * not when it ended, because that is when the cache was read. A break runs
     * from the end of one reply to the beginning of the next.
     */
    it("counts down from the last reply and lists the breaks", async () => {
      // Act and Assert: a chat without a reply has nothing in the cache.
      await expect(at(5)).resolves.toBeUndefined();
      // Arrange: a short break, which the cache survives, and one of 59
      // minutes, which it doesn't.
      reply(0, 1);
      reply(10, 11);
      reply(70, 71);
      // Act and Assert: eleven minutes after the last beginning, nineteen are
      // left. Long afterwards it is zero and never negative.
      await expect(at(81)).resolves.toEqual({
        remainingMs: 19 * minute,
        breakAfterMs: 30 * minute,
        breaksMs: [59 * minute],
      });
      await expect(at(500)).resolves.toMatchObject({ remainingMs: 0 });
    });

    /**
     * In both cases the model has read the whole chat, so the cache is fresh.
     * Leaving them out would announce an expensive message that is cheap.
     */
    it("counts a reply that was stopped, or is still being written", async () => {
      // Arrange: a finished reply, and one that was stopped at once.
      reply(0, 1);
      reply(26, 26, "aborted");
      await expect(at(32)).resolves.toMatchObject({ remainingMs: 24 * minute });
      // Arrange: one that is still being written, after a long break.
      reply(120, null, "running");
      // Act and Assert: it counts from its beginning, and the break before it
      // is there.
      await expect(at(121)).resolves.toMatchObject({
        remainingMs: 29 * minute,
        breaksMs: [94 * minute],
      });
    });

    /**
     * It may never have reached the model, so it must neither renew the cache
     * nor end a break.
     */
    it("leaves out a reply that failed", async () => {
      // Arrange: a finished reply, and a failed one much later.
      reply(0, 1);
      reply(50, 50, "error");
      // Act and Assert: the cache ran out long ago.
      await expect(at(51)).resolves.toMatchObject({ remainingMs: 0 });
      // Arrange: the next one succeeds.
      reply(52, 53);
      // Act and Assert: the break goes from the first reply to this one, as if
      // the failed one weren't there.
      await expect(at(54)).resolves.toMatchObject({ breaksMs: [51 * minute] });
    });

    /**
     * The last reply is a minute old, but its cache belongs to the other model.
     */
    it("has nothing left when another model gave the last reply", async () => {
      reply(0, 1);
      await expect(at(2, { ...lifetime, cold: true } as typeof lifetime)).resolves.toMatchObject({ remainingMs: 0 });
    });
  });
});
