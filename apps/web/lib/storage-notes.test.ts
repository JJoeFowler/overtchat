/**
 * Tests what happens when the browser refuses to store anything, because the
 * storage is full or switched off. Nothing may break then, and the log has to
 * say what was lost, but not its content.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectNotes } from "@/lib/diagnostics/collect-notes";
import { forgetSignedOut, rememberSignedOut, signedOutHere } from "@/lib/auth/signedOut";
import { clearComposerDraftsForUser, readComposerDraft, writeComposerDraft } from "@/lib/chat/composer-drafts";
import { readStoredMessageStats, writeStoredMessageStats } from "@/lib/chat/stats";

const notes = collectNotes();
/** Fails like a browser whose storage is full. */
const refuse = () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
/**
 * A storage in which every operation fails. It claims to have one entry, so
 * that code which goes through all entries tries to read it.
 */
const storage = { getItem: refuse, setItem: refuse, removeItem: refuse, key: refuse, length: 1 } as unknown as Storage;

beforeEach(() => {
  vi.stubGlobal("window", { localStorage: storage, sessionStorage: storage });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
});
afterEach(() => vi.unstubAllGlobals());

// The two notes that there are for this, whatever was read or written.
const reading = "reading the browser's storage failed";
const writing = "writing to the browser's storage failed";

/**
 * Each row is a place that uses the storage, with what it returns when that
 * fails. A place that forgets to catch the error would take the page down with
 * it.
 */
it.each<[what: string, used: string, run: () => unknown, result: unknown]>([
  [writing, "sign-out", rememberSignedOut, undefined],
  [reading, "sign-out", signedOutHere, false],
  [writing, "sign-out", forgetSignedOut, undefined],
  [reading, "drafts", () => readComposerDraft("person", "chat", storage), ""],
  [writing, "drafts", () => writeComposerDraft("person", "chat", "private words", storage), false],
  [writing, "drafts", () => clearComposerDraftsForUser("person", storage), undefined],
  [reading, "message statistics", readStoredMessageStats, {}],
  [writing, "message statistics", () => writeStoredMessageStats({ message: {} }), undefined],
])("notes %s (%s) and goes on", (what, used, run, result) => {
  // Act and Assert: it goes on with a harmless result, and the note names the
  // use but never what was written.
  expect(run()).toEqual(result);
  expect(notes).toMatchObject([{
    area: "storage", what, details: { used, error: "QuotaExceededError: The quota has been exceeded." },
  }]);
  expect(JSON.stringify(notes)).not.toContain("private words");
});
