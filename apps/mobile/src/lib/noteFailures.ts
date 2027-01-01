/**
 * Notes for failures whose error text could give something away: names of
 * files, addresses, or words from a chat. Also the notes about requests to the
 * server, kept to one per change, so that a lost connection doesn't fill the
 * log.
 */

import { note, noteError, NOTES_PATH, wantsFullErrors } from "@overtchat/shared/diagnostics";

/**
 * Notes an error without its message, which can name a file, an address or a
 * chat. The type, the code, the status and the stack remain, which is usually
 * enough to find the place. While the server's administrator has chosen full
 * errors, the message is kept too.
 *
 * @param area - The part of the app, such as "uploads".
 * @param what - What failed, as a fixed sentence without private words.
 * @param error - What was caught. One that only says that something was stopped
 *   on purpose is not noted.
 * @param details - More facts for the note. `noteError` hides keys in them, as
 *   in every note, but nothing else, so they must not hold anything private.
 */
export function noteErrorKind(
  area: string,
  what: string,
  error: unknown,
  details?: Parameters<typeof noteError>[3],
): void {
  noteError(area, what, wantsFullErrors() ? error : withoutMessage(error), details);
}

/**
 * Makes a copy of an error that no longer says what was in its message. The
 * original stays as it is, because the caller may still show it.
 *
 * A thrown text becomes the word "text", because the text is itself the
 * message. Other values that aren't errors are returned as they are:
 * `noteError` only notes their type. The message is also taken out of the
 * stack, whose first line repeats it.
 *
 * @param error - What was caught.
 * @returns Something `noteError` can take. A `cause` is left out, because it
 *   has a message too.
 */
function withoutMessage(error: unknown): unknown {
  if (typeof error === "string") return "text";
  if (!(error instanceof Error)) return error;
  const { name, message, code, status } = error as Error & { code?: unknown; status?: unknown };
  // The stack starts with the message.
  const stack = error.stack?.replace(message, "");
  return Object.assign(new Error(), { name, code, status, stack });
}

/**
 * Makes a handler for the catch of `Linking.openURL`, whose errors hold the
 * whole address. The note says only where the link was.
 *
 * @param from - The place in the app the link was on, such as "a chat message".
 * @returns A function that notes the error it is given and throws nothing.
 */
export function noteLinkFailed(from: string): (error: unknown) => void {
  return (error) => noteErrorKind("links", "could not open a link", error, { from });
}

/**
 * The requests that failed the last time, by what was asked, with their status.
 */
const refused = new Map<string, number>();

/** Whether the last request got no answer at all. */
let unanswered = false;

/**
 * Notes a request the server refused. `authFetch` and the few places that don't
 * use it call this for every answer, so it has to be quiet about most of them:
 *
 * - Requests that send the notes are never noted. A note about one would have
 *   to be sent too, and that would never end.
 * - After requests without an answer, the first answer of any kind is noted,
 *   which shows how long the connection was gone.
 * - An answer below 400 clears what is known about that request. A 404 to the
 *   question whether a reply is running is not a refusal either: it is how the
 *   server says "none".
 * - A request asked again and again, such as a list that is polled, is noted
 *   only when its status changes. The memory for this is emptied at 200
 *   requests, so it can't grow forever; at worst something is then noted twice.
 *
 * @param address - The whole address. Only its path is noted, without the
 *   query, which can hold a search.
 * @param method - The HTTP method, such as "GET".
 * @param status - The HTTP status of the answer.
 */
export function noteAnswer(address: string, method: string, status: number): void {
  const path = pathOf(address);
  // The notes are sent this way too, and one about that would never end.
  if (path.endsWith(NOTES_PATH)) return;
  if (unanswered) {
    unanswered = false;
    note("network", "requests are answered again");
  }
  const request = `${method} ${path}`;
  if (status < 400) {
    refused.delete(request);
    return;
  }
  // A chat that has no reply under way is answered like this.
  if (status === 404 && path.endsWith("/stream/status")) return;
  if (refused.get(request) === status) return;
  if (refused.size >= 200) refused.clear();
  refused.set(request, status);
  note("network", "the server refused a request", { method, path, status });
}

/**
 * Notes the first request that gets no answer, and not the ones after it, until
 * `noteAnswer` sees an answer again. Being offline makes every request fail,
 * and one note says all there is to say.
 *
 * @param address - The whole address. Only its path is noted.
 * @param method - The HTTP method.
 * @param error - What the request threw. Its message is left out unless full
 *   errors are wanted, because Android's names the server and its IP address.
 */
export function noteNoAnswer(address: string, method: string, error: unknown): void {
  const path = pathOf(address);
  if (unanswered || path.endsWith(NOTES_PATH)) return;
  unanswered = true;
  // Android's message names the server and its IP address.
  noteErrorKind("network", "a request got no answer", error, { method, path });
}

/**
 * Takes the path out of an address: the first pattern removes the scheme and
 * the server up to the first `/`, `?` or `#`, the second removes the query and
 * the fragment. `URL` isn't used, because an address without a server would
 * make it throw, inside code that must not fail.
 *
 * @param address - A whole address, or only a path.
 * @returns The path, or an empty text if the address has none.
 */
function pathOf(address: string): string {
  return address.replace(/^\w+:\/\/[^/?#]*/, "").replace(/[?#].*$/s, "");
}
