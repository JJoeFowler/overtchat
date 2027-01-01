"use client";

import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { desktopBridge } from "@/lib/desktop";

/** The system notification each subject has up, if any. */
const shown = new Map<string, Notification>();

/**
 * Hands a notification to the system and says whether it could. A newer one for
 * the same key replaces the one before it.
 *
 * A click closes the notification, brings the window to the front and then runs
 * `onOpen`. The desktop app has to be asked separately to show its window.
 * `onOpen` doesn't wait for that, and a failure is only noted in the log.
 *
 * @param options - What to show:
 * - `key`: What it is about. `closeSystemNotification` takes the same.
 * - `title` and `body`: The text.
 * - `silent`: Without the system's own sound.
 * - `onOpen`: What a click does.
 * @returns False when the browser has no notifications, the person hasn't
 *   allowed them, or showing one failed, which is noted in the log.
 */
export function showSystemNotification({
  key,
  title,
  body,
  silent,
  onOpen,
}: {
  key: string;
  title: string;
  body?: string;
  silent: boolean;
  onOpen: () => void;
}): boolean {
  if (
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  ) {
    return false;
  }
  try {
    const notification = new Notification(title, { body, tag: key, silent });
    shown.set(key, notification);
    notification.addEventListener("close", () => {
      if (shown.get(key) === notification) shown.delete(key);
    });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void desktopBridge()?.revealWindow?.().catch((error) =>
        noteErrorKind("desktop", "showing the window failed", error));
      onOpen();
    });
    return true;
  } catch (error) {
    noteErrorKind("alerts", "showing a notification failed", error);
    // Some browsers expose Notification but refuse to show one.
    return false;
  }
}

/** Takes down a notification whose subject is now on screen. */
export function closeSystemNotification(key: string): void {
  shown.get(key)?.close();
  shown.delete(key);
}
