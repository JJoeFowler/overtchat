/**
 * Facts that belong to a note, such as a status or an id. Only plain values, so
 * that a note can always be stored and sent. An undefined one is left out.
 */
export type NoteDetails = Record<string, string | number | boolean | null | undefined>;

/**
 * One line of the log. `at` is its time in milliseconds since 1970, and `what`
 * says what happened in fixed words.
 */
export type DiagnosticNote = {
  at: number;
  /** The part of the app, such as "voice" or "uploads". */
  area: string;
  what: string;
  details?: NoteDetails;
};

/**
 * What stores or sends the notes. It differs in the app, the browser and the
 * server.
 */
type Sink = (note: DiagnosticNote) => void;

/** The longest text that a note keeps of anything, in characters. */
const MAX_TEXT = 300;
/** How many lines of a stack are kept. The first ones lead to the place. */
const STACK_LINES = 6;

/** The same problem in a loop must not push everything else out of the log. */
const REPEAT_WINDOW_MS = 60_000;
const MAX_REPEATS = 5;

/**
 * What all copies of this module share: where notes go, whether whole messages
 * are kept, and how often each note came lately.
 *
 * A server bundles this file more than once, so the state can't live in a
 * module: each copy would have its own, and only one of them would know where
 * notes go. It is kept on the global object, which they all have in common.
 */
type State = { sink: Sink | null; fullErrors?: boolean; repeats: Map<string, { since: number; count: number }> };
const holder = globalThis as typeof globalThis & { __overtchatDiagnostics?: State };
const state: State = (holder.__overtchatDiagnostics ??= { sink: null, repeats: new Map() });

/**
 * Sets where notes go. Until this is called, they are dropped, which is also
 * what tests get that don't ask for them. The counts of repeats start anew, so
 * that a new place misses nothing because of the old one.
 *
 * @param sink - gets each note, already without secrets. Null turns notes off.
 *   It may fail; see `note`.
 */
export function keepNotes(sink: Sink | null): void {
  state.sink = sink;
  state.repeats.clear();
}

/**
 * Decides whether `noteErrorKind` keeps the error's whole message, which says
 * more about the reason, but can repeat what somebody wrote. Keys stay hidden.
 *
 * @param full - what the server's administrator has chosen.
 */
export function setFullErrors(full: boolean): void {
  state.fullErrors = full;
}

/**
 * Whether whole messages are kept. No, until somebody has chosen it, because
 * the careful way must be the one that needs no decision.
 */
export function wantsFullErrors(): boolean {
  return state.fullErrors ?? false;
}

/**
 * Writes one line into the log.
 *
 * It is called from everywhere, also from code that is dealing with an error
 * already, so it must be cheap and must never fail: without a sink it does
 * nothing, and an error of the sink is swallowed. The same note is written at
 * most `MAX_REPEATS` times in `REPEAT_WINDOW_MS`, no matter how its details
 * differ.
 *
 * @param area - the part of the app, such as "voice".
 * @param what - what happened, in fixed words. Nothing that changes from time
 *   to time belongs here, or repeats aren't recognized.
 * @param details - the facts. Things that look like keys are taken out, but
 *   what somebody said or wrote can't be recognized, so the caller must leave
 *   that out.
 */
export function note(area: string, what: string, details?: NoteDetails): void {
  if (!state.sink) return;
  const at = Date.now();
  const repeated = countRepeat(`${area}\n${what}`, at);
  if (repeated > MAX_REPEATS) return;

  const clean = details && cleanDetails(details);
  // A log that fails must never be the reason that something else does.
  try {
    state.sink({ at, area, what, ...(clean ? { details: clean } : {}) });
  } catch {
    // There is nowhere left to write this.
  }
}

/**
 * Notes a caught error, with its message, its code and where it happened.
 * Something that was stopped on purpose is not an error, and leaves no note.
 *
 * An error can repeat what a person wrote. Where that is possible,
 * `noteErrorKind` must be used instead.
 *
 * @param area - the part of the app.
 * @param what - what failed, in fixed words.
 * @param error - whatever was caught, also something that is no `Error`.
 * @param details - more facts. The error's own win over those of the same name.
 */
export function noteError(area: string, what: string, error: unknown, details?: NoteDetails): void {
  if (wasStopped(error)) return;
  note(area, what, { ...details, ...describeError(error) });
}

/**
 * Counts how often a note has come in the current window.
 *
 * A window begins with the first note and lasts `REPEAT_WINDOW_MS`, whatever
 * comes in it. So a problem that never stops still leaves a few lines every
 * minute, which shows that it goes on. When over 500 different notes are
 * remembered, all are forgotten, since a server runs for months and the list
 * must not grow with it.
 *
 * @param key - the area and the words of the note.
 * @param at - the time now, in milliseconds.
 * @returns 1 for the first in its window, 2 for the next, and so on.
 */
function countRepeat(key: string, at: number): number {
  const entry = state.repeats.get(key);
  if (!entry || at - entry.since > REPEAT_WINDOW_MS) {
    if (state.repeats.size > 500) state.repeats.clear();
    state.repeats.set(key, { since: at, count: 1 });
    return 1;
  }
  return ++entry.count;
}

/**
 * Whether an error only says that something was stopped on purpose. It is
 * recognized by its name, since the platforms use different classes for it.
 */
function wasStopped(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/**
 * Takes out of an error what helps to find its reason.
 *
 * An `Error` gives its name with its message, the code and the status if it has
 * them, the name and message of its cause, and the first lines of its stack.
 * Anything else gives its text if it is one, and otherwise only its type,
 * because an unknown object may hold anything. Keys are hidden everywhere, but
 * the message is kept.
 *
 * @param error - whatever was caught.
 * @returns details for a note. What the error doesn't have is left out.
 */
export function describeError(error: unknown): NoteDetails {
  if (!(error instanceof Error)) {
    const text = typeof error === "string" ? error : typeof error;
    return { error: hideSecrets(text) };
  }
  const { code, status, cause } = error as Error & { code?: unknown; status?: unknown };
  return {
    error: hideSecrets(`${error.name}: ${error.message}`),
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
    ...(typeof status === "number" ? { status } : {}),
    ...(cause instanceof Error ? { cause: hideSecrets(`${cause.name}: ${cause.message}`) } : {}),
    ...(error.stack ? { stack: shortStack(error.stack) } : {}),
  };
}

/**
 * Keeps the first lines of a stack that name a place in the code.
 *
 * A stack begins with the message, which can have several lines and has been
 * noted already, or was left out on purpose. So only lines with a place are
 * taken: "at … :12" as Chrome, Node and the phone write it, and
 * "name@file:12:5" as Firefox and Safari do.
 *
 * @param stack - as the error has it.
 * @returns at most `STACK_LINES` lines, without keys and without space around
 *   them.
 */
function shortStack(stack: string): string {
  return stack.split("\n").filter((line) => /^\s*at .*:\d+|^\S*@\S+:\d+:\d+$/.test(line)).slice(0, STACK_LINES)
    .map((line) => hideSecrets(line.trim())).join("\n");
}

/**
 * Takes the undefined values out of the details and the keys out of their
 * texts. The stack is left as it is: `shortStack` has already cleaned it line
 * by line, and it would be cut off here at the length for a single text.
 */
function cleanDetails(details: NoteDetails): NoteDetails {
  return Object.fromEntries(Object.entries(details)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === "string" && key !== "stack" ? hideSecrets(value) : value]));
}

/**
 * Leaves out what follows a "?" in an address, and anything that looks like a
 * key.
 *
 * In this order:
 *
 * 1. In an address, everything from "?" or "#" on, which can hold a search or a
 *    token.
 * 2. In an address, a name and password before the "@".
 * 3. What follows a word such as "token" or "Bearer".
 * 4. Long runs of letters and digits that `looksLikeKey` takes for a key.
 * 5. Everything beyond `MAX_TEXT`. This is last, because the first half of a
 *    key that was cut off would be too short to be recognized.
 *
 * It is a net and not a guarantee: a short key without a word before it stays.
 *
 * @param text - a message, a line of a stack, or a detail.
 * @returns the text with "…" in the place of each key. What is taken out of an
 *   address leaves no mark.
 */
function hideSecrets(text: string): string {
  return text
    .replace(/(\w+:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/(\w+:\/\/)[^\s/@]+@/g, "$1")
    .replace(/\b(bearer|key|token|secret|password|cookie)\b(["']?\s*[:= ]\s*)\S+/gi, "$1$2…")
    .replace(/[\w+/=-]{32,}(\.[\w+/=-]+)*/g, (match) => (looksLikeKey(match) ? "…" : match))
    .slice(0, MAX_TEXT);
}

/** The usual form of an id. Our chats and calls have one. */
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/**
 * Whether a long run of characters is a key. Not the id of a chat or a call,
 * and not the path of a file, since a log without those would be of little use.
 *
 * Without a slash, one digit is enough: a long word without any is most likely
 * just that. With slashes it is a path, unless one of its parts is long and
 * mixes digits, small and capital letters, as Base64 does and names of files
 * rarely do.
 *
 * @param text - at least 32 characters without a space.
 */
function looksLikeKey(text: string): boolean {
  if (UUID.test(text)) return false;
  if (!text.includes("/")) return /\d/.test(text);
  return text.split("/").some((part) => part.length >= 16 && /\d/.test(part) && /[a-z]/.test(part) && /[A-Z]/.test(part));
}

/** Where a client sends its notes on its server. */
export const NOTES_PATH = "/api/diagnostics";
/**
 * How many notes the server accepts at once. A client with more sends them in
 * parts.
 */
export const MAX_NOTES_PER_REQUEST = 200;

/** The server's setting for `setFullErrors`. It is also the answer to sent notes. */
export const ERROR_DETAIL_PATH = `${NOTES_PATH}/detail`;
/** The answer at that address, and what an administrator sends there. */
export type ErrorDetail = { fullErrors: boolean };
