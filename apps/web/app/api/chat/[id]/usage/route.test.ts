import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getChat: vi.fn(),
  getChatUsageTotals: vi.fn(),
  getChatTurnCosts: vi.fn(),
  getChatCacheTimes: vi.fn(),
  getSpeakingTimes: vi.fn(),
  cacheLifetimeOfChat: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/db/chats", () => ({
  getChat: mocks.getChat,
}));
vi.mock("@/lib/db/usage", () => ({
  getChatUsageTotals: mocks.getChatUsageTotals,
  getChatTurnCosts: mocks.getChatTurnCosts,
  getChatCacheTimes: mocks.getChatCacheTimes,
}));
vi.mock("@/lib/db/voiceSpeaking", () => ({
  getSpeakingTimes: mocks.getSpeakingTimes,
}));
vi.mock("@/lib/chat/cache-lifetime", () => ({
  cacheLifetimeOfChat: mocks.cacheLifetimeOfChat,
}));

import { GET } from "./route";

const totals = {
  generations: 2,
  pricedGenerations: 1,
  inputTokens: 1_000,
  uncachedInputTokens: 800,
  outputTokens: 200,
  cacheReadTokens: 200,
  cacheWriteTokens: 0,
  totalTokens: 1_200,
  inputCostNanoUsd: 1_000,
  outputCostNanoUsd: 2_000,
  cacheReadCostNanoUsd: 100,
  cacheWriteCostNanoUsd: 0,
  totalCostNanoUsd: 3_100,
};

function context(id = "chat") {
  return { params: Promise.resolve({ id }) };
}

describe("chat usage API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "owner" } });
    mocks.getChat.mockResolvedValue({ id: "chat", userId: "owner" });
    mocks.getChatUsageTotals.mockResolvedValue(totals);
    mocks.getChatTurnCosts.mockResolvedValue({ turns: 2, averageNanoUsd: 3_100 });
  });

  it("requires authentication", async () => {
    mocks.getSession.mockResolvedValue(null);

    const response = await GET(
      new Request("http://server.test/api/chat/chat/usage"),
      context(),
    );

    expect(response.status).toBe(401);
    expect(mocks.getChat).not.toHaveBeenCalled();
    expect(mocks.getChatUsageTotals).not.toHaveBeenCalled();
  });

  it("returns not found when the viewer does not own the chat", async () => {
    mocks.getChat.mockResolvedValue(null);

    const response = await GET(
      new Request("http://server.test/api/chat/private/usage"),
      context("private"),
    );

    expect(response.status).toBe(404);
    expect(mocks.getChat).toHaveBeenCalledWith("private", "owner");
    expect(mocks.getChatUsageTotals).not.toHaveBeenCalled();
  });

  /**
   * Every number that the header and the details show must arrive under its own
   * name. The parts come from five different functions, so a mix-up, such as
   * image costs among the chat's own, would go unnoticed without comparing the
   * whole answer.
   */
  it("returns response and image totals for the owning user", async () => {
    // Arrange: each source gives something of its own, so that no two can be
    // mistaken for each other. The breaks are only asked for once a lifetime is
    // known.
    const speaking = { userMs: 60_000, assistantMs: 30_000 };
    const cache = { remainingMs: 5, breakAfterMs: 1, breaksMs: [2] };
    mocks.getSpeakingTimes.mockResolvedValue(speaking);
    mocks.cacheLifetimeOfChat.mockResolvedValue({ lastsMs: 9, breakAfterMs: 1 });
    mocks.getChatCacheTimes.mockResolvedValue(cache);
    const images = { ...totals, generations: 1, totalCostNanoUsd: 77_405_000 };
    mocks.getChatUsageTotals.mockImplementation(
      async (_chatId: string, _userId: string, usageContext = "chat") =>
        usageContext === "image" ? images : totals,
    );
    const response = await GET(
      new Request("http://server.test/api/chat/chat/usage"),
      context(),
    );

    expect(response.status).toBe(200);
    expect(mocks.getChatUsageTotals).toHaveBeenCalledWith("chat", "owner");
    expect(mocks.getChatUsageTotals).toHaveBeenCalledWith(
      "chat",
      "owner",
      "image",
    );
    // Assert: compared as a whole, so a part that is missing or too many fails
    // too.
    await expect(response.json()).resolves.toEqual({
      usage: totals,
      images,
      turns: { turns: 2, averageNanoUsd: 3_100 },
      speaking,
      cache,
    });
    expect(mocks.getChatTurnCosts).toHaveBeenCalledWith("chat", "owner");
  });
});
