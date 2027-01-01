/**
 * Tests that nothing is drawn while nobody can see it, and that the newest state
 * is there on return. What React draws out of sight stays in the phone's memory
 * until the app is in front again, so in a long call it would only grow.
 */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { everyOnScreen, forgetDrawing, useOnScreenState, whenOnScreen } from "@/lib/onScreen";
import { reset, show } from "@/testing/fakes";
import { expectNote, startLog } from "@/testing/notes";

const phone = vi.hoisted(() => ({ currentState: "active", listeners: new Set<() => void>() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: (_: string, listener: () => void) => {
      phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
}));

/** Puts the app in front or out of sight, and tells everybody who listens. */
const app = (state: string) => {
  phone.currentState = state;
  for (const listener of [...phone.listeners]) listener();
};

beforeEach(() => {
  startLog();
  phone.currentState = "active";
});
afterEach(async () => {
  app("active");
  await reset();
  vi.useRealTimers();
});

/**
 * Catches: a state that is drawn out of sight, one that comes back old, and a
 * count that starts from what is drawn and not from the newest value.
 */
it("draws once on return, with the newest of thousands of values", async () => {
  // Arrange: a component that counts how often it is drawn.
  let draws = 0;
  let shown = -1;
  let set!: (next: number | ((value: number) => number)) => void;
  function Host() {
    [shown, set] = useOnScreenState(0);
    draws++;
    return null;
  }
  await show(<Host />);
  await act(async () => set(1));
  expect(shown).toBe(1);
  draws = 0;

  // Act: the screen goes off, and the value goes on.
  app("background");
  for (let i = 0; i < 5_000; i++) await act(async () => set((value) => value + 1));

  // Assert: nothing was drawn meanwhile, and one drawing catches up.
  expect(draws).toBe(0);
  await act(async () => app("active"));
  expect(draws).toBe(1);
  expect(shown).toBe(5_001);
});

/** Catches: a listener that stays for good, and a drawing for a screen that is gone. */
it("waits for the front, and forgets what is no longer wanted", () => {
  const wanted = vi.fn(), unwanted = vi.fn();
  app("background");
  whenOnScreen(wanted);
  whenOnScreen(wanted);
  whenOnScreen(unwanted);
  forgetDrawing(unwanted);

  // Something covering the app on iOS is still out of sight.
  app("inactive");
  expect(wanted).not.toHaveBeenCalled();
  app("active");

  expect(wanted).toHaveBeenCalledOnce();
  expect(unwanted).not.toHaveBeenCalled();
  expect(phone.listeners.size).toBe(0);
});

/**
 * Catches: one failure that keeps the rest of the screen old, and a note with
 * the words of an error that can come from any part of a screen.
 */
it("draws the others when one of them fails", () => {
  const other = vi.fn();
  app("background");
  whenOnScreen(() => { throw new Error("broken"); });
  whenOnScreen(other);
  app("active");
  expect(other).toHaveBeenCalledOnce();
  expectNote("app", "could not draw what had waited", { error: "Error: " });
});

/** Catches: a clock that goes on out of sight, or that shows an old time on return. */
it("stops a clock out of sight, and sets it right on return", () => {
  vi.useFakeTimers();
  const tick = vi.fn();
  const stop = everyOnScreen(tick, 1_000);
  vi.advanceTimersByTime(3_000);
  expect(tick).toHaveBeenCalledTimes(3);

  app("background");
  vi.advanceTimersByTime(3_600_000);
  expect(tick).toHaveBeenCalledTimes(3);
  app("active");
  expect(tick).toHaveBeenCalledTimes(4);

  // Ended while out of sight, it doesn't come back.
  app("background");
  vi.advanceTimersByTime(5_000);
  stop();
  app("active");
  expect(tick).toHaveBeenCalledTimes(4);
});
