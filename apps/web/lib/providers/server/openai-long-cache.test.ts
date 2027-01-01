import { afterEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createConfiguredLanguageModel } from "./registry";

afterEach(() => vi.unstubAllGlobals());

/**
 * Asks an OpenAI model something and catches the request that would have gone
 * out. It uses the real SDK, because the SDK is what refuses "12h", and a
 * change in it would show here.
 *
 * The provider answers with an error, which ends the call early: only the
 * request matters. The header is checked on the way, since the longer cache
 * replaces the `fetch` that adds the administrator's headers.
 *
 * @param providerOptions - The options that an administrator has set.
 * @returns What the request says about the cache, and the strategy that the
 *   cost is worked out with.
 */
async function sentCacheOptions(providerOptions: Record<string, unknown>) {
  const fetchMock = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response("{}", { status: 500 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const configured = createConfiguredLanguageModel({
    providerId: "openai",
    apiFormat: "auto",
    baseUrl: "https://openai.test/v1",
    apiKey: "key",
    headers: { "x-gateway": "one" },
    model: "gpt-6.1-terra",
    providerOptions,
  });
  await expect(
    configured.model.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      providerOptions: configured.providerOptions,
    }),
  ).rejects.toThrow();
  const init = fetchMock.mock.calls[0]![1]!;
  expect(new Headers(init.headers).get("x-gateway")).toBe("one");
  return {
    sent: JSON.parse(init.body as string).prompt_cache_options,
    strategy: configured.promptCacheStrategy,
  };
}

/**
 * Without the detour around the SDK every message to such a model would fail.
 * The strategy has to know the time as well, or the cost would be too low.
 */
it("asks OpenAI for the 12-hour cache, which the SDK does not accept", async () => {
  // Act and Assert: the request has the longer time, although the SDK never saw
  // it.
  expect(await sentCacheOptions({ promptCacheOptions: { ttl: "12h" } })).toEqual({
    sent: { ttl: "12h" },
    strategy: { kind: "openai", ttl: "12h" },
  });
});

/**
 * The longer cache costs more, so nobody may get it without having chosen it.
 */
it("leaves the usual cache alone", async () => {
  expect(await sentCacheOptions({})).toEqual({
    sent: undefined,
    strategy: { kind: "openai" },
  });
});
