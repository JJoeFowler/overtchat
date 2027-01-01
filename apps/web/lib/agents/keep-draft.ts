import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * Leaves a text for the page that opens next, in this tab's storage.
 *
 * A browser gives a page about five million characters there, and a long chat
 * can be more. Writing then throws. The caller decides what that means: a page
 * that is nothing without the text must not be opened, any other can.
 *
 * @param key Where the next page looks, from `agentForkDraftKey` or
 *   `agentSessionDraftRestoreKey`.
 * @param text The text. A failure notes its length, never the text.
 * @returns Whether the text was kept.
 */
export function keepDraft(key: string, text: string): boolean {
  try {
    window.sessionStorage.setItem(key, text);
    return true;
  } catch (error) {
    noteErrorKind("storage", "keeping a text for the next page failed", error, { length: text.length });
    return false;
  }
}
