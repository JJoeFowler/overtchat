/**
 * Notes about errors whose words can't be trusted to be free of private things.
 * They say what kind of error it was and where, and what it says only if the
 * words are known to be harmless or the administrator wants them.
 */

import { describeError, note, wantsFullErrors, type NoteDetails } from "./diagnostics";

/**
 * Errors whose words come from the platform, not from a person, a file or
 * another server. `SyntaxError` is missing on purpose: JSON quotes the text it
 * can't read.
 */
const PLATFORM_ERRORS = new Set(["TypeError", "RangeError", "ReferenceError", "TimeoutError"]);

/**
 * The app's own words for an answer with an HTTP status. There is nothing
 * private in them.
 */
const STATUS_MESSAGE = /^(HTTP|The server answered) \d{3}\.?$/;
/**
 * A line of a stack that surely is one: it ends with a line and a column. A
 * line of a message such as "at home" doesn't.
 */
const STACK_FRAME = /^(at .*|[^\s@]*@\S+):\d+:\d+\)?$/;

/**
 * Notes a caught error without its message, for errors that can repeat what
 * somebody wrote, a file's name, or what another server answered. The server's
 * administrator can choose to keep the message too.
 *
 * In that case the whole description is put over the careful one, so the note
 * has everything from both. Something that was stopped on purpose leaves no
 * note.
 *
 * @param area - the part of the app, such as "chat".
 * @param what - what failed, in fixed words without anything private.
 * @param error - whatever was caught.
 * @param details - more facts, which must not be private. The error's own win
 *   over those of the same name.
 */
export function noteErrorKind(area: string, what: string, error: unknown, details?: NoteDetails): void {
  if (nameOf(error) === "AbortError") return;
  const words = wantsFullErrors() ? describeError(error) : {};
  note(area, what, { ...details, ...errorKind(error), ...words });
}

/**
 * Says what kind of error it is and where it happened, without its message.
 *
 * The message is only kept if `hasPlainWords` knows that it is harmless. The
 * status is looked for in the error itself, then in the last error of a series
 * of attempts, then in its cause, because libraries wrap the answer of a server
 * in different ways. Of a cause only the name and the code are taken. The stack
 * loses every line that isn't surely a place in the code.
 *
 * @param error - whatever was caught. If it is no `Error`, only its name or its
 *   type is given, never a text that was thrown.
 * @returns details for a note.
 */
export function errorKind(error: unknown): NoteDetails {
  if (!(error instanceof Error)) return { error: nameOf(error) ?? typeof error };
  const { code, stack, error: words } = describeError(error);
  const { cause, lastError } = error as Error & { cause?: unknown; lastError?: unknown };
  const frames = typeof stack === "string"
    ? stack.split("\n").filter((line) => STACK_FRAME.test(line)).join("\n")
    : "";
  const status = statusOf(error) ?? statusOf(lastError) ?? statusOf(cause);
  // Left out when unknown, so that they do not hide the same detail of the caller.
  return {
    error: hasPlainWords(error) ? words : error.name,
    ...(code === undefined ? {} : { code }),
    ...(status === undefined ? {} : { status }),
    ...(cause instanceof Error ? { cause: cause.name, causeCode: describeError(cause).code } : {}),
    ...(frames ? { stack: frames } : {}),
  };
}

/**
 * Whether an error's message can be kept, because its words are known to come
 * from the platform or from the app itself.
 *
 * Everything else is assumed to be private. A message with an address doesn't
 * pass, whatever its kind, since that names a server. SQLite's messages pass,
 * except for the one kind of error that can repeat part of the query.
 *
 * @param error - the error that was caught.
 */
function hasPlainWords(error: Error): boolean {
  if (error.message.includes("://")) return false;
  if (STATUS_MESSAGE.test(error.message)) return true;
  // SQLite repeats part of the query only in this one kind of error.
  if (error.name === "SqliteError") return (error as { code?: unknown }).code !== "SQLITE_ERROR";
  return PLATFORM_ERRORS.has(error.name) ||
    (typeof DOMException !== "undefined" && error instanceof DOMException);
}

/**
 * The error's name, also from something that isn't an `Error` but looks like
 * one, as errors from another window or library do. Undefined if it has none.
 */
function nameOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { name } = error as { name?: unknown };
  return typeof name === "string" ? name : undefined;
}

/**
 * The HTTP status of an error, which some libraries call `status` and others
 * `statusCode`. Undefined if it is no error with a status.
 */
function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  return [status, statusCode].find((value) => typeof value === "number") as number | undefined;
}
