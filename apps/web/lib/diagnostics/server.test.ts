/**
 * What the server notes about errors that nobody caught, without changing how
 * the process reacts to them.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepNotes, type DiagnosticNote } from "@overtchat/shared/diagnostics";

/** What would have been written to the log. */
const notes = vi.hoisted(() => [] as DiagnosticNote[]);
vi.mock("server-only", () => ({}));
vi.mock("@/lib/diagnostics/log", () => ({ NOTES_FOLDER: "no-such-folder", writeServerNote: (note: DiagnosticNote) => notes.push(note) }));

import { onRequestError } from "../../instrumentation";
import { startServerNotes } from "./server";

/**
 * The events of the process that a listener can change the behavior of, or that
 * are watched.
 */
const EVENTS = ["uncaughtExceptionMonitor", "uncaughtException", "unhandledRejection", "exit"] as const;
type Listener = (...args: unknown[]) => void;
/**
 * The listeners of one event. The process's own types know only some event
 * names.
 */
const listeners = (event: string) => process.listeners(event as "exit") as unknown as Listener[];
/**
 * The listeners that came after the test began. The test runner has its own,
 * which must stay.
 */
const added = (event: string) => listeners(event).filter((listener) => !before[event].includes(listener));

/** The listeners from before the test, by event. */
let before: Record<string, Listener[]>;
beforeEach(() => {
  notes.length = 0;
  before = Object.fromEntries(EVENTS.map((event) => [event, listeners(event)]));
});
afterEach(() => {
  for (const event of EVENTS) for (const listener of added(event)) process.off(event, listener);
  keepNotes(null);
});

/**
 * Listening to "uncaughtException" would keep a broken server running instead
 * of letting it end and start again.
 */
it("notes what nobody caught, without becoming what handles it", () => {
  // Arrange: another listener for rejections, as Next.js has one in the real
  // server. Only then may the notes listen as well.
  process.on("unhandledRejection", function stub() {});
  // Act: connect the notes, and then call the new listeners directly, because a
  // real uncaught error would end the test run.
  startServerNotes();
  expect(added("uncaughtException")).toEqual([]);

  added("uncaughtExceptionMonitor")[0](new TypeError("x is not a function"), "uncaughtException");
  added("unhandledRejection").at(-1)?.(new Error("private words"));
  // Assert: both are in the log, the platform's own words with where they came
  // from, and the private ones not at all.
  expect(notes).toMatchObject([
    { area: "server", what: "an error nobody caught", details: { error: "TypeError: x is not a function", origin: "uncaughtException" } },
    { area: "server", what: "a rejection nobody handled", details: { error: "Error" } },
  ]);
  expect(JSON.stringify(notes)).not.toContain("private");
});

/** Catches: calls that broke because the server went away, with nothing in its log about it. */
it("notes that the server ends, and with which code", () => {
  startServerNotes();
  // The exact event would end the test run too, so only the new listener is called.
  added("exit")[0](143);
  expect(notes).toMatchObject([{ area: "server", what: "the server ends", details: { code: 143 } }]);
});

/**
 * Node.js ends the process after a rejection that nobody handles, but only as
 * long as there is no listener. The notes must not be the first one.
 */
it("leaves Node's own end to a rejection when nothing else handles one", () => {
  // Arrange: say that nobody listens. The test runner does, so this can't be
  // had in earnest.
  const count = vi.spyOn(process, "listenerCount").mockReturnValue(0);
  // Act: connect the notes.
  startServerNotes();
  // Assert: no listener was added. The uncaught-exception monitor sees the
  // rejection instead.
  count.mockRestore();
  expect(added("unhandledRejection")).toEqual([]);
});

/**
 * Addresses hold the ids of chats and what somebody searched for, and headers
 * hold the login.
 */
it("notes a request that failed by its route, not its address", async () => {
  // Arrange: connect the notes to the log.
  startServerNotes();
  // Act: what Next.js passes on, with something private in every place where
  // that is possible.
  await onRequestError(
    new Error("private words"),
    { path: "/api/chats/secret-id?q=private", method: "PATCH", headers: { cookie: "private" } },
    { routerKind: "App Router", routePath: "/api/chats/[id]", routeType: "route", revalidateReason: undefined },
  );
  // Assert: the pattern of the route is enough to find the code, and nothing
  // private is anywhere in the note.
  expect(notes).toMatchObject([{
    area: "server", what: "answering a request failed",
    details: { method: "PATCH", route: "/api/chats/[id]", type: "route", error: "Error" },
  }]);
  expect(JSON.stringify(notes)).not.toMatch(/private|secret-id/);
});
