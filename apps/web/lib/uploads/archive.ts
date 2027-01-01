/**
 * Unpacks ZIP archives that people attach. An archive can come from anywhere
 * and be made to do harm, so nothing it says about itself is trusted: not its
 * sizes, not its number of files, and not its names.
 */

import "server-only";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { MAX_ARCHIVE_FILES } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { ExtractionError, zipEntries, type ZipEntry } from "@/lib/extract";
import { isZip } from "@/lib/import/zip";
import { saveUpload, sizeCap, type SavedUpload } from "@/lib/uploads/save";

/** The largest archive that is taken in, 50 MB. */
export const MAX_BYTES_ARCHIVE = 50 * 1024 * 1024;
/**
 * How much may be unpacked from one archive altogether, 200 MB, also when the
 * files are refused afterwards.
 */
const MAX_BYTES_UNPACKED = 200 * 1024 * 1024;

/**
 * The four bytes "PK\3\4", read as a little-endian number, that stand before
 * the data of each file.
 */
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

/**
 * Works in another thread, so that other requests are still answered while a
 * large file is unpacked.
 */
const inflate = promisify(inflateRaw);

/**
 * The kinds of files that are recognized by a media type, by their extension. A
 * ZIP archive has no media types. Every other file is recognized by its name
 * alone.
 */
const MEDIA_TYPES = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["pdf", "application/pdf"],
]);

/**
 * Unpacks an archive into one upload for each file in it that can be read.
 *
 * 1. Reads the list of files at the archive's end. A leading "./" is removed
 *    from the names, or its dot would make every file look hidden. Folders and
 *    hidden files are dropped without a word.
 * 2. Gives each file the name that it will have in the chat.
 * 3. Goes through the files in the archive's order, one at a time, so that only
 *    one is in memory. A file of an unknown compression or over its own limit
 *    isn't unpacked at all.
 * 4. Saves each one like a single upload. One that fails is noted in the log
 *    with its size, and the next is tried.
 *
 * It ends when `MAX_ARCHIVE_FILES` files were saved, where refused ones don't
 * count, or before the file that would pass `MAX_BYTES_UNPACKED`. The second
 * limit counts what was tried and not what was saved, since the work is in the
 * unpacking.
 *
 * @param input - The person the uploads will belong to, and the archive.
 * @returns The saved files in order, and how many others there were, without
 *   the hidden ones.
 * @throws {ExtractionError} When it isn't an archive, is locked or damaged, or
 *   has no file that can be read (422). It says so in words for the person.
 */
export async function saveArchive(input: {
  userId: string;
  bytes: Buffer;
}): Promise<{ files: SavedUpload[]; skipped: number }> {
  const { userId, bytes } = input;
  if (!isZip(bytes)) throw new ExtractionError("Not a valid ZIP archive.", 422);

  const entries = [...zipEntries(bytes, "ZIP")]
    .map((entry) => ({ ...entry, name: entry.name.replace(/^(\.[\\/]+)+/, "") }))
    .filter((entry) => !isHidden(entry.name));

  const names = attachmentNames(entries.map((entry) => entry.name));
  const files: SavedUpload[] = [];
  let unpacked = 0;
  for (const entry of entries) {
    if (files.length === MAX_ARCHIVE_FILES) break;
    if (!isReadable(entry)) continue;
    // Many entries can share the same data, so a small archive could otherwise
    // keep the server unpacking for hours.
    unpacked += entry.size;
    if (unpacked > MAX_BYTES_UNPACKED) break;
    try {
      files.push(
        await saveUpload({
          userId,
          bytes: await unpack(bytes, entry),
          filename: names.get(entry.name)!,
          mediaType: mediaTypeOf(entry.name),
        }),
      );
    } catch (err) {
      // One unreadable file does not keep the others out of the chat.
      noteErrorKind("uploads", "unpacking a file of an archive failed", err, { size: entry.size });
      if (!(err instanceof ExtractionError)) console.error("[extract]", err);
    }
  }
  if (files.length === 0) {
    throw new ExtractionError("No file in this ZIP archive can be read.", 422);
  }
  return { files, skipped: entries.length - files.length };
}

/**
 * Unpacks one file, off the main thread and never past its declared size.
 *
 * The declared size was already checked against the limits. A file that unpacks
 * to more would get around them, so unpacking stops there, and a file with less
 * is refused as well: it isn't what the archive claims. The start of the data
 * has to be worked out from the header in front of it, because two parts of
 * that header vary in length and can differ from the list.
 *
 * @param archive - The whole archive.
 * @param entry - The file's entry in the list; its compression is 0 (stored) or
 *   8 (deflate).
 * @returns The file's bytes, exactly as many as declared.
 * @throws {ExtractionError} When the entry points to something else, or the
 *   data is damaged or of another size.
 */
async function unpack(archive: Buffer, entry: ZipEntry): Promise<Buffer> {
  const { offset } = entry;
  if (
    offset + 30 > archive.length ||
    archive.readUInt32LE(offset) !== LOCAL_HEADER_SIGNATURE
  ) {
    throw corruptFile();
  }
  const start =
    offset + 30 + archive.readUInt16LE(offset + 26) + archive.readUInt16LE(offset + 28);
  const packed = archive.subarray(start, start + entry.compressedSize);
  if (entry.compression === 0) {
    if (packed.length !== entry.size) throw corruptFile();
    return Buffer.from(packed);
  }

  let content: Buffer;
  try {
    content = await inflate(packed, { maxOutputLength: Math.max(entry.size, 1) });
  } catch {
    throw corruptFile();
  }
  if (content.length !== entry.size) throw corruptFile();
  return content;
}

/**
 * The one error for everything that can be wrong with a file in an archive. The
 * person can only make a new archive, whatever the reason was.
 *
 * @returns The error, which isn't thrown yet.
 */
function corruptFile(): ExtractionError {
  return new ExtractionError("Corrupt file in ZIP archive.", 422);
}

/**
 * Folders, and what macOS and other tools keep beside the user's files.
 *
 * A path that ends with a slash is a folder. A dot at the start of any part,
 * "__MACOSX" and "node_modules" mark files that nobody wanted to send. They
 * aren't counted as left out either, or people would look for files they never
 * knew about. Both kinds of slashes count, as some Windows programs write the
 * wrong one.
 *
 * @param path - The file's path in the archive, without a leading "./".
 * @returns Whether to pass it over.
 */
function isHidden(path: string): boolean {
  const segments = path.split(/[\\/]/);
  return (
    !segments.at(-1) ||
    segments.some(
      (segment) =>
        segment.startsWith(".") ||
        segment === "__MACOSX" ||
        segment === "node_modules",
    )
  );
}

/**
 * Whether it is worth unpacking a file: it is stored or compressed in the usual
 * way, and its declared size is within the limit for its kind. Whether its
 * content can be read shows only afterwards.
 *
 * @param entry - The file's entry in the list.
 * @returns Whether to try it.
 */
function isReadable(entry: ZipEntry): boolean {
  const unpackable = entry.compression === 0 || entry.compression === 8;
  return unpackable && entry.size <= sizeCap(mediaTypeOf(entry.name), entry.name);
}

/**
 * Finds a file's media type by its extension, in capitals or not.
 *
 * @param path - The file's path or name.
 * @returns The type, or "application/octet-stream", with which the later steps
 *   go by the name.
 */
function mediaTypeOf(path: string): string {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return MEDIA_TYPES.get(extension) ?? "application/octet-stream";
}

/**
 * Chooses the names that the files have in the chat: the file's own name, or
 * its whole path when two files share that name.
 *
 * The model and the person see only the name, so "a/index.ts" and "b/index.ts"
 * become "a_index.ts" and "b_index.ts". Line breaks and other control
 * characters are removed, because the name is written into the text that the
 * model gets, where a line break could pass for something the person wrote.
 *
 * @param paths - The paths of all files that aren't hidden.
 * @returns The name for each path. Names are only for showing; no file is ever
 *   stored under one. It is a map and not an object, because a file may be
 *   called "constructor".
 */
function attachmentNames(paths: readonly string[]): Map<string, string> {
  /** The last part of a path, whichever slash it is written with. */
  const own = (path: string) => path.split(/[\\/]/).at(-1)!;
  const counts = new Map<string, number>();
  for (const path of paths) counts.set(own(path), (counts.get(own(path)) ?? 0) + 1);
  return new Map(
    paths.map((path) => [
      path,
      (counts.get(own(path)) === 1
        ? own(path)
        : path.replace(/[\\/]+/g, "_")
      ).replace(/\p{Cc}/gu, ""),
    ]),
  );
}
