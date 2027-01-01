"use client";

import { useCallback, useSyncExternalStore } from "react";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

const CHANGE_EVENT = "overtchat:localstorage";
const parsedValues = new Map<string, { raw: string; value: unknown }>();
const memoryValues = new Map<string, unknown>();

function subscribe(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

/**
 * A setting that this browser keeps, shared by everything on the page that uses
 * the same key, and by other tabs.
 *
 * Reading must return the same object as long as nothing changed, or React
 * would draw again without end. So the parsed value is kept beside its text and
 * parsed again when the text is different.
 *
 * The storage may be full or switched off. The value then lives in memory until
 * a later save works or the page is closed, so the setting still works, and the
 * log gets the key but not the value. Memory is asked first when reading,
 * because the storage still has the old value.
 *
 * @param key - The name in the storage. It needs to be unique in the app.
 * @param defaultValue - What counts until something is saved, when the saved
 *   text can't be read, and on the server.
 * @returns The value, and a function that changes it everywhere at once.
 */
export function useLocalStorage<T>(
  key: string,
  defaultValue: T,
): [T, (value: T) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      if (memoryValues.has(key)) return memoryValues.get(key) as T;
      let raw: string | null;
      try {
        raw = window.localStorage.getItem(key);
      } catch {
        return (parsedValues.get(key)?.value as T | undefined) ?? defaultValue;
      }
      if (raw === null) return defaultValue;
      const cached = parsedValues.get(key);
      if (cached?.raw === raw) return cached.value as T;
      try {
        const parsed = JSON.parse(raw) as T;
        parsedValues.set(key, { raw, value: parsed });
        return parsed;
      } catch {
        return defaultValue;
      }
    },
    () => defaultValue,
  );

  const setValue = useCallback(
    (next: T) => {
      const raw = JSON.stringify(next);
      try {
        window.localStorage.setItem(key, raw);
        memoryValues.delete(key);
      } catch (error) {
        noteErrorKind("storage", "writing to the browser's storage failed", error, { used: key });
        // Storage may be unavailable; keep device preferences usable in memory.
        memoryValues.set(key, next);
      }
      parsedValues.set(key, { raw, value: next });
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [key],
  );

  return [value, setValue];
}
