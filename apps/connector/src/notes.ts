import { keepNotes, type DiagnosticNote } from "@overtchat/shared/diagnostics";

/**
 * Writes one note as one line into the connector's own log, in the server's
 * form: `[area] what {details}`. It goes to the error log, where the connector's
 * other complaints are. The console is looked up each time, because the service
 * replaces it with one that writes to files.
 */
function writeConnectorNote({ area, what, details }: DiagnosticNote): void {
  console.error(`[${area}] ${what}`, details ? JSON.stringify(details) : "");
}

/**
 * Starts keeping the notes of the code that the connector shares with the
 * server. Without this they are dropped. They stay on the connector's computer:
 * the server neither gets them nor passes on its choice to keep full errors.
 */
export function startConnectorNotes(): void {
  keepNotes(writeConnectorNote);
}
