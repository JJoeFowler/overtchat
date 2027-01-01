import { afterEach, beforeEach, expect, it } from "vitest";
import { keepNotes, note, noteError, type DiagnosticNote } from "./diagnostics";

/**
 * What was noted in this test. Each one starts with an empty log that is thrown
 * away afterwards.
 */
let notes: DiagnosticNote[] = [];
beforeEach(() => { notes = []; keepNotes((entry) => { notes.push(entry); }); });
afterEach(() => keepNotes(null));

/**
 * The purpose of the log. If one of these facts got lost, the log would still
 * look fine until somebody needs it.
 */
it("keeps the reason, the place and the details of an error", () => {
  // Act: note an error like the one a phone gives without a connection.
  noteError("uploads", "could not save", Object.assign(new TypeError("Network request failed"), { code: "ECONNRESET" }), { size: 12 });
  // Assert: its words, its code and the caller's detail are there.
  expect(notes[0]).toMatchObject({ area: "uploads", what: "could not save",
    details: { size: 12, error: "TypeError: Network request failed", code: "ECONNRESET" } });
  // The stack leads to this file, where the error was made.
  expect(notes[0].details!.stack).toContain("diagnostics.test");
});

/**
 * Addresses in errors often carry a token, and logs are passed on when somebody
 * asks for help.
 */
it("leaves out keys and what follows an address", () => {
  // Arrange and Act: one message with a password, a token in an address, and
  // two keys.
  noteError("api", "refused", new Error("https://me:pw@host.test/a?token=abc failed, Bearer sk-proj-12345 eyJhbGciOiJIUzI1NiJ9eyJhbGciOiJIUzI1NiJ9.abc"));
  const text = String(notes[0].details!.error);
  // Assert: the address can still be recognized.
  expect(text).toContain("https://host.test/a failed");
  // None of the secrets is left.
  for (const secret of ["abc", "pw", "sk-proj", "eyJ"]) expect(text).not.toContain(secret);
});

/**
 * The other side of the same rule. An id and the name of a file look much like
 * a key, and hiding them would make a note useless.
 */
it("hides keys, but not which chat or call it was, nor the name of a file", () => {
  // Arrange and Act: an id, a path with that id, the name of a file with a
  // digit, and two kinds of keys. The Base64 one has a slash, as a path does.
  const id = "6a46dced-6bb6-4540-b146-f4bfac95af12";
  note("voice", "ended", { id, path: `/api/chat/${id}/messages`, file: "apps/mobile/src/lib/voice2/session.test.ts",
    base64: "q83vEjRWeJCrze8SNFZ4kKvN7xI0VniQ/Kvze8SNFZ4kKvN7xI0Vni=", hex: "0123456789abcdef0123456789abcdef" });
  // Assert: only the two keys are hidden.
  expect(notes[0].details).toEqual({ id, path: `/api/chat/${id}/messages`, file: "apps/mobile/src/lib/voice2/session.test.ts",
    base64: "…", hex: "…" });
});

/**
 * A stack begins with the message. One with a line break could get its second
 * line into the stack, where nobody expects private words. This message has a
 * line that nearly looks like a place in the code.
 */
it("keeps what an error says out of its stack", () => {
  // Arrange and Act: such a message.
  noteError("mail", "failed", new Error("could not reach\n  me@example.test at home"));
  // Assert: the stack has nothing of it.
  expect(notes[0].details!.stack).not.toContain("example.test");
});

/**
 * Stopping a reply or leaving a page ends requests with an error. Those would
 * fill the log with things that went as they should.
 */
it("does not note what was stopped on purpose", () => {
  // Act: note an error of that kind.
  noteError("api", "stopped", Object.assign(new Error("stopped"), { name: "AbortError" }));
  // Assert: no line.
  expect(notes).toHaveLength(0);
});

/**
 * A request that fails every second would push the reason of another problem
 * out of the log, which has a limited size.
 */
it("does not let one problem fill the log", () => {
  // Act: the same note a hundred times.
  for (let i = 0; i < 100; i++) note("api", "again");
  // Assert: the first five, which are enough to see that it repeats.
  expect(notes).toHaveLength(5);
});

/**
 * Notes are written where something has already gone wrong. A second error
 * there would hide the first one, or stop the cleanup.
 */
it("never fails itself", () => {
  // Arrange: a place for notes that is full.
  keepNotes(() => { throw new Error("disk full"); });
  // Act and Assert: neither a note nor an error without any content throws.
  expect(() => note("api", "anything")).not.toThrow();
  expect(() => noteError("api", "anything", null)).not.toThrow();
});
