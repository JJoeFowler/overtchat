import { useSyncExternalStore } from "react";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";
import { resolveAccentId, type AccentId } from "@overtchat/shared";

const KEY = "overtchat.accentPref";
const listeners = new Set<() => void>();
// Read once while the app loads, so the first screen already has the color.
// `resolveAccentId` turns nothing, or an unknown name, into the default.
let cached = resolveAccentId(readStoredPreference(KEY));

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

export function useAccentPref(): AccentId {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Changes the accent color of the whole app. It is saved first, and then every
 * component that uses `useAccentPref` is told, which draws them again. If
 * saving fails, that is noted, and the color still counts until the app is
 * closed. Choosing the current color does nothing.
 *
 * @param id - One of the accent colors in `@overtchat/shared`.
 */
export function setAccentPref(id: AccentId) {
  if (id === cached) return;
  saveStoredPreference(KEY, id);
  cached = id;
  listeners.forEach((cb) => cb());
}
