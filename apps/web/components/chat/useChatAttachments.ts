"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FileUIPart } from "ai";
import { useTranslation } from "react-i18next";
import { isZipArchive, MAX_ARCHIVE_FILES } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { toast } from "@/components/ui/toast";
import {
  type AttachmentCategory,
  type AttachmentMeta,
  isSupportedAttachment,
  unsupportedAttachmentMessage,
} from "@/lib/chat/attachments";
import { apiUrl } from "@/lib/api-url";

export interface ChatAttachment {
  id: number;
  status: "uploading" | "ready" | "error";
  filename: string;
  mediaType: string;
  previewUrl?: string;
  part?: FileUIPart;
  meta?: AttachmentMeta;
  error?: string;
}

/**
 * What the server says about one stored file. Everything is optional, because
 * the answer is outside data, and an error has none of it.
 */
interface UploadedFile {
  url?: string;
  mediaType?: string;
  filename?: string;
  category?: AttachmentCategory;
  size?: number;
  pageCount?: number | null;
  truncated?: boolean;
}

/**
 * The files attached to a message that isn't sent yet: uploads them right away,
 * and keeps their state for the composer.
 *
 * @remarks Each file is an entry with its own number, because two files can
 *   have the same name. It starts as `uploading` and becomes `ready` or
 *   `error`. All files upload at the same time, and each finds its entry again
 *   by the number; if it was removed meanwhile, the answer adds nothing. Only
 *   the warning about an archive's skipped files still appears.
 *
 * A file of an unsupported kind isn't sent. It becomes an entry with an error,
 * so that the person sees which one it was. Nothing is sent with the message
 * until it is `ready`; the composer waits while `uploading` is true.
 *
 * Pictures get a preview from the browser's memory, which is released when the
 * entry is removed, and for all that are left when the composer goes away. The
 * ref is for that last step, which would otherwise only know the entries of the
 * first drawing.
 *
 * @returns The entries, whether any is uploading, the parts that are ready to
 *   send, and the functions to add, remove and clear them. `addReadyParts`
 *   takes files that are already on the server, such as those of a restored
 *   draft.
 */
export function useChatAttachments() {
  const { t } = useTranslation();
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  const nextIdRef = useRef(0);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(
    () => () => {
      for (const attachment of attachmentsRef.current) {
        revokePreview(attachment);
      }
    },
    [],
  );

  const uploading = attachments.some((a) => a.status === "uploading");
  const readyParts = useMemo(
    () =>
      attachments
        .filter((a) => a.status === "ready" && a.part)
        .map((a) => a.part as FileUIPart),
    [attachments],
  );

  function addFiles(files: readonly File[]): void {
    for (const file of files) {
      if (!isSupportedAttachment(file)) {
        addRejectedFile(file);
        continue;
      }
      void uploadOne(file);
    }
  }

  function removeAttachment(id: number): void {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target) revokePreview(target);
      return prev.filter((a) => a.id !== id);
    });
  }

  function clearAttachments(): void {
    setAttachments((prev) => {
      for (const attachment of prev) revokePreview(attachment);
      return [];
    });
  }

  function addReadyParts(
    parts: readonly FileUIPart[],
    metadata?: ReadonlyMap<string, AttachmentMeta>,
  ): void {
    const next = parts.map((part) => ({
      id: nextIdRef.current++,
      status: "ready" as const,
      filename: part.filename || t("chat.composer.fallbackImage"),
      mediaType: part.mediaType,
      part,
      meta: {
        category: part.mediaType.startsWith("image/")
          ? ("image" as const)
          : undefined,
        ...metadata?.get(part.url),
      },
    }));
    setAttachments((prev) => [...prev, ...next]);
  }

  function addRejectedFile(file: File): void {
    const id = nextIdRef.current++;
    setAttachments((prev) => [
      ...prev,
      {
        id,
        status: "error",
        filename: file.name || t("chat.composer.fallbackFile"),
        mediaType: file.type || "application/octet-stream",
        error: unsupportedAttachmentMessage(file),
      },
    ]);
  }

  /**
   * Puts the files of a ZIP archive in the place of the archive.
   *
   * The server has unpacked and stored them already. They take the archive's
   * position, so the order of the attachments stays, and each gets a number of
   * its own, so that it can be removed alone. If the archive was removed while
   * it was uploading, nothing is added, but the warning below still appears. An
   * archive without usable files just disappears.
   *
   * A warning says how many files were left out, since the person can't see it.
   *
   * @param id - The archive's entry.
   * @param files - The stored files, in the archive's order.
   * @param skipped - How many the server left out.
   */
  function replaceWithUnpacked(
    id: number,
    files: UploadedFile[],
    skipped: number,
  ): void {
    const unpacked = files.map((file): ChatAttachment => {
      const { part, meta } = attachmentOf(file);
      return {
        id: nextIdRef.current++,
        status: "ready",
        filename: part.filename || t("chat.composer.fallbackFile"),
        mediaType: part.mediaType,
        part,
        meta,
      };
    });
    setAttachments((prev) =>
      prev.flatMap((attachment) =>
        attachment.id === id ? unpacked : [attachment],
      ),
    );
    if (skipped > 0) {
      toast.warning(
        t("chat.files.archiveSkipped", {
          count: skipped,
          limit: MAX_ARCHIVE_FILES,
        }),
      );
    }
  }

  /**
   * Uploads one file and moves its entry from `uploading` to its result.
   *
   * A ZIP archive goes to an address of its own, which stores the files inside
   * it. Every other file, and an archive that gets an unexpected answer, needs
   * an address and a type in the answer to count as stored.
   *
   * Any failure becomes the entry's error, with the server's reason if it gave
   * one. It is noted with the size and the type, but without the name, which
   * can be private. It never throws, so several can run without anyone waiting.
   */
  async function uploadOne(file: File): Promise<void> {
    const id = nextIdRef.current++;
    const isImage = file.type.startsWith("image/");
    const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
    setAttachments((prev) => [
      ...prev,
      {
        id,
        status: "uploading",
        previewUrl,
        filename: file.name || t("chat.composer.fallbackFile"),
        mediaType: file.type || "application/octet-stream",
        meta: { size: file.size },
      },
    ]);

    try {
      const form = new FormData();
      form.append("file", file);
      const archive = isZipArchive(file);
      const res = await fetch(
        apiUrl(archive ? "/api/uploads/archive" : "/api/uploads"),
        { method: "POST", body: form },
      );
      const json = (await res.json().catch(() => ({}))) as UploadedFile & {
        files?: UploadedFile[];
        skipped?: number;
        error?: string;
      };
      if (res.ok && archive && json.files) {
        replaceWithUnpacked(id, json.files, json.skipped ?? 0);
        return;
      }
      if (!res.ok || !json.url || !json.mediaType) {
        throw new Error(json.error ?? t("chat.composer.uploadFailedStatus", { status: res.status }));
      }
      const { part, meta } = attachmentOf(json);
      setAttachments((prev) =>
        prev.map((a) =>
          a.id === id
            ? { ...a, status: "ready", part, meta: { ...a.meta, ...meta } }
            : a,
        ),
      );
    } catch (err) {
      noteErrorKind("uploads", "uploading a file failed", err, { size: file.size, mediaType: file.type });
      const message = err instanceof Error ? err.message : t("chat.composer.uploadFailed");
      setAttachments((prev) =>
        prev.map((a) =>
          a.id === id ? { ...a, status: "error", error: message } : a,
        ),
      );
    }
  }

  return {
    attachments,
    uploading,
    readyParts,
    addFiles,
    removeAttachment,
    clearAttachments,
    addReadyParts,
  };
}

/**
 * Splits the server's answer into the part that is sent with the message and
 * the details that only the composer shows.
 *
 * @param file - A stored file. The caller has checked that a single upload has
 *   an address and a type. The files from an archive aren't checked, and a
 *   missing value becomes an empty text.
 */
function attachmentOf(file: UploadedFile): {
  part: FileUIPart;
  meta: AttachmentMeta;
} {
  return {
    part: {
      type: "file",
      url: file.url ?? "",
      mediaType: file.mediaType ?? "",
      filename: file.filename,
    },
    meta: {
      category: file.category,
      size: file.size,
      pageCount: file.pageCount,
      truncated: file.truncated,
    },
  };
}

function revokePreview(attachment: ChatAttachment): void {
  if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
}
