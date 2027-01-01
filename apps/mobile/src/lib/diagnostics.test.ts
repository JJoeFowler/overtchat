/**
 * Tests of the phone's diagnostic log, from a note to the request that sends
 * it. The log is what's left to look at after a crash or a lost connection, so
 * most of these tests restart the app or break the network. Files are kept in a
 * map, so a second start finds what the first one left, and the clock is a fake
 * one, so the waits of seconds and minutes can be checked exactly.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The fakes that tests change: the phone's files by path, the request, what the
// native side reports, and the listener for front and background.
const mocks = vi.hoisted(() => ({
  files: new Map<string, string>(),
  fetch: vi.fn(),
  exits: [] as object[],
  native: [] as string[],
  keepMessages: vi.fn(),
  appState: null as ((state: string) => void) | null,
  network: vi.fn(),
  /** The address of the chosen server; null means that none is chosen yet. */
  server: "https://chat.test" as string | null,
}));

// Only what the log uses. Files live in the map above, and appending adds to
// the text as the real `append` option does.
vi.mock("expo-file-system", () => ({
  Paths: { document: "doc" },
  Directory: class {
    path: string;
    constructor(...parts: string[]) { this.path = parts.join("/"); }
    create() {}
  },
  File: class {
    path: string;
    constructor(folder: { path: string }, name: string) { this.path = `${folder.path}/${name}`; }
    get exists() { return mocks.files.has(this.path); }
    get size() { return mocks.files.get(this.path)?.length ?? 0; }
    create() { mocks.files.set(this.path, ""); }
    delete() { mocks.files.delete(this.path); }
    textSync() { return mocks.files.get(this.path) ?? ""; }
    copySync(to: { path: string }) { mocks.files.set(to.path, this.textSync()); }
    write(text: string, options?: { append?: boolean }) {
      mocks.files.set(this.path, (options?.append ? this.textSync() : "") + text);
    }
  },
}));
vi.mock("expo-application", () => ({ nativeApplicationVersion: "1.0", nativeBuildVersion: "48" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => ({
  earlierExits: () => mocks.exits, nativeNotes: () => mocks.native, keepCrashMessages: mocks.keepMessages,
}) }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: (_event: string, listener: (state: string) => void) => { mocks.appState = listener; } },
  Platform: { OS: "android", Version: 36 },
}));
vi.mock("expo-network", () => ({ addNetworkStateListener: mocks.network }));
vi.mock("@/lib/server-url", () => ({ getServerUrl: () => mocks.server }));
vi.mock("@/lib/api", () => ({
  authFetch: mocks.fetch,
  // Throws without a server, like the real one, so that a test notices when the
  // log asks for an address before there is one.
  getApiBase: () => {
    if (!mocks.server) throw new Error("Server URL not set");
    return mocks.server;
  },
}));

/**
 * Where the current log file is, written out so that a changed place is
 * noticed: a new version of the app must still find the old notes.
 */
const NOTES = "doc/diagnostics/notes.jsonl";

/** Where the number of the last sent note is kept. */
const PROGRESS = "doc/diagnostics/progress.json";

/** The parts of a sent note these tests look at. */
type Sent = { n: number; what: string; details?: Record<string, unknown> };

/**
 * A fresh start of the app, with the files that the last one left. The modules
 * are loaded again, because the log keeps its state in them; without that, a
 * second start would do nothing. What the shared package holds in `globalThis`
 * survives, unlike in a real restart, but starting the log sets all of it
 * again.
 *
 * @returns The shared package as the app now uses it, for writing notes.
 */
async function startApp() {
  vi.resetModules();
  const { startDiagnostics } = await import("./diagnostics");
  const shared = await import("@overtchat/shared/diagnostics");
  startDiagnostics();
  return shared;
}

/**
 * Reads the notes out of a request.
 *
 * @param call - Which request, counted from 0.
 * @returns The notes in the order they were sent.
 */
function sentNotes(call: number): Sent[] {
  return JSON.parse(mocks.fetch.mock.calls[call][1].body).notes;
}

/**
 * The smallest answer the log can work with.
 *
 * @param status - The HTTP status. `ok` is true below 400 here, which is enough
 *   for the statuses used; a real answer has it only from 200 to 299.
 */
function answer(status: number) {
  return { ok: status < 400, status };
}

// Each test starts with an empty phone, a server that accepts everything, and
// nothing left from the shared package.
beforeEach(() => {
  vi.useFakeTimers();
  mocks.files.clear();
  mocks.server = "https://chat.test";
  delete (globalThis as { __overtchatDiagnostics?: unknown }).__overtchatDiagnostics;
  mocks.exits = [];
  mocks.native = [];
  mocks.keepMessages.mockClear();
  mocks.network.mockReset();
  mocks.fetch.mockReset().mockResolvedValue(answer(204));
});
afterEach(() => vi.useRealTimers());

/**
 * The order is the point: a crash can follow an error at once, so the note must
 * be in the file before the request, not after it. It would catch a log that
 * writes only when it sends.
 */
it("writes a real error to the phone at once, and then sends it", async () => {
  // Arrange and Act: a started app, and a real error from the engine rather
  // than a made-up one, so that its own name and text go through the whole way.
  const { noteError } = await startApp();
  try {
    JSON.parse("{ broken");
  } catch (error) {
    noteError("test", "could not read it", error);
  }

  // Assert: the error is in the file and no request has left yet, which rules
  // out that the file is only written along with the request.
  expect(mocks.files.get(NOTES)).toContain("SyntaxError");
  expect(mocks.fetch).not.toHaveBeenCalled();

  // Act: let the five seconds pass in which notes are collected.
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: one request holds both notes in order, so the start wasn't sent by
  // itself.
  expect(sentNotes(0).map(({ what }) => what)).toEqual(["started", "could not read it"]);
});

/**
 * The log replaces React Native's global handler. If it didn't call the old
 * one, the app would no longer show or report a fatal error, which would be
 * worse than having no note.
 */
it("notes an error that nobody caught, and lets it go on as before", async () => {
  // Arrange: a stand-in for React Native's handler that keeps whatever is set,
  // as the real one does, so that the test can call the handler the log put
  // there.
  const before = vi.fn();
  let handler = before as (error: unknown, isFatal?: boolean) => void;
  vi.stubGlobal("ErrorUtils", { getGlobalHandler: () => handler, setGlobalHandler: (next: typeof handler) => { handler = next; } });
  await startApp();

  // Act: report a fatal error the way React Native does, through the handler
  // that is now set.
  const error = new TypeError("undefined is not a function");
  handler(error, true);
  vi.unstubAllGlobals();

  // Assert: the crash is noted, and the old handler got the same error and the
  // same word that it is fatal.
  expect(mocks.files.get(NOTES)).toMatch(/"what":"crashed".*TypeError/);
  expect(before).toHaveBeenCalledWith(error, true);
});

/**
 * Nobody expected these errors, so their messages can hold anything, also what
 * somebody wrote. Whether that may be kept is the administrator's choice, as
 * for every other error.
 *
 * Catches: a crash or a promise error that is noted with its message although
 * full messages are off, and one that loses its message although they are on.
 */
it.each([false, true])("keeps the message of an error that nobody caught only if it is wanted: %s", async (wanted) => {
  // Arrange: React Native's handler and the engine's tracker, which both keep
  // whatever is set.
  let handler: (error: unknown, isFatal?: boolean) => void = () => {};
  let tracker!: { onUnhandled(id: number, error: unknown): void };
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("ErrorUtils", { getGlobalHandler: () => handler, setGlobalHandler: (next: typeof handler) => { handler = next; } });
  vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker: (options: typeof tracker) => { tracker = options; } });
  const { setFullErrors } = await startApp();
  setFullErrors(wanted);

  // Act
  handler(new Error("private words"), true);
  handler(new Error("private words"), false);
  tracker.onUnhandled(1, new Error("private words"));
  tracker.onUnhandled(2, "private words");
  vi.unstubAllGlobals();

  // Assert: all four are there, with or without what they say.
  const kept = mocks.files.get(NOTES)!;
  expect(kept).toContain('"crashed"');
  expect(kept).toContain('"error nobody caught"');
  expect(kept.match(/"promise error nobody caught"/g)).toHaveLength(2);
  expect(kept.match(/private words/g) ?? []).toHaveLength(wanted ? 4 : 0);
});

/**
 * The engine has room for one tracker of promise errors. The error reporter
 * sets its own when it starts, later than the log, and the log's is gone.
 *
 * Catches: promise errors that never reach the log once the error reporter is
 * on, and a log that takes them away from the error reporter in turn.
 */
it("notes promise errors also after another tracker was set, and passes them on", async () => {
  // Arrange: an app whose error reporter has replaced the tracker.
  let tracker!: { onUnhandled(id: number, error: unknown): void };
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("HermesInternal", { enablePromiseRejectionTracker: (options: typeof tracker) => { tracker = options; } });
  await startApp();
  const reported = vi.fn();
  (globalThis as unknown as { HermesInternal: { enablePromiseRejectionTracker(options: object): void } })
    .HermesInternal.enablePromiseRejectionTracker({ onUnhandled: reported });

  // Act: the app takes the place back and names the error reporter as the next.
  const { notePromiseErrors } = await import("./promiseErrors");
  notePromiseErrors(reported);
  const error = new Error("private words");
  tracker.onUnhandled(7, error);
  vi.unstubAllGlobals();

  // Assert
  expect(mocks.files.get(NOTES)).toContain('"promise error nobody caught"');
  expect(reported).toHaveBeenCalledExactlyOnceWith(7, error);
});

/**
 * Being offline and then restarting is the case the log exists for: a dropped
 * call is followed by closing and opening the app. Notes must neither vanish
 * with the old start nor arrive twice.
 */
it("sends what an earlier start could not send, and nothing twice", async () => {
  // Arrange: a first start without a network, whose one attempt to send fails.
  mocks.fetch.mockRejectedValue(new TypeError("Network request failed"));
  (await startApp()).note("test", "while offline");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);

  // Act: start again with a working network, and the same files.
  mocks.fetch.mockReset().mockResolvedValue(answer(204));
  const { note } = await startApp();
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: the notes of both starts arrive, the older ones first.
  expect(sentNotes(0).map(({ what }) => what)).toEqual(["started", "while offline", "started"]);

  // Act: one more note, for a second request.
  note("test", "later");
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: it is sent alone, so what was accepted before left the queue.
  expect(sentNotes(1).map(({ what }) => what)).toEqual(["later"]);
});

/**
 * After a connection is lost, a request can hang without an error. Without its
 * own time limit, the log would wait for that one forever and never send again.
 */
it("tries again when a request never gets an answer", async () => {
  // Arrange: a first request that ends only when the log itself stops it.
  mocks.fetch.mockImplementationOnce((_address, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  await startApp();

  // Act: the wait before sending, the time limit, and the wait before the next
  // attempt, exactly added up, so that a longer wait anywhere fails.
  await vi.advanceTimersByTimeAsync(5_000 + 20_000 + 60_000);

  // Assert: a second request with the same notes, so nothing was counted as
  // sent.
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
  expect(sentNotes(1)).toEqual(sentNotes(0));
});

/**
 * A server that answers 400 will do so every time. If the log kept trying the
 * same notes, one bad note would block all those after it for good.
 */
it("goes on after notes that the server refuses", async () => {
  // Arrange: a server that refuses the first request and accepts the next.
  mocks.fetch.mockResolvedValueOnce(answer(400));
  const { note } = await startApp();
  await vi.advanceTimersByTimeAsync(5_000);

  // Act: write another note and let it be sent.
  note("test", "next");
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: only the new note is in the second request; the refused one was
  // given up.
  expect(sentNotes(1).map(({ what }) => what)).toEqual(["next"]);
});

/**
 * The app can be newer than the server. Asking an old server every few seconds
 * would cost battery and fill its log for nothing.
 */
it("does not keep asking a server that has no place for notes", async () => {
  // Arrange: a server without the address for notes, and one request that found
  // out.
  mocks.fetch.mockResolvedValue(answer(404));
  const { note } = await startApp();
  await vi.advanceTimersByTimeAsync(5_000);

  // Act: give it a reason to send again, and a whole hour, longer than any of
  // the waits.
  note("test", "next");
  await vi.advanceTimersByTimeAsync(3_600_000);

  // Assert: still only the first request.
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

/**
 * Only the old server has no place for notes. Another one may have, and must get
 * them without a restart of the app. Catches: a plain "stop sending" that forgets
 * which server it was about.
 */
it("sends to another server after one that has no place for notes", async () => {
  mocks.fetch.mockResolvedValueOnce(answer(404));
  const { note } = await startApp();
  await vi.advanceTimersByTimeAsync(5_000);

  mocks.server = "https://other.test";
  note("test", "after the change");
  await vi.advanceTimersByTimeAsync(5_000);

  expect(mocks.fetch.mock.lastCall![0]).toBe("https://other.test/api/diagnostics");
  expect(sentNotes(1).map(({ what }) => what)).toEqual(["started", "after the change"]);
});

/**
 * Asking for the address in the usual way throws before a server is chosen. If
 * sending did that, the error would be noted, the note sent, and so on, until
 * false notes had pushed out real ones.
 */
it("waits quietly until a server is chosen, and then sends everything", async () => {
  // Arrange: a first start of the app, as after installing it.
  mocks.server = null;
  const failed = vi.fn();
  process.on("unhandledRejection", failed);
  const { note } = await startApp();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.files.get(NOTES)!.trim().split("\n")).toHaveLength(1);

  // Act: the person chooses one.
  mocks.server = "https://chat.test";
  note("test", "connected");
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  await new Promise((resolve) => setTimeout(resolve));
  process.off("unhandledRejection", failed);

  // Assert: what waited is there, and nothing failed out of sight.
  expect(sentNotes(0).map(({ what }) => what)).toEqual(["started", "connected"]);
  expect(failed).not.toHaveBeenCalled();
});

/**
 * A crash can leave half a line at the end of the file. The first note after it
 * is the one that explains the crash. Catches: writing that note onto the same
 * line, where neither can be read.
 */
it("keeps the note that follows half a line", async () => {
  mocks.files.set(NOTES, '{"n":7,"at":1,"area":"test","what":"kept"}\n{"n":8,"at":2,"ar');
  await startApp();
  // Another start only knows what can be read from the file.
  await startApp();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(sentNotes(1).map(({ what }) => what)).toEqual(["kept", "started", "started"]);
});

/**
 * Signed out, every request fails until somebody signs in, which can take days.
 * The log must slow down, but not stop as it does for an old server.
 */
it("waits longer while nobody is signed in", async () => {
  // Arrange: a server that asks for signing in.
  mocks.fetch.mockResolvedValue(answer(401));
  await startApp();

  // Act: the first request, and then nine of the ten minutes.
  await vi.advanceTimersByTimeAsync(5_000 + 9 * 60_000);

  // Assert: no second request yet, which rules out the usual wait of one
  // minute.
  expect(mocks.fetch).toHaveBeenCalledTimes(1);

  // Act and Assert: with the tenth minute the next request comes, so it did not
  // give up.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
});

/**
 * A crash can stop the app in the middle of writing either file. The log is
 * most useful right after a crash, so it has to read what is left.
 */
it("starts with half a line and a damaged progress file", async () => {
  // Arrange: one whole note, one cut off, and a progress file that is not JSON,
  // so both ways of reading have to deal with damage.
  mocks.files.set(NOTES, '{"n":7,"at":1,"area":"test","what":"kept"}\n{"n":8,"at":2,"ar');
  mocks.files.set(PROGRESS, "{ damaged");

  // Act: start, and send what was found.
  await startApp();
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: the whole note was kept, and the numbers go on after it: the new
  // note is 8, because the cut-off one could not be read.
  expect(sentNotes(0).map(({ what }) => what)).toContain("kept");
  expect(Math.max(...sentNotes(0).map(({ n }) => n))).toBe(8);
});

/**
 * Android returns the same list of exits at every start. Without a limit and a
 * memory of what was noted, each start would write all of them again.
 */
it("says why Android ended the app, for the newest five times and only once", async () => {
  // Arrange: more exits than are wanted, with a different reason for the
  // newest, so the test can tell which end of the list was kept.
  mocks.exits = Array.from({ length: 8 }, (_, i) => ({
    at: 1_000 + i, reason: i === 7 ? "low memory" : "crash", status: 0, importance: 100, description: null, memoryMb: 300,
  }));

  // Act: start twice with the same list.
  await startApp();
  await startApp();

  // Assert: five notes after two starts, and the newest exit is the last of
  // them.
  const exits = mocks.files.get(NOTES)!.split("\n").filter((line) => line.includes("Android ended it before"));
  expect(exits).toHaveLength(5);
  expect(exits[4]).toContain("low memory");
});

/**
 * A crash as NativeNotes.kt keeps it. Its message stands for something somebody
 * wrote, so that tests can look for it where it must not be.
 */
const crash = JSON.stringify({
  at: 2_000, kind: "crash", thread: "main", error: "java.lang.IllegalStateException",
  message: "private words", stack: "java.lang.IllegalStateException\n at a.B.c(B.kt:1)",
});

/** The lines of the log that came from the native side. */
const nativeNotes = () => mocks.files.get(NOTES)!.split("\n").filter((line) => /crashed in Java|window/.test(line));

/**
 * A crash in Java ends JavaScript with it, so the next start is the first
 * chance to note it. It must be noted once, in the right order with the
 * window's end before it, and without the message, which may be private.
 */
it("says once what crashed in Java, and what happened to the window before it", async () => {
  // Arrange: the crash first, although it happened later, then the window, then
  // a line that was cut off, so that order and damage are both tested.
  mocks.native = [crash, JSON.stringify({ at: 1_000, kind: "window destroyed", finishing: false, callRunning: true }), '{"at":3'];

  // Act: start twice, as the native side keeps its notes after they are read.
  await startApp();
  await startApp();

  // Assert: two notes in the order of their times, with the native details and
  // a readable time, no private words anywhere, and the native side told not to
  // keep messages.
  const notes = nativeNotes().map((line) => JSON.parse(line));
  expect(notes.map(({ what }) => what)).toEqual(["window destroyed", "crashed in Java"]);
  expect(notes[0].details).toMatchObject({ finishing: false, callRunning: true, when: "1970-01-01T00:00:01.000Z" });
  expect(notes[1].details).toMatchObject({ thread: "main", stack: expect.stringContaining("B.kt:1") });
  expect(mocks.files.get(NOTES)).not.toContain("private words");
  expect(mocks.keepMessages).toHaveBeenLastCalledWith(false);
});

/**
 * The counterpart of the test above: with full errors chosen, the message is
 * what explains a crash. A log that always left it out would pass the other
 * test.
 */
it("keeps the message of a crash in Java when full errors are wanted", async () => {
  // Arrange: the choice as an earlier start saved it, because the server hasn't
  // answered yet when the crash is read.
  mocks.files.set(PROGRESS, JSON.stringify({ fullErrors: true }));
  mocks.native = [crash];

  // Act: start once.
  await startApp();

  // Assert: the native side may keep messages from now on, and this one is in
  // the note.
  expect(mocks.keepMessages).toHaveBeenLastCalledWith(true);
  expect(nativeNotes()[0]).toContain("private words");
});

/**
 * Android can destroy the window while a call goes on, and then no start
 * follows that would read the note. Coming back to the front is when it has to
 * be found.
 */
it("notes a window that was destroyed out of sight once the app is in front again", async () => {
  // Arrange: a start with nothing to report, and then a window destroyed later.
  await startApp();
  mocks.native = [JSON.stringify({ at: 1_000, kind: "window destroyed" })];

  // Act and Assert: going to the background alone reads nothing.
  mocks.appState!("background");
  expect(nativeNotes()).toHaveLength(0);

  // Act: come to the front twice, so that noting it again would show.
  mocks.appState!("active");
  mocks.appState!("active");

  // Assert: it is there exactly once.
  expect(nativeNotes()).toHaveLength(1);
});

/**
 * With the screen off during a call, the app doesn't come to the front for
 * hours. If Android then kills it for good, what was noted natively would be lost.
 */
it("fetches the native notes every minute, also out of sight", async () => {
  await startApp();
  mocks.appState!("background");
  mocks.native = [JSON.stringify({ at: 1_000, kind: "window destroyed" })];
  await vi.advanceTimersByTimeAsync(60_000);
  expect(nativeNotes()).toHaveLength(1);
});

/**
 * A call can also be ended by a button outside the app. Without these details,
 * nobody could tell a tap on purpose from one in a pocket. Catches: a note that
 * loses what Android knew at that moment.
 */
it("keeps who ended a call from outside the app, and whether the phone was locked", async () => {
  // The End button also works on a locked phone, so a pocket could have pressed it.
  mocks.native = [JSON.stringify({ at: 1_000, kind: "the call was ended from outside the app",
    cause: "notification", locked: true, screenOn: false })];
  await startApp();
  const line = mocks.files.get(NOTES)!.split("\n").find((text) => text.includes("ended from outside"))!;
  expect(JSON.parse(line).details).toMatchObject({ cause: "notification", locked: true, screenOn: false });
});

/**
 * A walk out of the Wi-Fi explains a lost connection. The phone can report the
 * same network again, which explains nothing. Catches: a change without a note,
 * and a note for each repeat.
 */
it("notes when the phone changes its network, once per change", async () => {
  await startApp();
  const change = mocks.network.mock.calls[0][0];
  const wifi = { type: "WIFI", isConnected: true, isInternetReachable: true };
  change(wifi);
  change({ ...wifi });
  change({ type: "NONE", isConnected: false, isInternetReachable: false });

  const lines = mocks.files.get(NOTES)!.split("\n").filter((text) => text.includes("network changed"));
  expect(lines.map((text) => JSON.parse(text).details)).toEqual([
    { type: "WIFI", connected: true, internet: true }, { type: "NONE", connected: false, internet: false },
  ]);
});

/**
 * Diagnostics start before everything else, so nothing in them may stop the app.
 * Each of the four things that the start needs from Android fails here. Catches:
 * an error that gets out, and a failure without a note.
 */
it("starts all the same when Android refuses its answers, and notes each", async () => {
  mocks.network.mockImplementation(() => { throw new Error("no network service"); });
  Object.defineProperty(mocks, "exits", { configurable: true, get: () => { throw new Error("no exits"); } });
  Object.defineProperty(mocks, "native", { configurable: true, get: () => { throw new Error("no notes"); } });
  mocks.keepMessages.mockImplementationOnce(() => { throw new Error("no crash handler"); });
  try {
    await startApp();
  } finally {
    Object.defineProperty(mocks, "exits", { configurable: true, writable: true, value: [] });
    Object.defineProperty(mocks, "native", { configurable: true, writable: true, value: [] });
  }
  const log = mocks.files.get(NOTES)!;
  for (const what of ["could not follow the phone's network", "could not read earlier exits",
    "could not read the native notes", "could not pass on how much an error may say"]) expect(log).toContain(what);
});

/**
 * The administrator chooses once, on the server, how much an error may say. The
 * phone must follow it from its first note after a restart, and also follow it
 * back when full errors are turned off, because then nothing private may be
 * written any more.
 */
it("follows the server's choice of how much an error may say, also after a restart", async () => {
  // Arrange: a server that wants full errors, and a phone that hasn't asked
  // yet.
  mocks.fetch.mockResolvedValue({ ...answer(200), json: async () => ({ fullErrors: true }) });
  const first = await startApp();
  expect(first.wantsFullErrors()).toBe(false);

  // Act: send the first notes, whose answer holds the choice.
  await vi.advanceTimersByTimeAsync(5_000);
  expect(first.wantsFullErrors()).toBe(true);

  // Act and Assert: after a restart the choice holds before any answer.
  const second = await startApp();
  expect(second.wantsFullErrors()).toBe(true);

  // Act: the server now wants them short.
  mocks.fetch.mockResolvedValue({ ...answer(200), json: async () => ({ fullErrors: false }) });
  await vi.advanceTimersByTimeAsync(5_000);

  // Assert: the phone followed back, so a saved "yes" doesn't last forever.
  expect(second.wantsFullErrors()).toBe(false);
});
