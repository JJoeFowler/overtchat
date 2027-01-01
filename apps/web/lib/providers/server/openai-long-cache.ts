/**
 * OpenAI's longer prompt cache. OpenAI can keep a cached prompt for 30 minutes
 * or for 12 hours. The pinned SDK only accepts "30m" and fails the request on
 * anything else, so "12h" is taken out of the options and written into the
 * request itself.
 */

/**
 * Whether an administrator chose the 12-hour cache, with
 * `{"promptCacheOptions": {"ttl": "12h"}}` in the model's options.
 *
 * @param options - The options as they were saved, before
 *   `withoutLongOpenAICache`.
 * @returns True for exactly "12h". Everything else is left to the SDK.
 */
export function wantsLongOpenAICache(
  options: Record<string, unknown> | null | undefined,
): boolean {
  const cache = options?.promptCacheOptions;
  return isRecord(cache) && cache.ttl === "12h";
}

/**
 * Takes the "12h" out of a copy of the options, because the SDK refuses it.
 * Other settings of the cache stay. Requests that are sent only once, such as
 * for a title, also use this so that they don't pay for the long cache.
 *
 * @param options - The options as they were saved. Never changed.
 * @returns A copy without it, or the same object if it wasn't there.
 */
export function withoutLongOpenAICache(
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (!wantsLongOpenAICache(options)) return options;
  const { ttl: _ttl, ...rest } = options.promptCacheOptions as Record<
    string,
    unknown
  >;
  void _ttl;
  return { ...options, promptCacheOptions: rest };
}

/**
 * Makes a `fetch` that asks for the 12-hour cache. The SDK has written the
 * request by then and can't object any more.
 *
 * A body of JSON text that is an object is changed. Anything else goes on as it
 * is. Settings of the cache that are already in the request are kept.
 *
 * @param fetcher - Sends the changed request.
 * @returns The wrapped `fetch`. It throws a `SyntaxError` for a text body that
 *   isn't JSON.
 */
export function fetchWithLongOpenAICache(fetcher: typeof fetch): typeof fetch {
  return (input, init) => {
    if (typeof init?.body !== "string") return fetcher(input, init);
    const body: unknown = JSON.parse(init.body);
    if (!isRecord(body)) return fetcher(input, init);
    const cache = isRecord(body.prompt_cache_options)
      ? body.prompt_cache_options
      : {};
    return fetcher(input, {
      ...init,
      body: JSON.stringify({
        ...body,
        prompt_cache_options: { ...cache, ttl: "12h" },
      }),
    });
  };
}

/** Whether a value is an object with named fields, and not null or a list. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
