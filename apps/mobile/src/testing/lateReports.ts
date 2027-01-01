import { vi } from "vitest";

/**
 * Waits until the query library has told everybody what it had to tell.
 *
 * It reports a result a moment later, with a timer of zero length, and does so
 * even to a component that was removed meanwhile. React then asks for `window`.
 * When a test has already taken its page away, that is an uncaught error, which
 * fails the whole run and names no test. So call this after removing the
 * component and before `vi.unstubAllGlobals()`.
 *
 * With faked timers nothing is waited for: they go away with their reports.
 */
export async function lateReports(): Promise<void> {
  if (vi.isFakeTimers()) return;
  await new Promise((resolve) => setTimeout(resolve, 0));
}
