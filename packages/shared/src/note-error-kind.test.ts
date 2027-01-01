import { afterEach, beforeEach, expect, it } from "vitest";
import { keepNotes, setFullErrors, type DiagnosticNote } from "./diagnostics";
import { noteErrorKind } from "./note-error-kind";

/**
 * What was noted in this test. Each one starts with an empty log and with the
 * careful setting, which a test may change.
 */
let notes: DiagnosticNote[] = [];
beforeEach(() => { notes = []; keepNotes((entry) => { notes.push(entry); }); });
afterEach(() => { keepNotes(null); setFullErrors(false); });

/**
 * The reason for this module. A model's server repeats the question in its
 * error, and that question would then be in a log that gets passed on.
 */
it("leaves out words that can come from a person, a file or another server", () => {
  // Arrange: a private message, whose second line begins like a line of a
  // stack.
  const error = Object.assign(new Error("my secret plan\n  at home with me@example.com"), { statusCode: 429 });
  // Act: note it.
  noteErrorKind("chat", "a reply failed", error);
  // Assert: what kind it was and its status, but none of its words, also not in
  // the stack.
  expect(notes[0].details).toMatchObject({ error: "Error", status: 429 });
  expect(JSON.stringify(notes)).not.toMatch(/secret|at home|example\.com/);
});

/**
 * These two look like harmless errors of the platform, but they quote what they
 * couldn't read: a file, or what somebody searched for.
 */
it("leaves out the text that a JSON or SQLite error quotes", () => {
  // Arrange: a real JSON error, since its words differ between versions, and
  // SQLite's error for a search it can't understand.
  let parsing: unknown;
  try { JSON.parse("private words"); } catch (error) { parsing = error; }
  // Act: note both.
  noteErrorKind("chat", "reading failed", parsing);
  noteErrorKind("chat", "searching failed", Object.assign(new Error('fts5: syntax error near "private"'), {
    name: "SqliteError", code: "SQLITE_ERROR",
  }));
  // Assert: only their names.
  expect(notes.map(({ details }) => details?.error)).toEqual(["SyntaxError", "SqliteError"]);
  expect(JSON.stringify(notes)).not.toContain("private");
});

/**
 * If every message were left out, most notes would say nothing. "Failed to
 * fetch" is the whole reason and gives nothing away.
 */
it("keeps the platform's own words", () => {
  // Act: note two harmless ones.
  noteErrorKind("page", "loading failed", new TypeError("Failed to fetch"));
  noteErrorKind("page", "loading failed", new Error("HTTP 502"));
  // Assert: both kept their words.
  expect(notes.map(({ details }) => details?.error)).toEqual(["TypeError: Failed to fetch", "Error: HTTP 502"]);
});

/**
 * Leaving a page stops its requests. That is no error. Here it is the class
 * that browsers use for it.
 */
it("does not note something that was stopped on purpose", () => {
  // Act: note it.
  noteErrorKind("page", "loading failed", new DOMException("Stopped", "AbortError"));
  // Assert: no line.
  expect(notes).toEqual([]);
});

/**
 * The caller often knows the status while the error doesn't. An empty one from
 * the error would then wipe out the only useful fact.
 */
it("keeps the caller's status when the error has none of its own", () => {
  // Act: an error without status and code, with both from the caller.
  noteErrorKind("dictation", "reading failed", new Error("unreadable"), { status: 200, code: "x" });
  // Assert: they are still there.
  expect(notes[0].details).toMatchObject({ error: "Error", status: 200, code: "x" });
});

/**
 * The administrator can choose this to find a reason that the careful way
 * hides. Keys aren't part of that choice.
 */
it("keeps every word but the keys when asked to", () => {
  // Arrange: the setting is on, and a private message has a cause and a token.
  setFullErrors(true);
  const cause = new Error("the disk is full");
  const error = Object.assign(new Error("could not save my plan, token=abc123", { cause }), { statusCode: 507 });
  // Act: note it.
  noteErrorKind("chat", "saving failed", error);
  // Assert: message and cause in full, except for the token. The status is
  // there as well, which only the careful way finds under this name.
  expect(notes[0].details).toMatchObject({
    error: "Error: could not save my plan, token=…", cause: "Error: the disk is full", status: 507,
  });
});
