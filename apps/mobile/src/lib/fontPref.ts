import { useSyncExternalStore } from "react";
import { noteError } from "@overtchat/shared/diagnostics";
import * as SecureStore from "expo-secure-store";
import { DEFAULT_FONT_ID, FONT_SANS, type FontId } from "@/lib/fonts";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";

const KEY = "overtchat.fontPref";

function isFontId(v: string | null): v is FontId {
  return v != null && Object.prototype.hasOwnProperty.call(FONT_SANS, v);
}

/**
 * Reads the saved font.
 *
 * @returns The default font when nothing was saved, when it can't be read, or
 *   when the saved name is no longer a font the app has.
 */
function read(): FontId {
  const v = readStoredPreference(KEY);
  return isFontId(v) ? v : DEFAULT_FONT_ID;
}

const listeners = new Set<() => void>();
let cached: FontId = read();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

export function useFontPref(): FontId {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Changes the font of the whole app. The new value counts at once and is told
 * to every component that uses `useFontPref`; saving goes on beside it, and a
 * failure is noted without undoing the choice. The default font is saved by
 * removing the value. Choosing the current font does nothing.
 *
 * @param id - A font listed in `FONT_SANS`.
 */
export function setFontPref(id: FontId) {
  if (id === cached) return;
  cached = id;
  // The default needs no stored value — a fresh/cleared device resolves to it.
  if (id === DEFAULT_FONT_ID) {
    SecureStore.deleteItemAsync(KEY).catch((error) =>
      noteError("settings", "could not clear a saved preference", error),
    );
  } else {
    saveStoredPreference(KEY, id);
  }
  listeners.forEach((cb) => cb());
}

export function getFontPref(): FontId {
  return cached;
}
