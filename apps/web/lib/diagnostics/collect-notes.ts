/** Helpers for tests that check what the log would have kept. */

import { afterEach, beforeEach, expect } from "vitest";
import { keepNotes, type DiagnosticNote, type NoteDetails } from "@overtchat/shared/diagnostics";

/**
 * For tests: the notes of the running test, as the log would receive them.
 *
 * Call it once at the top of a test file. It registers a hook that empties the
 * list and starts collecting before each test, and one that stops afterwards,
 * so no test sees the notes of another. Starting again also resets the count of
 * repeated notes, without which the sixth equal note within a minute would be
 * dropped.
 *
 * @returns A list that is always the same array, and holds the current test's
 *   notes in the order they were written.
 */
export function collectNotes(): DiagnosticNote[] {
  const notes: DiagnosticNote[] = [];
  beforeEach(() => {
    notes.length = 0;
    keepNotes((note) => void notes.push(note));
  });
  afterEach(() => keepNotes(null));
  return notes;
}

/**
 * For tests: expects a note with this area, this text and at least these
 * details.
 *
 * `details.error` is compared whole, so that no private words can hide in it.
 *
 * @param notes - The list from `collectNotes`.
 * @param area - The part of the app, such as "agents".
 * @param what - The note's fixed phrase.
 * @param details - What must be among its details; there may be more, such as
 *   the stack.
 * @throws {Error} The test's failure, when no note fits.
 */
export function expectNote(notes: DiagnosticNote[], area: string, what: string, details: NoteDetails): void {
  expect(notes).toContainEqual(expect.objectContaining({ area, what, details: expect.objectContaining(details) }));
}
