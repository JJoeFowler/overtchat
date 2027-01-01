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
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/** Per-browser language choice, kept with the other device preferences. */
export const LANGUAGE_STORAGE_KEY = "overtchat_language";

export function systemLocales(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

/**
 * The language that was chosen in this browser.
 *
 * It runs while the page loads, before anything is shown, so it must never
 * throw. A storage that is forbidden or holds text that isn't JSON is noted in
 * the log; an unknown language isn't. All count as no choice.
 *
 * @returns The choice, or the default, which follows the browser's languages.
 */
function storedLanguage(): AppLanguage {
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return raw === null ? DEFAULT_APP_LANGUAGE : parseAppLanguage(JSON.parse(raw));
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "language" });
    return DEFAULT_APP_LANGUAGE;
  }
}

/**
 * The locale for dates and numbers shown to the person: the active language,
 * in the browser's regional form when it lists one. In a component, use
 * `useFormatLocale()` so the text follows a language change.
 */
export function formatLocale(): string {
  return resolveFormatLocale(i18n.language as SupportedLocale, systemLocales());
}

/** Switches the interface to a saved choice and tells the browser its language. */
export function applyLanguage(language: AppLanguage): SupportedLocale {
  const locale = resolveSupportedLocale(language, systemLocales());
  setLocale(locale);
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  return locale;
}

// The UI is client-only, so applying the saved choice as the bundle loads
// means the first paint is already in the right language.
if (typeof window !== "undefined") applyLanguage(storedLanguage());

export { i18n };
