import "server-only";
import fs from "node:fs/promises";
import { CLIENT_HEADER } from "@overtchat/shared";
import { note } from "@overtchat/shared/diagnostics";
import { createUpload, uploadPath } from "@/lib/db/uploads";
import {
  extractFile,
  MAX_BYTES_DOC,
  MAX_BYTES_IMAGE,
  MAX_BYTES_TEXT,
  type UploadCategory,
} from "@/lib/extract";

export interface SavedUpload {
  url: string;
  mediaType: string;
  filename: string;
  category: UploadCategory;
  size: number;
  pageCount: number | null;
  truncated: boolean;
}

export function sizeCap(mediaType: string, filename: string): number {
  if (mediaType.startsWith("image/")) return MAX_BYTES_IMAGE;
  if (/\.(pdf|docx|xlsx|xls)$/i.test(filename)) return MAX_BYTES_DOC;
  if (mediaType === "application/pdf" || mediaType.includes("officedocument")) return MAX_BYTES_DOC;
  return MAX_BYTES_TEXT;
}

/** Reads a file and keeps it. Throws `ExtractionError` for one it cannot read. */
export async function saveUpload(input: {
  userId: string;
  bytes: Buffer;
  filename: string;
  mediaType: string;
}): Promise<SavedUpload> {
  const { userId, bytes, filename, mediaType } = input;
  const result = await extractFile({ buffer: bytes, filename, mediaType });
  const id = crypto.randomUUID();
  await fs.writeFile(uploadPath(id), bytes);
  const saved = {
    filename,
    mediaType: result.mediaType,
    category: result.category,
    size: bytes.byteLength,
    pageCount: result.pageCount,
    truncated: result.truncated,
  };
  try {
    await createUpload({ id, userId, extractedText: result.text, ...saved });
  } catch (err) {
    // Without its row, nothing would ever find and remove the file.
    await fs.rm(uploadPath(id), { force: true });
    throw err;
  }
  return { url: `/api/uploads/${id}`, ...saved };
}

/** Records why an upload was refused, without the file's name or contents. */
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
