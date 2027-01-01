/**
 * The administrator's choice of how much the log keeps about an error, stored
 * in a file beside the log.
 */

import "server-only";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { setFullErrors } from "@overtchat/shared/diagnostics";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { NOTES_FOLDER } from "@/lib/diagnostics/log";

/**
 * Beside the log and not in the database, so the choice can be read before the
 * database is ready.
 */
const FILE = path.join(NOTES_FOLDER, "settings.json");

/**
 * `fullErrors` true keeps the whole messages of errors, which can repeat what
 * somebody wrote.
 */
export const errorDetailSchema = z.object({ fullErrors: z.boolean() });
type ErrorDetail = z.infer<typeof errorDetailSchema>;

/**
 * Reads the choice.
 *
 * Without a file, or with one that is damaged, the answer is the careful one:
 * no full messages. Too little in the log is a nuisance, but private words in
 * it can't be taken back. A file that is there and can't be read is noted, since
 * somebody's choice is lost with it.
 *
 * @returns The stored choice, or `{ fullErrors: false }`.
 */
export function readErrorDetail(): ErrorDetail {
  try {
    return errorDetailSchema.parse(JSON.parse(fs.readFileSync(FILE, "utf8")));
  } catch (error) {
    // Without a file nobody has chosen yet. Any other failure undoes a choice.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      noteErrorKind("diagnostics", "could not read how much an error may say", error);
    }
    return { fullErrors: false };
  }
}

/**
 * Stores the choice and makes it count at once, without a restart.
 *
 * The file is written first. If that fails, the log goes on as before, and the
 * person learns that nothing was saved.
 *
 * @param detail - The new choice.
 * @throws {Error} When the file can't be written.
 */
export function saveErrorDetail(detail: ErrorDetail): void {
  fs.mkdirSync(NOTES_FOLDER, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(detail));
  setFullErrors(detail.fullErrors);
}
