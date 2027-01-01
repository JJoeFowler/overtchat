import type { FileUIPart } from "ai";
import { isZipArchive, MAX_ARCHIVE_FILES } from "@overtchat/shared";
import { i18n } from "@overtchat/shared/i18n";
import { useCallback, useRef, useState } from "react";
import { uploadArchive, uploadFile } from "@/lib/api";
import { noteErrorKind } from "@/lib/noteFailures";
import type { AttachmentMeta } from "./attachments";

export interface PickedFile {
  uri: string;
  name: string;
  type: string;
}

/**
 * Turns what an upload threw into a sentence to show.
 *
 * @param err - What was caught.
 * @returns The error's own message, which `uploadFile` and `uploadArchive` have
 *   already translated, or a general sentence.
 */
function uploadErrorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : i18n.t("chat.composer.uploadFailed");
}

/**
 * Holds the files that will go with the next message, and uploads them as soon
 * as they are picked, so that sending doesn't have to wait for it.
 *
 * The state lives here and not in the message box, because files can also come
 * from other apps and from the chat screen. `attachments` is what is sent;
 * `attachmentMeta` holds, by address, what is shown about each file.
 *
 * @returns The state, `error` and `uploading` for the message box, which is true
 * until the last of all calls of `addFiles` has ended, and:
 * - `addFiles` uploads picked files and adds them;
 * - `addReference` adds a file that is already on the server, once;
 * - `remove` takes one away by its place in the list;
 * - `clear` empties the list and the error after sending;
 * - `dismissError` hides the message;
 * - `getLocalUri` gives the phone's own copy of an uploaded file, if there is
 *   one.
 */
export function useAttachments() {
  const [attachments, setAttachments] = useState<FileUIPart[]>([]);
  const [attachmentMeta, setAttachmentMeta] = useState<
    Record<string, AttachmentMeta>
  >({});
  /** How many calls of `addFiles` are still going. A second one can begin before the first ends. */
  const [uploads, setUploads] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Persistent cache of upload-url -> local picker URI. Survives clear() so
  // freshly-sent user message bubbles can keep rendering the local preview
  // instead of round-tripping to the auth-gated server endpoint.
  const localUriCacheRef = useRef<Record<string, string>>({});

  const getLocalUri = useCallback(
    (url: string) => localUriCacheRef.current[url],
    [],
  );

  /**
   * Uploads the files one after the other, and adds them to the list all at
   * once when the last one is done.
   *
   * A ZIP archive is sent to its own address and comes back as several files,
   * which are added like files picked by themselves. They have no copy on the
   * phone.
   *
   * One file that fails doesn't cost the others: it is noted with its type but
   * not its name, and the loop goes on. Afterwards one message is shown. A
   * failure comes first, the last one if there were several. Only without any
   * failure does it say how many files of the archives were left out.
   *
   * @param files - What was picked. An empty list does nothing and leaves an
   *   old message in place.
   */
  const addFiles = useCallback(async (files: PickedFile[]) => {
    if (files.length === 0) return;
    setError(null);
    setUploads((count) => count + 1);
    const uploaded: FileUIPart[] = [];
    const nextMeta: Record<string, AttachmentMeta> = {};
    let skipped = 0;
    let failure: string | null = null;
    for (const file of files) {
      try {
        const archive = isZipArchive(file) ? await uploadArchive(file) : null;
        skipped += archive?.skipped ?? 0;
        for (const json of archive?.files ?? [await uploadFile(file)]) {
          uploaded.push({
            type: "file",
            url: json.url,
            mediaType: json.mediaType,
            filename: json.filename,
          });
          nextMeta[json.url] = {
            category: json.category,
            size: json.size,
            pageCount: json.pageCount,
            truncated: json.truncated,
          };
          // The phone has no copy of a file that was inside an archive.
          if (!archive) {
            nextMeta[json.url]!.localUri = file.uri;
            localUriCacheRef.current[json.url] = file.uri;
          }
        }
      } catch (err) {
        noteErrorKind("uploads", "could not upload a file", err, { type: file.type });
        // The other files are still worth keeping.
        failure = uploadErrorMessage(err);
      }
    }
    setAttachments((prev) => [...prev, ...uploaded]);
    setAttachmentMeta((prev) => ({ ...prev, ...nextMeta }));
    if (failure !== null) {
      setError(failure);
    } else if (skipped > 0) {
      setError(
        i18n.t("chat.files.archiveSkipped", {
          count: skipped,
          limit: MAX_ARCHIVE_FILES,
        }),
      );
    }
    setUploads((count) => count - 1);
  }, []);

  const remove = useCallback((index: number) => {
    setAttachments((prev) => {
      const removed = prev[index];
      if (!removed) return prev;
      setAttachmentMeta((meta) => {
        const next = { ...meta };
        delete next[removed.url];
        return next;
      });
      delete localUriCacheRef.current[removed.url];
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  const clear = useCallback(() => {
    setAttachments([]);
    setAttachmentMeta({});
    setError(null);
  }, []);

  const dismissError = useCallback(() => setError(null), []);

  return {
    attachments,
    attachmentMeta,
    uploading: uploads > 0,
    error,
    addFiles,
    addReference: (file: FileUIPart) => setAttachments((current) => current.some((item) => item.url === file.url) ? current : [...current, file]),
    remove,
    clear,
    dismissError,
    getLocalUri,
  };
}
