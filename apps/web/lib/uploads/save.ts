/**
 * Saves uploaded files. Single uploads and the files of an archive go through
 * the same code, so the same limits hold for both.
 */

import "server-only";
import fs from "node:fs/promises";
import { CLIENT_HEADER } from "@overtchat/shared";
import { note } from "@overtchat/shared/diagnostics";
import { getPersonalization } from "@/lib/db/personalization";
import { createUpload, uploadPath } from "@/lib/db/uploads";
import {
  extractFile,
  MAX_BYTES_DOC,
  MAX_BYTES_IMAGE,
  MAX_BYTES_TEXT,
  type UploadCategory,
} from "@/lib/extract";

/**
 * A stored file, as the clients get it: where to load it, what it is, how large
 * it is in bytes, how many pages it has if that is known, and whether its text
 * was too long and had to be cut.
 */
export interface SavedUpload {
  url: string;
  mediaType: string;
  filename: string;
  category: UploadCategory;
  size: number;
  pageCount: number | null;
  truncated: boolean;
}

/**
 * The largest size a file may have, by its kind: images, documents that have to
 * be unpacked and read, and text, which has the lowest limit.
 *
 * Documents are recognized by their name as well as by their type, since many
 * phones and browsers send no useful type. The newer spreadsheets and Word
 * files both have "officedocument" in theirs; the old `.xls` is recognized by
 * its extension.
 *
 * @param mediaType - The type that the client gave.
 * @param filename - The file's name; only its extension counts.
 * @returns The limit in bytes.
 */
export function sizeCap(mediaType: string, filename: string): number {
  if (mediaType.startsWith("image/")) return MAX_BYTES_IMAGE;
  if (/\.(pdf|docx|xlsx|xls)$/i.test(filename)) return MAX_BYTES_DOC;
  if (mediaType === "application/pdf" || mediaType.includes("officedocument")) return MAX_BYTES_DOC;
  return MAX_BYTES_TEXT;
}

/**
 * Reads a file and keeps it.
 *
 * 1. Reads the text first, so that a file that can't be read is never stored.
 * 2. An image gets the person's limit for photos at this moment. It is stored
 *    whole; the smaller copy is made each time it is sent to a model. The limit
 *    stays with the image, because a later change of the setting would
 *    otherwise change older chats, and providers charge a changed chat in full
 *    again.
 * 3. Writes the file under a new id, and only then the row in the database. If
 *    either fails, the file is removed, also one that was only half written.
 *
 * @param input - The owner, the file's bytes, its name as the person knows it,
 *   and the type that the client gave. The caller has checked the size.
 * @returns The stored file, with the type that was recognized and not the one
 *   that was given.
 * @throws {ExtractionError} When the file can't be read or is of an unknown
 *   kind.
 * @throws {Error} When the disk, the database or a library that reads the file
 *   fails.
 */
export async function saveUpload(input: {
  userId: string;
  bytes: Buffer;
  filename: string;
  mediaType: string;
}): Promise<SavedUpload> {
  const { userId, bytes, filename, mediaType } = input;
  const result = await extractFile({ buffer: bytes, filename, mediaType });
  const imageMaxSide =
    result.category === "image" ? await imageLimit(userId) : null;
  const id = crypto.randomUUID();
  const saved = {
    filename,
    mediaType: result.mediaType,
    category: result.category,
    size: bytes.byteLength,
    pageCount: result.pageCount,
    truncated: result.truncated,
  };
  try {
    await fs.writeFile(uploadPath(id), bytes);
    await createUpload({ id, userId, extractedText: result.text, imageMaxSide, ...saved });
  } catch (err) {
    // Without its row, nothing would ever find and remove the file. That goes
    // for half a file too, as a full disk leaves it.
    await fs.rm(uploadPath(id), { force: true });
    throw err;
  }
  return { url: `/api/uploads/${id}`, ...saved };
}

/**
 * The longest side the user wants photos sent with, or null for full size.
 *
 * @param userId - The owner of the photo.
 * @returns The limit in pixels, or null when the switch for full size is on.
 */
async function imageLimit(userId: string): Promise<number | null> {
  const { imageMaxSide, sendFullImages } = await getPersonalization(userId);
  return sendFullImages ? null : imageMaxSide;
}

/**
 * Records why an upload was refused, without the file's name or contents.
 *
 * It goes to the notes and to the console. The type is what helps most: a phone
 * once sent photos under a type that didn't fit them, and nothing showed it.
 *
 * @param req - The request, for the version of the client that sent it.
 * @param status - The status it was refused with.
 * @param file - The file, if there was one.
 */
export function logRefusedUpload(
  req: Request,
  status: number,
  file?: { type: string; size: number },
): void {
  note("uploads", "a file was refused", {
    status,
    mediaType: file?.type,
    size: file?.size,
    client: req.headers.get(CLIENT_HEADER) ?? "web",
  });
  console.warn("[uploads] refused", {
    status,
    mediaType: file?.type,
    size: file?.size,
    client: req.headers.get(CLIENT_HEADER) ?? "web",
  });
}
