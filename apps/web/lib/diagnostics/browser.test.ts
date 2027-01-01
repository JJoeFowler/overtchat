/**
 * The notes of a page have to reach the server, but never at the price of the
 * page: no endless attempts, no flood of requests, no notes about notes.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepNotes, note } from "@overtchat/shared/diagnostics";

/**
 * What the server answers. Each test that needs something other than 204
 * replaces it.
 */
const answer = vi.fn<() => Promise<Response>>();
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => answer());
/** Stands in for the window, so that a test can send it events. */
let page: EventTarget;
/** Stands in for the navigator, which tells whether the browser is online. */
const connection = { onLine: true };

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  answer.mockImplementation(async () => new Response(null, { status: 204 }));
  page = new EventTarget();
  connection.onLine = true;
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", connection);
  vi.stubGlobal("fetch", fetchMock);
  // The module keeps its state for the life of a page, so each test loads a new
  // one.
  vi.resetModules();
  (await import("./browser")).startBrowserNotes();
});
afterEach(() => {
  keepNotes(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * The notes that were sent so far.
 *
 * @returns The texts of the notes, one list for each request, so that a test
 *   sees which ones went together.
 */
const sent = () => fetchMock.mock.calls.map(([, init]) =>
  (JSON.parse(String(init.body)) as { notes: { what: string }[] }).notes.map(({ what }) => what));
/**
 * Lets time pass, with the timers and promises that fall into it.
 *
 * @param seconds - How long.
 */
const later = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);

/**
 * Problems come in groups. A request for each note would make a page that is in
 * trouble even slower, and a note that is sent twice would look like two
 * problems.
 */
it("sends the notes of a few seconds together, once", async () => {
  // Arrange: two notes at the same moment.
  note("page", "one");
  note("page", "two");
  // Act: wait as long as notes are collected. Before that, nothing may be sent.
  expect(fetchMock).not.toHaveBeenCalled();
  await later(5);
  // Assert: one request has both in their order, at the right address and with
  // its source. Ten minutes later there is still only that one.
  expect(sent()).toEqual([["one", "two"]]);
  expect(fetchMock.mock.calls[0][0]).toBe("/api/diagnostics");
  expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({ source: "web" });
  await later(600);
  expect(fetchMock).toHaveBeenCalledOnce();
});

/**
 * Browsers refuse a request that may outlive the page when it is larger than 64
 * KB. One request with everything would therefore fail each time, and the log
 * would be missing exactly when much had gone wrong.
 */
it("splits many notes into requests that may outlive the page", async () => {
  // Arrange: 300 notes of about 300 bytes, which is more than both limits of a
  // request allow, the number and the size.
  for (let index = 0; index < 300; index += 1) note("page", `${index}`, { text: "word ".repeat(50) });
  // Act: give it time for several requests.
  await later(120);
  // Assert: every note arrives once and in order, and each request stays well
  // below the browser's limit.
  expect(sent().flat()).toEqual(Array.from({ length: 300 }, (_, index) => `${index}`));
  for (const [, init] of fetchMock.mock.calls) {
    expect(String(init.body).length).toBeLessThan(32_000);
    expect(init.keepalive).toBe(true);
  }
});

/**
 * A note about a failed request would have to be sent too, fail too, and so on
 * for as long as the server is away.
 */
it("does not note its own failures, and tries the same notes again later", async () => {
  // Arrange: only the first request fails, as with a short loss of the
  // connection.
  answer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  note("page", "one");
  // Act: the first attempt, then half a minute.
  await later(5);
  await later(30);
  // Assert: no second attempt yet. After a minute the same note is sent again,
  // without a note about the failure beside it, and then never again.
  expect(sent()).toEqual([["one"]]);
  await later(30);
  expect(sent()).toEqual([["one"], ["one"]]);
  await later(600);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

/**
 * Without a login every request is refused, so a page that is left open would
 * ask in vain all day.
 */
it("stops for good when the person is signed out", async () => {
  // Arrange: the server refuses every request.
  answer.mockImplementation(async () => new Response("Unauthorized", { status: 401 }));
  // Act: one note gets the refusal. Then come another note, the end of the
  // page, which normally sends at once, and ten minutes.
  note("page", "one");
  await later(5);
  note("page", "two");
  page.dispatchEvent(new Event("pagehide"));
  await later(600);
  // Assert: it stayed at the one request.
  expect(fetchMock).toHaveBeenCalledOnce();
});

/**
 * Notes that are refused for their form would be refused every time. If they
 * were kept, they would stand in front of all later ones.
 */
it("drops notes that the server cannot read", async () => {
  // Arrange: the answer that the server gives to notes of the wrong form.
  answer.mockImplementation(async () => new Response("Invalid notes", { status: 400 }));
  note("page", "one");
  // Act: ten minutes, enough for several attempts.
  await later(600);
  // Assert: there was one.
  expect(fetchMock).toHaveBeenCalledOnce();
});

/**
 * A lost connection is one of the main things to look into, and its notes are
 * written while nothing can be sent.
 */
it("keeps notes while offline", async () => {
  // Arrange: a note while the browser says it is offline. No request may even
  // be tried.
  connection.onLine = false;
  note("page", "one");
  await later(600);
  expect(fetchMock).not.toHaveBeenCalled();
  // Act: the browser reports that it is back.
  connection.onLine = true;
  page.dispatchEvent(new Event("online"));
  await later(5);
  // Assert: the note arrives soon after, without anything new to cause it.
  expect(sent()).toEqual([["one"]]);
});

/**
 * The last notes before a page is closed are often the ones that explain why
 * somebody closed it. Timers don't run any more by then.
 */
it("sends what is left when the page goes away", () => {
  // Arrange: a note that is still waiting for its five seconds.
  note("page", "one");
  // Act: the page goes away.
  page.dispatchEvent(new Event("pagehide"));
  // Assert: it was sent at once, without any time passing.
  expect(sent()).toEqual([["one"]]);
});

/**
 * These are the problems that no code expected, so nothing else would tell
 * about them. Their messages can hold anything, also what somebody wrote.
 */
it("notes errors that nobody caught", async () => {
  // Arrange and Act: an error whose words come from the browser, and a
  // rejection with words of unknown origin.
  page.dispatchEvent(Object.assign(new Event("error"), { error: new TypeError("x is undefined"), lineno: 3, colno: 4 }));
  page.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new Error("private words") }));
  await later(5);
  // Assert: the browser's own words are kept with the line, and of the other
  // one only the kind.
  const { notes } = JSON.parse(String(fetchMock.mock.calls[0][1].body));
  expect(notes).toMatchObject([
    { area: "page", what: "an error nobody caught", details: { error: "TypeError: x is undefined", line: 3 } },
    { area: "page", what: "a rejection nobody handled", details: { error: "Error" } },
  ]);
  expect(JSON.stringify(notes)).not.toContain("private");
});

/**
 * On the sign-in page the first note is refused, because nobody is signed in,
 * and signing in with a password doesn't load the page again.
 *
 * Catches: a page that stays silent for the rest of its life after that, and
 * one that sends the notes from before, which the server has already refused.
 */
it("sends notes again after somebody has signed in", async () => {
  // Arrange: the refusal on the sign-in page.
  answer.mockImplementationOnce(async () => new Response("Unauthorized", { status: 401 }));
  note("page", "before");
  await later(5);
  // Act: the person signs in, and something goes wrong after that.
  (await import("./browser")).resumeBrowserNotes();
  note("page", "after");
  await later(5);
  // Assert
  expect(sent()).toEqual([["before"], ["after"]]);
});

/**
 * A request can leave before the sign-in, and its refusal can arrive after it.
 * Catches: taking that old answer for one about the person who is signed in now.
 */
it("isn't stopped by a refusal from before the sign-in", async () => {
  // Arrange: a request whose answer is still on its way.
  let refuse!: () => void;
  answer.mockImplementationOnce(() => new Promise((resolve) => {
    refuse = () => resolve(new Response("Unauthorized", { status: 401 }));
  }));
  note("page", "one");
  await later(5);
  // Act: the sign-in, then the late refusal.
  (await import("./browser")).resumeBrowserNotes();
  refuse();
  await later(60);
  // Assert: the note was sent again, and this time it was taken.
  expect(sent()).toEqual([["one"], ["one"]]);
});
