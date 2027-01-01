/**
 * What a ZIP archive is for a chat, and how much of one is taken. The archive
 * itself is never attached. Its readable files are.
 */

/** How many files of one ZIP archive are attached to a message. */
export const MAX_ARCHIVE_FILES = 20;

/** The names of the type that systems give a ZIP archive. */
const ZIP_MEDIA_TYPES = new Set([
  "application/zip",
  // What Windows calls the same thing.
  "application/x-zip-compressed",
]);

/**
 * Whether a file is a ZIP archive, judged without opening it.
 *
 * Either the type or the ending of the name is enough. What is shared from
 * another app may come without a name, and a type can be missing or too
 * general, so neither can be relied on alone.
 *
 * @param file - its name and its type, each of which may be empty.
 */
export function isZipArchive(file: { name: string; type: string }): boolean {
  return (
    ZIP_MEDIA_TYPES.has(file.type.toLowerCase()) || /\.zip$/i.test(file.name)
  );
}
