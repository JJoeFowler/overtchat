import { noteErrorKind } from "@overtchat/shared/note-error-kind";

const STORAGE_PREFIX = "overtchat_composer_draft:v1:";

export type ComposerDraftStorage = Pick<
  Storage,
  "length" | "key" | "getItem" | "setItem" | "removeItem"
>;

export function chatComposerDraftScope(chatId: string): string {
  return `chat:${chatId}`;
}

export function newChatComposerDraftScope(projectId?: string | null): string {
  return projectId ? `new:project:${projectId}` : "new:root";
}

export function agentComposerDraftScope(sessionId: string): string {
  return `agent:${sessionId}`;
}

/**
 * One draft for the new-session page, so it survives switching the machine,
 * folder or agent. A fork keeps its own: its history lives only in its tab.
 */
export function newAgentComposerDraftScope(fork: string | null = null): string {
  return fork ? `new:agent:fork:${fork}` : "new:agent";
}

/**
 * Reads what somebody had typed but not sent.
 *
 * @param userId - The person, since several may use the same browser.
 * @param scope - Where it was typed, from one of the functions above.
 * @param storage - The storage to read. Tests give their own.
 * @returns The text, empty when there is none. A browser that refuses its
 *   storage counts as having none; that is noted in the log.
 */
export function readComposerDraft(
  userId: string,
  scope: string,
  storage: ComposerDraftStorage | null = browserStorage(),
): string {
  if (!storage) return "";
  try {
    return storage.getItem(draftKey(userId, scope)) ?? "";
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "drafts" });
    return "";
  }
}

/**
 * Keeps what is typed, so that a reload or a crash doesn't lose it.
 *
 * An empty text removes the entry instead of storing an empty one. A failure,
 * usually a full storage, is noted in the log with the text's length, because a
 * very long draft can be the reason. The text itself is never noted.
 *
 * @param userId - The person who types.
 * @param scope - Where they type.
 * @param text - The whole text, not only what is new.
 * @param storage - The storage to write to.
 * @returns Whether it was stored. It doesn't throw, because typing must go on.
 */
export function writeComposerDraft(
  userId: string,
  scope: string,
  text: string,
  storage: ComposerDraftStorage | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    const key = draftKey(userId, scope);
    if (text === "") storage.removeItem(key);
    else storage.setItem(key, text);
    return true;
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, {
      used: "drafts", length: text.length,
    });
    // Draft persistence is best-effort and must not interrupt composing.
    return false;
  }
}

export function clearComposerDraft(
  userId: string,
  scope: string,
  storage: ComposerDraftStorage | null = browserStorage(),
): void {
  writeComposerDraft(userId, scope, "", storage);
}

/**
 * Removes all drafts of one person, for example when they sign out.
 *
 * The names of all entries are collected before any is removed. The storage
 * numbers its entries anew after each removal, so going through it while
 * removing would skip some.
 *
 * @param userId - The person whose drafts are removed. Others keep theirs.
 * @param storage - The storage to clean up. A failure is noted in the log.
 */
export function clearComposerDraftsForUser(
  userId: string,
  storage: ComposerDraftStorage | null = browserStorage(),
): void {
  if (!storage) return;
  const prefix = userPrefix(userId);
  try {
    const keys = Array.from({ length: storage.length }, (_, index) =>
      storage.key(index),
    );
    for (const key of keys) {
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch (error) {
    noteErrorKind("storage", "writing to the browser's storage failed", error, { used: "drafts" });
    // Storage can be unavailable under browser privacy restrictions.
  }
}

/**
 * Finds the browser's storage. Only asking for it can already throw when the
 * browser's settings forbid it, so this is a step of its own, and noted.
 *
 * @returns The storage, or null on the server and where it is forbidden. The
 *   functions above then do nothing.
 */
function browserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch (error) {
    noteErrorKind("storage", "reading the browser's storage failed", error, { used: "drafts" });
    return null;
  }
}

function draftKey(userId: string, scope: string): string {
  return `${userPrefix(userId)}${encodeURIComponent(scope)}`;
}

function userPrefix(userId: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId)}:`;
}
