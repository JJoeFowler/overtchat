/**
 * Writes failed Host Connector work to the server's own log without copying
 * private words into it.
 */

import { HostConnectorRequestError } from "@overtchat/agent-bridge";
import { noteError, type NoteDetails } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

/**
 * Notes a caught error of the coding-agent features under the area "agents".
 *
 * How much is kept depends on who wrote the error's message. A
 * `HostConnectorRequestError` carries the words of a program on somebody's
 * machine, which can name files, branches or prompts, so only its kind, code
 * and stack positions are kept (`noteErrorKind`; the administrator's setting
 * for full errors adds the message). Every other error comes from this server,
 * such as "The OvertChat Host Connector is offline.", and keeps its message,
 * because that message is usually the whole explanation.
 *
 * The routes answer the person with the reason as before. This note exists
 * because nothing else remembered that something had failed. It never throws,
 * and an `AbortError` is dropped, because stopping something on purpose is not
 * a failure.
 *
 * @param what - What failed, as a fixed phrase such as "listing a folder
 *   failed". Never put a value from the request in it.
 * @param error - The caught value, of any type.
 * @param details - Ids and fixed words that help to find the case, such as
 *   `connectionId`. No paths, names or commands' text.
 */
export function noteConnectorError(what: string, error: unknown, details?: NoteDetails): void {
  if (error instanceof HostConnectorRequestError) noteErrorKind("agents", what, error, details);
  else noteError("agents", what, error, details);
}
