/**
 * Reading and saving the phone's own preferences without ever throwing. The
 * modules for the theme, the font, the language and so on read theirs while the
 * app starts, where an error would leave a blank screen.
 */

import * as SecureStore from "expo-secure-store";
import { noteError } from "@overtchat/shared/diagnostics";

/**
 * Reads a preference. One that can't be read counts as never set, because an
 * error here would keep the app from opening. The failure is noted with the
 * key, never with a value.
 *
 * @param key - The name it was saved under.
 * @returns The saved text, or `null` if there is none or it can't be read. The
 *   caller then uses its default.
 */
export function readStoredPreference(key: string): string | null {
  try {
    return SecureStore.getItem(key);
  } catch (error) {
    noteError("settings", "could not read a saved preference", error, { key });
    return null;
  }
}

/**
 * Saves a preference. When that fails, the choice still counts until the app is
 * closed, because the caller keeps it in memory; an error here would end the
 * app over a setting. The failure is noted with the key, never with the value.
 *
 * @param key - The name to save it under.
 * @param value - The text to save. It replaces the old one.
 */
export function saveStoredPreference(key: string, value: string): void {
  try {
    SecureStore.setItem(key, value);
  } catch (error) {
    noteError("settings", "could not save a preference", error, { key });
  }
}
