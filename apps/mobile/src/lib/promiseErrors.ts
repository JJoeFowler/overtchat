/**
 * The notes about promises that failed without anybody handling it. They are in
 * a file of their own, apart from `diagnostics.ts`, because the root layout needs
 * them too, and must not open the files of the log for that.
 */

import { noteErrorKind } from "@/lib/noteFailures";

/**
 * Notes promises that failed without anybody handling it, by their kind like
 * the other errors nobody caught, and passes them on.
 *
 * Hermes, the JavaScript engine, has a tracker for them that has to be switched
 * on, and room for only one: each call replaces the one before. The log takes
 * the place at the start of the app. An error reporter such as Sentry takes it
 * again when it starts, and can't be asked to share it. So whoever starts one
 * calls this afterwards, with a function that hands the errors on to it.
 *
 * React Native's own tracker is replaced too, so in development the warning it
 * would have shown is written here.
 *
 * `HermesInternal` has no types and isn't there in every environment, for
 * example in tests. Without it nothing happens.
 *
 * @param passOn - Gets the engine's number for the promise and the error, whole,
 *   after it was noted. Left out if nobody else wants them.
 */
export function notePromiseErrors(passOn?: (id: number, error: unknown) => void): void {
  const engine = (globalThis as { HermesInternal?: { enablePromiseRejectionTracker?(options: object): void } }).HermesInternal;
  engine?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (id: number, error: unknown) => {
      noteErrorKind("app", "promise error nobody caught", error);
      if (__DEV__) console.warn("Unhandled promise rejection", error);
      passOn?.(id, error);
    },
    onHandled: () => {},
  });
}
