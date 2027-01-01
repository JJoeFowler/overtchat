import { useSyncExternalStore } from "react";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";
import * as SecureStore from "expo-secure-store";
import {
  DEFAULT_WEB_SEARCH_ENABLED,
  WEB_SEARCH_ENABLED_STORAGE_KEY,
  DEFAULT_OPENUI_ENABLED,
  OPENUI_ENABLED_STORAGE_KEY,
} from "@overtchat/shared";
import { noteError } from "@overtchat/shared/diagnostics";

const KEY = WEB_SEARCH_ENABLED_STORAGE_KEY;

/**
 * Reads whether a chat may search the web, saved as "1" or "0".
 *
 * @returns `DEFAULT_WEB_SEARCH_ENABLED` when neither was saved or it can't be
 *   read.
 */
function read(): boolean {
  const v = readStoredPreference(KEY);
  if (v === "1") return true;
  if (v === "0") return false;
  return DEFAULT_WEB_SEARCH_ENABLED;
}

const listeners = new Set<() => void>();
let cached: boolean = read();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return cached;
}

export function useWebSearchEnabled(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Allows or stops web searches. The value counts at once and is told to every
 * component that uses `useWebSearchEnabled`; saving goes on beside it, and a
 * failure is noted without undoing the choice. The default is saved by removing
 * the value. Setting the current value does nothing.
 *
 * @param enabled - Whether the model may search the web.
 */
export function setWebSearchEnabled(enabled: boolean) {
  if (enabled === cached) return;
  cached = enabled;
  // The default needs no stored value — a fresh/cleared device resolves to it.
  if (enabled === DEFAULT_WEB_SEARCH_ENABLED) {
    SecureStore.deleteItemAsync(KEY).catch((error) =>
      noteError("settings", "could not clear a saved preference", error),
    );
  } else {
    saveStoredPreference(KEY, enabled ? "1" : "0");
  }
  listeners.forEach((cb) => cb());
}

export function getWebSearchEnabled(): boolean {
  return cached;
}

/**
 * Reads whether replies may contain cards, the drawings and forms in the OpenUI
 * format. Saved like the web search, under a key of its own.
 *
 * @returns `DEFAULT_OPENUI_ENABLED` when neither "1" nor "0" was saved or it
 *   can't be read.
 */
function readOpenUI(): boolean {
  const v = readStoredPreference(OPENUI_ENABLED_STORAGE_KEY);
  if (v === "1") return true;
  if (v === "0") return false;
  return DEFAULT_OPENUI_ENABLED;
}

const openuiListeners = new Set<() => void>();
let cachedOpenUI: boolean = readOpenUI();

function subscribeOpenUI(cb: () => void) {
  openuiListeners.add(cb);
  return () => openuiListeners.delete(cb);
}

function getOpenUISnapshot() {
  return cachedOpenUI;
}

export function useOpenUIEnabled(): boolean {
  return useSyncExternalStore(
    subscribeOpenUI,
    getOpenUISnapshot,
    getOpenUISnapshot,
  );
}

/**
 * Allows or stops cards in replies, in the same way as `setWebSearchEnabled`:
 * it counts at once, the default is stored by removing the value, a failure is
 * only noted, and the components that use `useOpenUIEnabled` are told.
 *
 * @param enabled - Whether the model may answer with cards.
 */
export function setOpenUIEnabled(enabled: boolean) {
  if (enabled === cachedOpenUI) return;
  cachedOpenUI = enabled;
  if (enabled === DEFAULT_OPENUI_ENABLED) {
    SecureStore.deleteItemAsync(OPENUI_ENABLED_STORAGE_KEY).catch((error) =>
      noteError("settings", "could not clear a saved preference", error),
    );
  } else {
    saveStoredPreference(OPENUI_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
  }
  openuiListeners.forEach((cb) => cb());
}

export function getOpenUIEnabled(): boolean {
  return cachedOpenUI;
}
