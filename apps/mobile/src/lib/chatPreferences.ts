import { useSyncExternalStore } from "react";
import { noteError } from "@overtchat/shared/diagnostics";
import { saveStoredPreference } from "@/lib/storedPreference";
import * as SecureStore from "expo-secure-store";
export type ChatPreferences = {
  messageStats: boolean;
  contextMeter: boolean;
  sessionCost: boolean;
  /**
   * What an average turn may cost, in cents, before the usage button warns.
   * `null` for no warning, which is how it starts.
   */
  averageCostLimit: number | null;
  /**
   * How much more, in cents, a turn may typically cost than before, before the
   * usage button warns: the median of the last ten priced turns against that of
   * the ten before. `null` for no warning.
   */
  costRiseLimit: number | null;
  /** Open each reply's thinking and tool steps without a tap. */
  expandActivity: boolean;
};
const KEY = "overtchat.chatDisplay";
const defaults: ChatPreferences = {
  messageStats: false,
  contextMeter: true,
  sessionCost: true,
  averageCostLimit: null,
  costRiseLimit: null,
  expandActivity: false,
};

/**
 * Reads how chats are shown on this phone. All settings are in one JSON text,
 * and each is checked by itself: one that is missing or of the wrong type gets
 * its default. That is what makes an update of the app safe, because a text
 * saved by an older version simply lacks the newer settings.
 *
 * @returns A complete set. All defaults when the text can't be read or isn't
 *   JSON, which is noted: an error while the app loads would keep it from
 *   opening.
 */
function read(): ChatPreferences {
  try {
    const saved = JSON.parse(SecureStore.getItem(KEY) ?? "{}");
    return {
      messageStats:
        typeof saved.messageStats === "boolean"
          ? saved.messageStats
          : defaults.messageStats,
      contextMeter:
        typeof saved.contextMeter === "boolean"
          ? saved.contextMeter
          : defaults.contextMeter,
      sessionCost:
        typeof saved.sessionCost === "boolean"
          ? saved.sessionCost
          : defaults.sessionCost,
      averageCostLimit:
        typeof saved.averageCostLimit === "number"
          ? saved.averageCostLimit
          : defaults.averageCostLimit,
      costRiseLimit:
        typeof saved.costRiseLimit === "number"
          ? saved.costRiseLimit
          : defaults.costRiseLimit,
      expandActivity:
        typeof saved.expandActivity === "boolean"
          ? saved.expandActivity
          : defaults.expandActivity,
    };
  } catch (error) {
    noteError("settings", "could not read the chat preferences", error);
    return defaults;
  }
}
let current = read();
const listeners = new Set<() => void>();
export function useChatPreferences() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => current,
    () => current,
  );
}

/**
 * Changes some of the settings and keeps the others. All are saved as one text
 * and every component that uses `useChatPreferences` is told. If saving fails,
 * that is noted and the change counts until the app is closed.
 *
 * @param patch - Only the settings that change. For the two cost limits, `null`
 *   turns the warning off, while leaving one out keeps it.
 */
export function setChatPreferences(patch: Partial<ChatPreferences>) {
  const next = { ...current, ...patch };
  saveStoredPreference(KEY, JSON.stringify(next));
  current = next;
  listeners.forEach((cb) => cb());
}
