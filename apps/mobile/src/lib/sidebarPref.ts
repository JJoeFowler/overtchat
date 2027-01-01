import { useSyncExternalStore } from "react";
import { noteError } from "@overtchat/shared/diagnostics";
import { saveStoredPreference } from "@/lib/storedPreference";
import * as SecureStore from "expo-secure-store";

const KEY = "overtchat.tabletSidebarPinned";
const listeners = new Set<() => void>();

/**
 * Reads whether the tablet's sidebar is pinned open. Only a saved "false"
 * closes it, so a fresh phone, an unknown value and a store that can't be read
 * all give the open sidebar. It has its own note instead of
 * `readStoredPreference`, but the same rule: an error here must not keep the
 * app from opening.
 *
 * @returns Whether the sidebar is pinned.
 */
function read(): boolean {
  try {
    return SecureStore.getItem(KEY) !== "false";
  } catch (error) {
    noteError("settings", "could not read whether the sidebar is pinned", error);
    return true;
  }
}

let cached = read();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

/** Whether the tablet sidebar is pinned open. Defaults to true. */
export function useTabletSidebarPinned(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Pins the tablet's sidebar open, or lets it close. The value counts at once,
 * is saved, and is told to every component that uses `useTabletSidebarPinned`.
 * If saving fails, that is noted and the choice lasts until the app is closed.
 * Setting the current value does nothing.
 *
 * @param pinned - Whether the sidebar stays open.
 */
export function setTabletSidebarPinned(pinned: boolean) {
  if (pinned === cached) return;
  cached = pinned;
  saveStoredPreference(KEY, pinned ? "true" : "false");
  listeners.forEach((cb) => cb());
}
