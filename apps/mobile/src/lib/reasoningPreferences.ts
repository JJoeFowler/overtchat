import {
  type ChatReasoningLevel,
  REASONING_EFFORTS,
} from "@overtchat/shared";
import { noteError } from "@overtchat/shared/diagnostics";
import { readStoredPreference, saveStoredPreference } from "@/lib/storedPreference";
import { useSyncExternalStore } from "react";

const KEY = "overtchat.reasoningLevels";

type ReasoningLevels = Record<string, ChatReasoningLevel>;

function isReasoningLevel(value: unknown): value is ChatReasoningLevel {
  return (
    value === "default" ||
    value === "off" ||
    value === "on" ||
    REASONING_EFFORTS.includes(value as (typeof REASONING_EFFORTS)[number])
  );
}

/**
 * Reads the thinking level chosen for each model. What isn't a known level is
 * left out one entry at a time, so a level that a newer version of the app
 * saved doesn't cost the others.
 *
 * @returns The levels by model id. Empty when nothing was saved, when the saved
 *   text isn't JSON, which is noted, or when it holds something else than an
 *   object, which isn't.
 */
function read(): ReasoningLevels {
  const raw = readStoredPreference(KEY);
  if (!raw) return {};

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([modelId, level]) => modelId.length > 0 && isReasoningLevel(level),
      ),
    );
  } catch (error) {
    noteError("settings", "the saved reasoning levels are damaged", error);
    return {};
  }
}

const listeners = new Set<() => void>();
let cached = read();

function subscribe(callback: () => void) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function getSnapshot() {
  return cached;
}

export function useReasoningLevels(): ReasoningLevels {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Remembers how much a model should think, for this model only. All levels are
 * saved together as one JSON text. The object is replaced and not changed,
 * because `useSyncExternalStore` only sees a new object. If saving fails, that
 * is noted and the level counts until the app is closed. Setting the current
 * level does nothing.
 *
 * @param modelId - The model the level is for.
 * @param level - The level from now on. "default" is saved like any other.
 */
export function setReasoningLevel(
  modelId: string,
  level: ChatReasoningLevel,
) {
  if (cached[modelId] === level) return;
  cached = { ...cached, [modelId]: level };
  saveStoredPreference(KEY, JSON.stringify(cached));
  listeners.forEach((callback) => callback());
}
