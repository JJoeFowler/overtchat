/** Connects the shared notes with the server's log when the server starts. */

import "server-only";
import { keepNotes, note, setFullErrors } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { readErrorDetail } from "@/lib/diagnostics/detail";
import { writeServerNote } from "@/lib/diagnostics/log";

/**
 * Makes the server write its notes to the log, and note errors that nobody
 * caught and its own end, with the exit code.
 *
 * `keepNotes` comes first, because notes are dropped until it has run. The
 * stored choice about full messages is read next.
 *
 * It must only watch. Adding a listener for an uncaught error normally changes
 * what Node.js does with it, so the comments below say how that is avoided.
 * Called once, from `register`.
 */
export function startServerNotes(): void {
  keepNotes(writeServerNote);
  setFullErrors(readErrorDetail().fullErrors);

  // Only watches: what happens to the process afterwards stays the same.
  process.on("uncaughtExceptionMonitor", (error, origin) =>
    noteErrorKind("server", "an error nobody caught", error, { origin }));

  // Tells an ordinary end from a kill, which leaves nothing. Only synchronous
  // work still runs here, and writing a note is that.
  process.once("exit", (code) => note("server", "the server ends", { code }));

  // The first listener for this event is what keeps Node from ending the
  // process. Next has added its own by now; without it, the monitor above
  // sees the rejection instead.
  if (process.listenerCount("unhandledRejection") > 0) {
    process.on("unhandledRejection", (reason) =>
      noteErrorKind("server", "a rejection nobody handled", reason));
  }
}
