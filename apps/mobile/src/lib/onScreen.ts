/**
 * Holds back what would be drawn while nobody can see it.
 *
 * On Android, React Native puts everything that React draws into a queue
 * (`MountItemDispatcher`) and empties it once a frame, but only while the app is
 * in front: `FabricUIManager` stops doing so in `onHostPause`. The app's own
 * code can go on for hours after that, during a call or while a message is read
 * aloud, and whatever it draws then stays in memory until somebody comes back.
 * A call that moves its sound levels fills that queue many times a second.
 *
 * So anything that draws again and again hands its drawing to this module. What
 * happens once, such as an error, can be drawn directly.
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { AppState } from "react-native";
import { noteErrorKind } from "@/lib/noteFailures";

/** What is drawn when the app is back, in the order in which it was asked for. */
const waiting = new Set<() => void>();
/** Hears the app coming back. Only there while something waits. */
let comingBack: { remove(): void } | null = null;

/**
 * Whether the app can be seen, so that drawing reaches the screen.
 *
 * "inactive" is what iOS says while something covers the app. A state that is
 * not known yet, at the very start, counts as seen, since the first screen has
 * to be drawn.
 */
export function isOnScreen(): boolean {
  return AppState.currentState !== "background" && AppState.currentState !== "inactive";
}

/**
 * Runs everything that waits, once the app can be seen. One that fails is noted
 * and doesn't keep the others from being drawn. The note leaves out what the
 * error says unless whole messages are wanted, because it can come from any part
 * of a screen and repeat what stands there.
 */
function drawWaiting(): void {
  if (!isOnScreen()) return;
  comingBack?.remove();
  comingBack = null;
  const now = [...waiting];
  // Emptied first, because one of them may ask for something new.
  waiting.clear();
  for (const draw of now) {
    try {
      draw();
    } catch (error) {
      noteErrorKind("app", "could not draw what had waited", error);
    }
  }
}

/**
 * Draws something now, or once the app is back in front.
 *
 * However often the same function is handed over meanwhile, it runs once. So it
 * should read the newest state when it runs and not bring one along.
 *
 * @param draw - what changes the screen.
 */
export function whenOnScreen(draw: () => void): void {
  if (isOnScreen()) {
    draw();
    return;
  }
  waiting.add(draw);
  comingBack ??= AppState.addEventListener("change", drawWaiting);
}

/**
 * Takes back what was handed to `whenOnScreen` and still waits. For a component
 * that goes away. Does nothing if it isn't waiting.
 */
export function forgetDrawing(draw: () => void): void {
  waiting.delete(draw);
}

/**
 * `useState` for something that changes again and again, also out of sight.
 *
 * In front of the person it is the same. Otherwise a new value is only
 * remembered, and the newest one is drawn when the app is back. A function given
 * to the setter gets the newest value, not the one that is drawn.
 *
 * @param initial - the first value.
 * @returns the value that is drawn, and a setter that never changes.
 */
export function useOnScreenState<T>(initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [shown, setShown] = useState(initial);
  const newest = useRef(initial);
  const [draw] = useState(() => () => setShown(() => newest.current));
  const set = useCallback((next: SetStateAction<T>) => {
    newest.current = typeof next === "function" ? (next as (value: T) => T)(newest.current) : next;
    whenOnScreen(draw);
  }, [draw]);
  useEffect(() => () => forgetDrawing(draw), [draw]);
  return [shown, set];
}

/**
 * Runs something at regular intervals while the app can be seen, and once when
 * it comes back if a turn was missed. For clocks and for lists that are asked
 * for again and again.
 *
 * @param tick - what to do. It is the same function each time, see
 *   `whenOnScreen`.
 * @param everyMs - the time between two turns, in milliseconds.
 * @returns a function that ends it, also as the clean-up of an effect.
 */
export function everyOnScreen(tick: () => void, everyMs: number): () => void {
  const timer = setInterval(() => whenOnScreen(tick), everyMs);
  return () => {
    clearInterval(timer);
    forgetDrawing(tick);
  };
}
