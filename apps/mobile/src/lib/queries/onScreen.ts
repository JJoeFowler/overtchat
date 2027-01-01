/**
 * Tells the query library when the app can be seen, which it can't find out by
 * itself on a phone. Without this it takes the app for visible all the time.
 */

import { defaultScheduler, focusManager, notifyManager } from "@tanstack/react-query";
import { AppState } from "react-native";
import { isOnScreen, whenOnScreen } from "@/lib/onScreen";

/** News for components that came while the app was out of sight. */
let kept: (() => void)[] = [];

/** Hands the kept news on, as the library would have done. */
function passOn(): void {
  const now = kept;
  kept = [];
  for (const tell of now) defaultScheduler(tell);
}

/**
 * Keeps queries from drawing while the app is out of sight. Call it once, when
 * the app starts.
 *
 * Two things change. Lists that are asked for at regular intervals wait until
 * the app is back, and so does trying a failed query again. And what a query
 * brings meanwhile is stored at once but told to the components only on return.
 * Callbacks and promises of a query don't wait.
 */
export function holdQueriesOffScreen(): void {
  focusManager.setEventListener((setFocused) => {
    setFocused(isOnScreen());
    const listener = AppState.addEventListener("change", () => setFocused(isOnScreen()));
    return () => listener.remove();
  });
  notifyManager.setScheduler((tell) => {
    if (isOnScreen()) {
      defaultScheduler(tell);
      return;
    }
    kept.push(tell);
    whenOnScreen(passOn);
  });
}
