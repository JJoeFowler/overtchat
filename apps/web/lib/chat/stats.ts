import type { TFunction } from "i18next";
import {
  parseMessageStats,
  isRecord,
  type MessageStats,
} from "@overtchat/shared/message-stats";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
export { readMessageStats } from "@overtchat/shared/message-stats";
export type { MessageStats } from "@overtchat/shared/message-stats";
const MESSAGE_STATS_STORAGE_KEY = "overtchat_message_stats";
export type StoredMessageStats = Record<string, MessageStats>;

/**
 * Reads the statistics of replies, such as tokens and speed, that this browser
 * has kept.
 *
 * Entries that don't have the expected form are left out one by one, so an
 * older version's data can't hide the rest. A storage that can't be read or
 * doesn't hold JSON is noted in the log and counts as empty. JSON of another
 * form counts as empty without a note.
 *
 * @returns The statistics by message id, empty on the server.
 */
export function readStoredMessageStats(): StoredMessageStats {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(MESSAGE_STATS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .map(([id, value]) => {
          if (!isRecord(value)) return null;
          const stats = parseMessageStats(value);
          return stats ? [id, stats] : null;
        })
        .filter((entry): entry is [string, MessageStats] => entry !== null),
    );
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "message statistics" });
    return {};
  }
}

/**
 * Keeps the statistics of replies in this browser.
 *
 * A failure is noted in the log and otherwise ignored. The numbers are then
 * missing after a reload, which is better than a chat that can't be shown.
 *
 * @param stats - All statistics, not only new ones; they replace what is
 *   stored.
 */
export function writeStoredMessageStats(stats: StoredMessageStats): void {
  // Called while the chat renders, where a full storage would take the page down.
  try {
    window.localStorage.setItem(MESSAGE_STATS_STORAGE_KEY, JSON.stringify(stats));
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, { used: "message statistics" });
  }
}

export function formatInteger(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(Math.round(value));
}

export function formatDuration(ms: number, t: TFunction): string {
  if (ms < 1000) {
    return t("chat.stats.durationMs", { value: Math.round(ms) });
  }
  return t("chat.stats.durationSec", { value: (ms / 1000).toFixed(2) });
}

export function formatTps(value: number, t: TFunction): string {
  return t("chat.stats.tpsValue", {
    value: value >= 100 ? value.toFixed(0) : value.toFixed(1),
  });
}
