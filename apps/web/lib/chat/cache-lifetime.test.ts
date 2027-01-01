/**
 * Checks how long a chat is said to stay in the provider's cache. People decide
 * by it whether to answer now, so a number that is too long costs them money.
 */

import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  configs: vi.fn(),
  lastModel: vi.fn(),
  forUser: vi.fn((config: object) => config),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/modelConfigs", () => ({
  getModelConfig: mocks.config,
  listModelConfigs: mocks.configs,
  modelConfigForUser: mocks.forUser,
}));
vi.mock("@/lib/db/usage", () => ({ getLastChatModel: mocks.lastModel }));

import { cacheLifetime, cacheLifetimeOfChat } from "./cache-lifetime";

// In milliseconds.
const MINUTE = 60_000;

/**
 * The long cache must be known, or the countdown would end hours too early.
 * Breaks are measured by the usual cache in both cases, because they show what
 * the long one saves.
 */
it("knows how long each cache lasts, and measures breaks by the usual one", () => {
  // Act and Assert: OpenAI's usual cache and the long one, Anthropic's long
  // one, and a provider that isn't known.
  expect(cacheLifetime({ kind: "openai" })).toEqual({
    lastsMs: 30 * MINUTE,
    breakAfterMs: 30 * MINUTE,
  });
  expect(cacheLifetime({ kind: "openai", ttl: "12h" })).toEqual({
    lastsMs: 720 * MINUTE,
    breakAfterMs: 30 * MINUTE,
  });
  expect(
    cacheLifetime({
      kind: "anthropic",
      cacheControl: { type: "ephemeral", ttl: "1h" },
    }),
  ).toEqual({ lastsMs: 60 * MINUTE, breakAfterMs: 5 * MINUTE });
  expect(cacheLifetime(undefined)).toBeUndefined();
});

/**
 * The setting is among the model's options and goes through the provider's real
 * adapter. Only that shows that both speak of the same option.
 */
it("reads the lifetime from the chat's model", async () => {
  // Arrange: a model with the 12-hour cache switched on.
  mocks.config.mockResolvedValue({
    providerId: "openai",
    apiFormat: "auto",
    baseUrl: "https://api.example.test/v1",
    model: "gpt-6.2",
    apiKey: "key",
    providerOptions: { promptCacheOptions: { ttl: "12h" } },
  });
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "model" }, "owner"),
  ).resolves.toMatchObject({ lastsMs: 720 * MINUTE });
});

/**
 * The header of the chat asks for these times, so an old chat whose model was
 * deleted must still open.
 */
it("leaves the times out for a chat whose model is gone or not set up", async () => {
  // Act and Assert: a chat without a model.
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: null }, "owner"),
  ).resolves.toBeUndefined();

  // Arrange: a model that is gone at the first question, and an incomplete one,
  // which the adapter refuses, at the second.
  mocks.config.mockResolvedValue({ providerId: "openai", model: "" });
  mocks.config.mockResolvedValueOnce(null);
  // Act and Assert: no times in both cases, and no error.
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "gone" }, "owner"),
  ).resolves.toBeUndefined();
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "incomplete" }, "owner"),
  ).resolves.toBeUndefined();
});

// A model that uses OpenAI's way of caching.
const openai = {
  providerId: "openai",
  apiFormat: "auto",
  baseUrl: "https://api.example.test/v1",
  model: "gpt-6.2",
};

/**
 * Such a model has no key in its settings. Without the person's own, setting it
 * up fails, and the countdown would be missing for exactly these people.
 */
it("uses the person's own key for a model that needs one", async () => {
  // Arrange: a model without a key, and a person who has one.
  mocks.config.mockResolvedValue({ ...openai, apiKey: null });
  mocks.forUser.mockImplementationOnce((config) => ({ ...config, apiKey: "own" }));
  // Act and Assert: the times are there, and it was this person's key.
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "model" }, "owner"),
  ).resolves.toMatchObject({ lastsMs: 30 * MINUTE });
  expect(mocks.forUser).toHaveBeenLastCalledWith(expect.anything(), "owner");
});

/**
 * After a switch of models, the countdown of the old one would promise a cheap
 * message that isn't cheap.
 */
it("knows that another model starts without a cache", async () => {
  // Arrange: the last reply came from another model than the one chosen now.
  mocks.config.mockResolvedValue({ ...openai, apiKey: "key" });
  mocks.lastModel.mockResolvedValueOnce({ providerId: "openai", model: "older" });
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "model" }, "owner"),
  ).resolves.toMatchObject({ cold: true });
  // Act and Assert: with the same model it isn't.
  mocks.lastModel.mockResolvedValueOnce({ providerId: "openai", model: "gpt-6.2" });
  expect(
    (await cacheLifetimeOfChat({ id: "chat", modelConfigId: "model" }, "owner"))?.cold,
  ).toBeUndefined();
});

/** A router has no cache of its own; the model behind it has. */
it("looks up the model that a router chose last", async () => {
  // Arrange: a chat on a router that hasn't answered yet.
  mocks.config.mockResolvedValue({ providerId: "router", model: "", router: {} });
  mocks.configs.mockResolvedValue([{ ...openai, apiKey: "key" }]);
  // Act and Assert: nothing can be said yet.
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "router" }, "owner"),
  ).resolves.toBeUndefined();
  // Act and Assert: after the first reply, its model counts.
  mocks.lastModel.mockResolvedValueOnce({ providerId: "openai", model: "gpt-6.2" });
  await expect(
    cacheLifetimeOfChat({ id: "chat", modelConfigId: "router" }, "owner"),
  ).resolves.toMatchObject({ lastsMs: 30 * MINUTE });
});
