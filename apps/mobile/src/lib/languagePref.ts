import { useSyncExternalStore } from "react";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";
import { getLocales } from "expo-localization";
import * as SecureStore from "expo-secure-store";
import {
  DEFAULT_APP_LANGUAGE,
  i18n,
  parseAppLanguage,
  resolveFormatLocale,
  resolveSupportedLocale,
  setLocale,
  type AppLanguage,
  type SupportedLocale,
} from "@overtchat/shared/i18n";
import { noteError } from "@overtchat/shared/diagnostics";

const KEY = "overtchat.languagePref";

/** Switches the interface to a saved choice; "system" follows the device's language list. */
export function applyLanguage(language: AppLanguage) {
  setLocale(
    resolveSupportedLocale(
      language,
      getLocales().map((locale) => locale.languageTag),
    ),
  );
}

/**
 * The locale for dates and numbers shown to the person: the active language,
 * in the device's regional form when it lists one. In a component, use
 * `useFormatLocale()` so the text follows a language change.
 */
export function formatLocale(): string {
  return resolveFormatLocale(
    i18n.language as SupportedLocale,
    getLocales().map((locale) => locale.languageTag),
  );
}

const listeners = new Set<() => void>();
let cached: AppLanguage = parseAppLanguage(readStoredPreference(KEY));
// Applied as the bundle loads, so the first screen is already in the right language.
applyLanguage(cached);

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

export function useLanguagePref(): AppLanguage {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Changes the language of the interface. The choice is saved, or removed if it
 * is the default, and a failure there is noted without undoing it. Then the
 * translations are switched, and only after that are the components told, so
 * that what they draw is already in the new language. Choosing the current one
 * does nothing.
 *
 * @param language - A supported language, or "system" for the phone's own.
 */
export function setLanguagePref(language: AppLanguage) {
  if (language === cached) return;
  cached = language;
  // The default needs no stored value — a fresh/cleared device resolves to it.
  if (language === DEFAULT_APP_LANGUAGE) {
    SecureStore.deleteItemAsync(KEY).catch((error) =>
      noteError("settings", "could not clear a saved preference", error),
    );
  } else {
    saveStoredPreference(KEY, language);
  }
  applyLanguage(language);
  listeners.forEach((cb) => cb());
}
