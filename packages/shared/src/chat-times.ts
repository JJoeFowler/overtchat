/**
 * The times of a chat: how long both sides spoke in its calls, and how long the
 * model's prompt cache still holds. Also how such times are written, so that
 * the web page and the phone app show them alike.
 */

/** How long the calls of a chat were spoken in, and how fast. */
export type SpeakingTimes = {
  userMs: number;
  assistantMs: number;
  /** Missing until that side has spoken. */
  userWordsPerMinute?: number;
  /** Without replies that were cut short, whose last words nobody heard. */
  assistantWordsPerMinute?: number;
};

/** What the model's prompt cache costs or saves a chat over time. */
export type CacheTimes = {
  /**
   * How long the next message can still read the conversation from the cache.
   * Zero once it is gone. A duration, because two devices' clocks can differ.
   */
  remainingMs: number;
  /** A pause longer than this counts as a break. */
  breakAfterMs: number;
  /** How long each break lasted, oldest first. */
  breaksMs: number[];
};

/**
 * The same, on a device that read `remainingMs` at a moment of its own clock.
 * `endsAt` is a time of that clock, in milliseconds since 1970.
 */
export type CacheOnDevice = Omit<CacheTimes, "remainingMs"> & {
  endsAt: number;
};

/**
 * Turns "so much longer" into "until then", so that a countdown can run without
 * asking the server again. The server sends a duration and not a time, because
 * its clock may differ from the device's.
 *
 * @param cache - what the server sent.
 * @param receivedAt - when it arrived, by the device's clock. The time on the
 *   way is not counted, so the countdown ends later than the cache by about
 *   that much.
 * @returns the same, with `endsAt` in place of `remainingMs`.
 */
export function cacheOnDevice(
  cache: CacheTimes,
  receivedAt: number,
): CacheOnDevice {
  const { remainingMs, ...breaks } = cache;
  return { ...breaks, endsAt: receivedAt + remainingMs };
}

/**
 * Finds the pauses that outlast the cache. A pause runs from the end of one
 * reply to the start of the next. After such a pause the whole conversation has
 * to be read anew, at the full price.
 *
 * It goes through the replies and remembers the latest end so far, not simply
 * the end of the one before: replies can overlap, and a short one that ends
 * first must not make a pause out of time in which a longer one was still being
 * written.
 *
 * @param replies - in the order of their start, with both times in
 *   milliseconds.
 * @param breakAfterMs - how long the cache holds. A pause of exactly this
 *   length is no break.
 * @returns the length of each break in milliseconds, oldest first.
 */
export function findBreaks(
  replies: readonly { startedAt: number; endedAt: number }[],
  breakAfterMs: number,
): number[] {
  const breaks: number[] = [];
  let quietSince: number | undefined;
  for (const { startedAt, endedAt } of replies) {
    if (quietSince !== undefined && startedAt - quietSince > breakAfterMs) {
      breaks.push(startedAt - quietSince);
    }
    quietSince = Math.max(quietSince ?? endedAt, endedAt);
  }
  return breaks;
}

/**
 * How fast somebody spoke.
 *
 * @param words - how many words were spoken.
 * @param ms - how long that took, without the pauses in between if the caller
 *   has left them out.
 * @returns whole words per minute, or undefined if there are no words, or less
 *   than `MIN_PACE_MS` of speech.
 */
export function wordsPerMinute(words: number, ms: number): number | undefined {
  // The first seconds give a number that jumps around and says nothing.
  if (words === 0 || ms < MIN_PACE_MS) return undefined;
  return Math.round((words / ms) * MINUTE_MS);
}

/**
 * Minutes and seconds such as "4:07", or hours and minutes such as "1h 05m"
 * from one hour on, where seconds no longer matter. For a countdown and for the
 * time spoken.
 *
 * @param ms - a length of time. Less than nothing counts as nothing, since a
 *   countdown can be drawn a moment after its end.
 * @returns the text, always rounded down.
 */
export function formatTimer(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds >= 3_600) return formatMinutes(ms);
  return `${Math.floor(seconds / 60)}:${twoDigits(seconds % 60)}`;
}

/**
 * The shortest form, for a countdown with little room: "24m" or "11h".
 *
 * @param ms - the time that is left. Below zero it is "0m".
 * @returns whole minutes, or whole hours from one hour on, rounded down so that
 *   it never promises more than there is.
 */
export function formatCountdown(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}

/**
 * Whole minutes, for a pause whose seconds don't matter: "24m", or "1h 05m"
 * from one hour on.
 *
 * @param ms - a length of time. Below zero it is "0m".
 * @returns the text, rounded down.
 */
export function formatMinutes(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${twoDigits(minutes % 60)}m`;
}

/** One minute in milliseconds. */
const MINUTE_MS = 60_000;
/** The least speech that a pace is worked out from, in milliseconds. */
const MIN_PACE_MS = 5_000;

/**
 * Writes a number with a zero in front if it has one digit, so that 1:05
 * doesn't become 1:5 and the text keeps its width while it counts.
 */
function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}
