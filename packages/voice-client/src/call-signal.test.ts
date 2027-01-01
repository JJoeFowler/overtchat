import { expect, it } from "vitest";
import { CALL_SIGNAL_MS, callSignal } from "./call-signal";

/**
 * Nobody looks at the numbers of a sound, so a mistake in them is only heard: a
 * click, a signal that is far too loud in a headset, or one that is cut off
 * because the microphone closes after `CALL_SIGNAL_MS`. The three signals share
 * these rules; whether they sound different enough is for ears to judge.
 */
it.each(["lost", "back", "over"] as const)("makes a short, soft sound for %s", (kind) => {
  // Arrange and Act: make the signal and find its loudest sample. Samples go up
  // to 32,767, so the loudness can be compared with a share of that.
  const sound = new Int16Array(callSignal(kind));
  const loudest = sound.reduce((top, sample) => Math.max(top, Math.abs(sample)), 0);
  // Assert: at 24 samples a millisecond it is over before the call closes the
  // sound, and it is loud enough to be heard but below a third of the full
  // strength.
  expect(sound.length / 24).toBeLessThan(CALL_SIGNAL_MS);
  expect(loudest).toBeGreaterThan(4_000);
  expect(loudest).toBeLessThan(10_000);
  // It begins and ends in silence, so that it doesn't click.
  expect(Math.abs(sound[1])).toBeLessThan(200);
  expect(sound.at(-1)).toBe(0);
});
