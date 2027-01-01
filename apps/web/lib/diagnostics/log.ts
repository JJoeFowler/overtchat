/**
 * The log files of the server: notes about what went wrong, one JSON object a
 * line.
 */

import "server-only";
import fs from "node:fs";
import path from "node:path";
import type { DiagnosticNote } from "@overtchat/shared/diagnostics";

/**
 * The folder of the log files, next to the database, so that the notes survive
 * an update of the server.
 */
export const NOTES_FOLDER = path.join(path.dirname(process.env.DATABASE_URL ?? "./data/chat.db"), "diagnostics");
/**
 * A log file larger than this (5 MB) is put aside and a new one begun, so that
 * the log can't fill the disk.
 */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/**
 * Adds notes to one log file. There is a file for each person and kind of
 * client, and one for the server itself.
 *
 * The name becomes a file name, and it holds an id that came from outside, so
 * every character but letters, digits, "_" and "-" is replaced by "_". A name
 * can then never lead out of the folder.
 *
 * A file that has passed `MAX_FILE_BYTES` is renamed to "…-older.jsonl" first,
 * which replaces the older one before it. Each log thus takes about twice that
 * size at most, plus one batch. The files are written synchronously, so that
 * the notes are handed over to the system before anything else can happen, such
 * as the end of the process.
 *
 * @param name - Which log it is, such as "server" or "<person's id>-web".
 * @param notes - The notes, oldest first. The time of each is written as ISO
 *   8601 in UTC, under `time`.
 * @throws {Error} When the folder or the file can't be written.
 */
export function writeNotes(name: string, notes: DiagnosticNote[]): void {
  const file = path.join(NOTES_FOLDER, `${name.replace(/[^\w-]/g, "_")}.jsonl`);
  fs.mkdirSync(NOTES_FOLDER, { recursive: true });
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > MAX_FILE_BYTES) fs.renameSync(file, file.replace(/\.jsonl$/, "-older.jsonl"));

  const lines = notes.map(({ at, ...entry }) =>
    JSON.stringify({ time: new Date(at).toISOString(), ...entry }));
  fs.appendFileSync(file, `${lines.join("\n")}\n`);
}

/**
 * Writes a note of the server itself, to its console and to the file
 * "server.jsonl".
 *
 * The console comes first, so the note is seen there even when the file can't
 * be written. This is the function that `keepNotes` gets when the server
 * starts, and `note` catches what it throws.
 *
 * @param entry - The note, with its private words already left out.
 * @throws {Error} When the file can't be written.
 */
export function writeServerNote(entry: DiagnosticNote): void {
  console.log(`[${entry.area}] ${entry.what}`, entry.details ? JSON.stringify(entry.details) : "");
  writeNotes("server", [entry]);
}
