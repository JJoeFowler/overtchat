import { useSyncExternalStore } from "react";
import { noteError } from "@overtchat/shared/diagnostics";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";
import * as SecureStore from "expo-secure-store";

const KEY = "overtchat.themePref";

export type ThemePref = "system" | "light" | "dark";

/**
 * Reads the saved choice between light, dark and the system's setting.
 *
 * @returns "system" when nothing usable was saved or it can't be read, so a
 *   fresh phone and a broken store both follow the system.
 */
function read(): ThemePref {
  const v = readStoredPreference(KEY);
  return v === "light" || v === "dark" ? v : "system";
}

const listeners = new Set<() => void>();
let cached: ThemePref = read();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Changes the theme. The new value counts at once and is told to every
 * component that uses `useThemePref`; saving goes on beside it, and a failure
 * is noted without undoing the choice. "system" is the default, so the saved
 * value is removed instead of written: a phone without one follows the system
 * anyway. Choosing the current theme does nothing.
 *
 * @param pref - The theme from now on.
 */
export function setThemePref(pref: ThemePref) {
  if (pref === cached) return;
  cached = pref;
  if (pref === "system") {
    SecureStore.deleteItemAsync(KEY).catch((error) =>
      noteError("settings", "could not clear a saved preference", error),
    );
  } else {
    saveStoredPreference(KEY, pref);
  }
  listeners.forEach((cb) => cb());
}

export function getThemePref(): ThemePref {
  return cached;
}
