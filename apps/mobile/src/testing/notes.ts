/**
 * Reads the diagnostic log in tests. Every test that causes a failure asks the
 * same two things: was it noted, with enough to find the reason, and does the
 * note keep private words to itself.
 */

import { expect } from "vitest";
import { keepNotes, type DiagnosticNote } from "@overtchat/shared/diagnostics";

/** Everything noted since `startLog`, in order. */
const notes: DiagnosticNote[] = [];

/**
 * Starts an empty log and has every note land here instead of in a file. Call
 * it before each test. It also makes the shared package forget which notes were
 * repeated, so that a test can't silence the next one.
 */
export function startLog(): void {
  notes.length = 0;
  keepNotes((entry) => {
    notes.push(entry);
  });
}

/**
 * The log so far. The list is always the same one, so it goes on growing after
 * it was asked for.
 *
 * @returns The notes, oldest first.
 */
export const log = (): readonly DiagnosticNote[] => notes;

/**
 * Checks that the log holds this note once, with these details. Twice would be
 * a mistake too: it usually means that two places note the same failure. If it
 * isn't there, the message lists what is.
 *
 * @param area - The part of the app.
 * @param what - The note's sentence.
 * @param details - Details it must have. It may have more.
 * @throws If the check fails, as `expect` does.
 */
export function expectNote(area: string, what: string, details: object = {}): void {
  const found = notes.filter((entry) => entry.area === area && entry.what === what);
  expect(found, `"${what}" in ${JSON.stringify(notes.map((entry) => entry.what))}`).toHaveLength(1);
  expect(found[0].details ?? {}).toMatchObject(details);
}

/**
 * Checks a note about an error that may be private: it says what kind of error
 * it was and where, and nothing the error said. The stack must begin with a
 * place in the code, since a stack's first line usually repeats the message.
 * After that, the whole log is searched for the message, not only this note.
 *
 * @param area - The part of the app.
 * @param what - The note's sentence.
 * @param error - The error that was caused.
 * @param details - More details the note must have.
 * @throws If one of the checks fails.
 */
export function expectKind(area: string, what: string, error: Error & { code?: unknown }, details: object = {}): void {
  expectNote(area, what, {
    error: `${error.name}: `,
    ...(error.code === undefined ? {} : { code: error.code }),
    stack: expect.stringMatching(/^at /),
    ...details,
  });
  expect(JSON.stringify(notes)).not.toContain(error.message);
}
