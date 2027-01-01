/**
 * Tests the times that a chat shows: its breaks, how fast somebody speaks, and
 * how long the provider's cache still lasts. The functions are shared with the
 * phone app and are tested here with the rest of the usage.
 */

import { expect, it } from "vitest";
import {
  cacheOnDevice,
  findBreaks,
  formatCountdown,
  formatMinutes,
  formatTimer,
  wordsPerMinute,
} from "@overtchat/shared/chat-times";

// In milliseconds, as all times here.
const MINUTE = 60_000;

/**
 * A reply as the statistics have it.
 *
 * @param from - When it began, in minutes.
 * @param to - When it ended, in minutes.
 * @returns The same times in milliseconds.
 */
const reply = (from: number, to: number) => ({
  startedAt: from * MINUTE,
  endedAt: to * MINUTE,
});

/**
 * A break is shown because the next message then costs the whole chat again. A
 * pause as long as the cache itself is not one yet, so the limit has to be
 * exact.
 */
it("lists only the pauses that are longer than the cache lasts", () => {
  // Arrange: replies with pauses of 9, 30, 30 and 127 minutes.
  const replies = [reply(0, 1), reply(10, 11), reply(41, 42), reply(72, 73), reply(200, 201)];

  // Act and Assert: with a limit just below 30 minutes and with exactly 30.
  // Thirty minutes exactly, twice, and then two hours.
  expect(findBreaks(replies, 29 * MINUTE)).toEqual([30 * MINUTE, 30 * MINUTE, 127 * MINUTE]);
  expect(findBreaks(replies, 30 * MINUTE)).toEqual([127 * MINUTE]);
});

/**
 * The time between two starts can be long because the reply took long. Only the
 * time after its end counts.
 */
it("doesn't take a long reply for a break", () => {
  // Act and Assert: a reply of 50 minutes with a pause of one, and a chat
  // without replies.
  expect(findBreaks([reply(0, 50), reply(51, 52)], 30 * MINUTE)).toEqual([]);
  expect(findBreaks([], 30 * MINUTE)).toEqual([]);
});

/**
 * Three words in a second would show as an impressive speed that means nothing.
 */
it("works out words per minute once there is enough speech for it", () => {
  // Act and Assert: enough speech, too little, and time without any words.
  expect(wordsPerMinute(260, 90_000)).toBe(173);
  expect(wordsPerMinute(3, 1_000)).toBeUndefined();
  expect(wordsPerMinute(0, 90_000)).toBeUndefined();
});

/**
 * The countdown shows whole hours above one hour, and it must not go below zero
 * when the cache ran out while the page was open.
 */
it("writes times the way the top line and the statistics show them", () => {
  // Act and Assert: the running timer, the length of a break, and the
  // countdown.
  expect(formatTimer(5_900)).toBe("0:05");
  expect(formatTimer(31 * MINUTE + 5_000)).toBe("31:05");
  expect(formatTimer(65 * MINUTE)).toBe("1h 05m");
  expect(formatMinutes(47 * MINUTE)).toBe("47m");
  expect(formatMinutes(605 * MINUTE)).toBe("10h 05m");
  expect(formatCountdown(24 * MINUTE + 59_000)).toBe("24m");
  expect(formatCountdown(719 * MINUTE)).toBe("11h");
  expect(formatCountdown(-MINUTE)).toBe("0m");
});

/**
 * The clocks of the server and the device can differ by minutes. So the server
 * sends how long is left, and the end is worked out from the device's time.
 */
it("counts down by the device's own clock", () => {
  expect(
    cacheOnDevice(
      { remainingMs: 5_000, breakAfterMs: 1, breaksMs: [2] },
      1_000_000,
    ),
  ).toEqual({ endsAt: 1_005_000, breakAfterMs: 1, breaksMs: [2] });
});
