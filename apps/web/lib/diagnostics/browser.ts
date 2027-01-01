/**
 * Collects the notes of a browser page and sends them to the server, where a
 * problem can be looked into later.
 */

import {
  keepNotes,
  MAX_NOTES_PER_REQUEST,
  NOTES_PATH,
  type DiagnosticNote,
} from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { apiUrl } from "@/lib/api-url";

/**
 * The most notes that wait in the page. Beyond it the oldest are dropped, so a
 * long time offline can't fill the memory.
 */
const MAX_KEPT = 500;
/**
 * Notes are sent this long after the first one, together with those that follow
 * it.
 */
const SEND_AFTER_MS = 5_000;
/**
 * How long to wait after a failed attempt, so that a server in trouble isn't
 * asked again and again.
 */
const RETRY_AFTER_MS = 60_000;

/** Browsers allow 64 KB for all requests together that may outlive the page. */
const MAX_BATCH_BYTES = 30_000;

/** Signed out, not allowed, or a server from before this route. */
const STOP_STATUSES = new Set([401, 403, 404, 405]);

/** Whether the listeners are in place. */
let started = false;
/**
 * Whether the server has refused for good. Until the page is loaded again, or
 * somebody signs in, nothing is kept.
 */
let stopped = false;
/**
 * How often `resumeBrowserNotes` was called. A request remembers it, to
 * recognize a refusal that was meant for the time before.
 */
let resumed = 0;
/** Notes that still have to be sent, oldest first. */
let kept: DiagnosticNote[] = [];
/** Notes that are on their way. */
let sending: DiagnosticNote[] = [];
/** The planned next attempt. */
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Keeps this page's notes and sends them to the server.
 *
 * Besides the notes that the app writes itself, it notes errors and rejections
 * that nobody caught, by their kind, since their messages can hold private
 * words. It also sends what has piled up when the connection returns, and when
 * the page goes away, which is the last chance.
 *
 * Outside a browser and on a second call it does nothing.
 */
export function startBrowserNotes(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  keepNotes(keep);

  window.addEventListener("error", (event) =>
    noteErrorKind("page", "an error nobody caught", event.error, { line: event.lineno, column: event.colno }));
  window.addEventListener("unhandledrejection", (event) =>
    noteErrorKind("page", "a rejection nobody handled", event.reason));
  window.addEventListener("online", () => {
    clearTimeout(timer);
    timer = undefined;
    schedule(SEND_AFTER_MS);
  });
  window.addEventListener("pagehide", () => void send());
}

/**
 * Lets the page send notes again after the server has refused them.
 *
 * On the sign-in page every request is refused, and the notes stop. Signing in
 * with a password doesn't load the page again, so without this they would stay
 * off for as long as the page is open. Whoever changes who is signed in calls
 * it, also when signing out: at worst one more request is refused then, and the
 * notes stop again.
 *
 * What was dropped before stays dropped. A request that is still on its way
 * can't stop the notes any more, see `send`.
 */
export function resumeBrowserNotes(): void {
  resumed += 1;
  stopped = false;
}

/**
 * Takes one note from the shared `note` function and plans to send it.
 *
 * @param note - The note, with its private words already left out.
 */
function keep(note: DiagnosticNote): void {
  if (stopped) return;
  kept.push(note);
  if (kept.length > MAX_KEPT) kept.shift();
  schedule(SEND_AFTER_MS);
}

/**
 * Plans the next attempt, unless one is planned already, there is nothing to
 * send, or the server has refused for good.
 *
 * If a request is still on its way when the time comes, it waits another
 * `SEND_AFTER_MS`, so that notes arrive in order.
 *
 * @param delay - How long to wait, in milliseconds.
 */
function schedule(delay: number): void {
  if (stopped || timer !== undefined || kept.length + sending.length === 0) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (sending.length === 0) void send();
    else schedule(SEND_AFTER_MS);
  }, delay);
}

/**
 * Sends the oldest notes in one request, and decides what happens to them.
 *
 * Never notes its own failures: each would have to be sent as well.
 *
 * - The server took them: they are done.
 * - It can't read them (400) or finds them too large (413): they are dropped,
 *   because it would refuse them every time and hold up all later ones.
 * - It doesn't want notes from this page (`STOP_STATUSES`): everything is
 *   dropped and nothing is sent any more, until `resumeBrowserNotes`. If that
 *   was called while the request was on its way, the refusal was about the time
 *   before the sign-in, and the notes are tried again like after any failure.
 * - Anything else, also no connection: they go back to the front of `kept`, and
 *   the next attempt is in a minute, or sooner if a new note has already
 *   planned one.
 *
 * While the browser says that it is offline, nothing is tried; the "online"
 * event starts it again. `keepalive` lets the request finish after the page has
 * gone.
 *
 * @returns When the attempt is over. It never rejects.
 */
async function send(): Promise<void> {
  if (stopped || kept.length === 0 || navigator.onLine === false) return;
  const batch = takeBatch();
  const resumedBefore = resumed;
  sending = [...sending, ...batch];

  let delivered = false;
  try {
    const response = await fetch(apiUrl(NOTES_PATH), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "web", notes: batch }),
      keepalive: true,
    });
    if (STOP_STATUSES.has(response.status) && resumed === resumedBefore) {
      stopped = true;
      kept = [];
    }
    // Notes the server cannot read would be refused every time.
    delivered = response.ok || response.status === 400 || response.status === 413;
  } catch {
    // Offline, or the server is away: the notes wait for the next try.
  }

  sending = sending.filter((note) => !batch.includes(note));
  if (!delivered && !stopped) kept = [...batch, ...kept].slice(-MAX_KEPT);
  schedule(delivered ? SEND_AFTER_MS : RETRY_AFTER_MS);
}

/**
 * Takes the oldest notes that fit into one request out of `kept`.
 *
 * A request holds at most `MAX_NOTES_PER_REQUEST` notes and about
 * `MAX_BATCH_BYTES` bytes, counted as UTF-8, because browsers count bytes and
 * not characters. The first note is always taken, even if it is too large by
 * itself, or it would block the others forever.
 *
 * @returns The notes to send, oldest first.
 */
function takeBatch(): DiagnosticNote[] {
  const encoder = new TextEncoder();
  let bytes = 0;
  let count = 0;
  for (const note of kept.slice(0, MAX_NOTES_PER_REQUEST)) {
    bytes += encoder.encode(JSON.stringify(note)).length + 1;
    if (count > 0 && bytes > MAX_BATCH_BYTES) break;
    count += 1;
  }
  return kept.splice(0, count);
}
