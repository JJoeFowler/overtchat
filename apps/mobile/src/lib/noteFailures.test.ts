/**
 * Tests of what the app notes about failed requests and other failures. Two
 * things matter: private words never get into a note, and a lost connection
 * doesn't fill the log. The tests about requests go through the real
 * `authFetch`, since a rule that isn't used there would protect nothing.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepNotes, NOTES_PATH, setFullErrors, type DiagnosticNote } from "@overtchat/shared/diagnostics";

// The network and the phone's saved settings, the two things that fail here.
const mocks = vi.hoisted(() => ({
  fetch: vi.fn<typeof fetch>(),
  getItem: vi.fn<(key: string) => string | null>(),
}));
// What `authFetch` needs in order to run: a session, a server and the app's
// version.
vi.mock("@/lib/auth/client", () => {
  const client = { getCookie: async () => "session=test" };
  return { getAuthClient: () => client };
});
vi.mock("@/lib/server-url", () => ({ getServerUrl: () => "https://chat.example" }));
vi.mock("expo/fetch", () => ({ fetch: mocks.fetch }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.2.3" } } }));
vi.mock("expo-file-system", () => ({ File: class {} }));
vi.mock("expo-secure-store", () => ({ getItem: mocks.getItem }));

/** The server's address, which no note may contain. */
const server = "https://chat.example";

/** Everything noted in the current test, in order. */
let notes: DiagnosticNote[];

// The modules are loaded anew each time, because they remember which requests
// failed.
beforeEach(() => {
  vi.resetModules();
  mocks.fetch.mockReset();
  mocks.getItem.mockReset();
  notes = [];
  keepNotes((entry) => notes.push(entry));
});
// The shared package outlives a test, so its settings are put back.
afterEach(() => {
  keepNotes(null);
  setFullErrors(false);
});

/**
 * A note about a failed sending would have to be sent as well, fail again and
 * be noted again, without end.
 */
it("never notes a failure to send the notes", async () => {
  // Arrange and Act: the address of the notes fails in both ways a request can,
  // once with an error from the server and once without any answer.
  const { authFetch } = await import("./api");
  mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await authFetch(`${server}${NOTES_PATH}`, { method: "POST" });
  mocks.fetch.mockRejectedValueOnce(new Error("offline"));
  await expect(authFetch(`${server}${NOTES_PATH}`, { method: "POST" })).rejects.toThrow("offline");

  // Assert: neither left a note.
  expect(notes).toEqual([]);
});

/**
 * The app polls the server, so being offline for a while means many failures in
 * a row. The log should say when it began and when it ended, not repeat it.
 */
it("notes being offline once, and when requests are answered again", async () => {
  // Arrange: four failures in a row, fewer than the shared package's own limit
  // of five for the same note, so that limit can't be what makes this pass.
  const { authFetch } = await import("./api");
  mocks.fetch.mockRejectedValue(new Error("offline"));
  for (let i = 0; i < 4; i++) {
    await expect(authFetch(`${server}/api/chats/active`)).rejects.toThrow("offline");
  }

  // Act: the connection comes back, and two requests are answered.
  mocks.fetch.mockResolvedValue(new Response("[]"));
  await authFetch(`${server}/api/chats/active`);
  await authFetch(`${server}/api/chats/active`);

  // Assert: one note for the beginning and one for the end.
  expect(notes.map((entry) => entry.what)).toEqual([
    "a request got no answer",
    "requests are answered again",
  ]);
});

// Two real messages from Android, one for a name that isn't found and one for a
// refused connection. Both name the server, the second also its IP address, and
// a log that is sent somewhere should hold neither.
it.each([
  'Unable to resolve host "chat.example.com": No address associated with hostname',
  "Failed to connect to chat.example.com/203.0.113.5:443",
])("keeps the server's name and address out of the note: %s", async (message) => {
  // Arrange: a request that fails with that message.
  const { authFetch } = await import("./api");
  mocks.fetch.mockRejectedValueOnce(new Error(message));

  // Act: ask. The caller still gets the whole error, since only the note is
  // shortened.
  await expect(authFetch(`${server}/api/chats/active`)).rejects.toThrow(message);

  // Assert: the note has the method and the path but no message, and the name
  // and the address appear nowhere in it, not even in the stack.
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({
    area: "network",
    what: "a request got no answer",
    details: { method: "GET", path: "/api/chats/active", error: "Error: " },
  });
  expect(JSON.stringify(notes)).not.toMatch(/example|203\.0/);
});

/**
 * Leaving a screen stops its requests. That is no failure, and noting it as "no
 * answer" would look like a lost connection.
 */
it("does not note a request the app stopped", async () => {
  // Arrange: a signal that is already stopped, and an error whose name is not
  // "AbortError", as Expo's fetch throws it, so checking the name alone fails.
  const { authFetch } = await import("./api");
  const controller = new AbortController();
  controller.abort();
  mocks.fetch.mockRejectedValue(new Error("fetch failed: The operation was aborted."));

  // Act: ask with that signal.
  await expect(authFetch(`${server}/api/chats`, { signal: controller.signal })).rejects.toThrow();

  // Assert: nothing was noted.
  expect(notes).toEqual([]);
});

/**
 * A list that is polled can be refused every few seconds. Only a change is
 * news, and a search's words, which are in the query, must stay out.
 */
it("notes a refused request when its answer changes, without the query", async () => {
  // Arrange and Act: the same failure twice, another one, a success, and then
  // the failure from before the success again.
  const { authFetch } = await import("./api");
  for (const status of [500, 500, 503, 200, 503]) {
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status }));
    await authFetch(`${server}/api/search?q=private`);
  }

  // Assert: the repeated 500 is noted once. The last 503 is noted again,
  // because the success in between made it a new failure.
  expect(notes.map((entry) => entry.details)).toEqual(
    [500, 503, 503].map((status) => ({ method: "GET", path: "/api/search", status })),
  );
});

/**
 * File errors name the file, and a file's name can be private. The type, the
 * code and the stack must stay, or the note would be of no use.
 */
it("keeps an error's message out of the note", async () => {
  // Arrange: an error whose message holds an address and a file name, and with
  // a code of the kind Expo adds.
  const { noteErrorKind } = await import("./noteFailures");
  const error = Object.assign(new TypeError("no file at /cache/me@example.com.pdf"), {
    code: "ERR_FILE",
  });

  // Act: note it, and a thrown text as well, which has no message to leave out
  // but is one itself.
  noteErrorKind("files", "could not save a file", error);
  noteErrorKind("files", "could not read a file", "taxes.pdf");

  // Assert: the useful parts are there, and the private words are not in any
  // field. The stack is where they would most easily be missed.
  expect(notes[0].details).toMatchObject({ error: "TypeError: ", code: "ERR_FILE" });
  expect(notes[0].details?.stack).toContain("noteFailures.test");
  expect(JSON.stringify(notes)).not.toMatch(/example\.com|taxes/);
});

/**
 * The administrator can choose full errors for a while of looking for a fault.
 * The choice must work at once in both directions.
 */
it("keeps the whole message while full errors are on, and not after", async () => {
  // Arrange: an error whose message names a file.
  const { noteErrorKind } = await import("./noteFailures");
  const error = new TypeError("no file at /cache/taxes.pdf");

  // Act: note the same error with the choice on, and then off.
  setFullErrors(true);
  noteErrorKind("files", "could not save a file", error);
  setFullErrors(false);
  noteErrorKind("files", "could not save a file", error);

  // Assert: the message is in the first note only. It is also in the second
  // error object, so making the short copy must not have been skipped or
  // remembered.
  expect(notes.map((entry) => entry.details?.error)).toEqual([
    "TypeError: no file at /cache/taxes.pdf",
    "TypeError: ",
  ]);
});

/**
 * Preferences are read while modules load. An error there would leave the app
 * unable to open, over a color scheme.
 */
it("starts with the default when a saved preference can't be read", async () => {
  // Arrange: storage that throws, as Android's does when its key no longer
  // fits.
  mocks.getItem.mockImplementation(() => {
    throw new Error("Could not decrypt the value");
  });

  // Act: load the module that reads the theme, which is when it happens in the
  // app.
  const { getThemePref } = await import("./appearance");

  // Assert: the app would start with the system's theme, and the log says why.
  expect(getThemePref()).toBe("system");
  expect(notes[0]).toMatchObject({ area: "settings", what: "could not read a saved preference" });
});
