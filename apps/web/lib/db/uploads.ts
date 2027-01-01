import "server-only";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { and, eq, lt, sql } from "drizzle-orm";
import type { UIMessage, UIMessagePart, UIDataTypes, UITools } from "ai";
import { noteError } from "@overtchat/shared/diagnostics";
import { db } from "@/lib/db/client";
import { messages, uploads, chatShareUploads, projectFiles } from "@/lib/db/schema";
import { MAX_BYTES_IMAGE } from "@/lib/extract";
import { allocateTokenBudget } from "@/lib/chat/chat-files";
import { measureTokens, rangeEnd } from "@/lib/chat/document-text";
import { assertFetchedImageContent } from "@/lib/image-content";
import { shrinkImage } from "@/lib/uploads/shrink-image";
import { SANDBOX_UPLOADS_DIR } from "@overtchat/shared";

type Part = UIMessagePart<UIDataTypes, UITools>;

export type UploadRow = typeof uploads.$inferSelect;

const DB_PATH = process.env.DATABASE_URL ?? "./data/chat.db";
export const UPLOADS_DIR = path.join(path.dirname(DB_PATH), "uploads");

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export function uploadPath(id: string): string {
  return path.join(UPLOADS_DIR, id);
}

/**
 * Stores the record of an uploaded file. Its bytes are already on the disk
 * under the same id, because a record without a file would show the person
 * something that can't be opened.
 *
 * @param row - What is known about the file.
 * @throws {Error} When the database refuses it. The caller then has to remove
 *   the file.
 */
export async function createUpload(row: {
  id: string;
  userId: string;
  filename: string;
  mediaType: string;
  category: "image" | "document" | "text" | "spreadsheet";
  size: number;
  pageCount: number | null;
  extractedText: string | null;
  truncated: boolean;
  /**
   * Longest side in pixels of the copy that models get. Left out, they get the
   * image as it is. It is kept with each image, so that a new setting never
   * changes an older chat.
   */
  imageMaxSide?: number | null;
}): Promise<void> {
  await db.insert(uploads).values(row);
}

export async function getUpload(
  id: string,
  userId: string,
): Promise<UploadRow | null> {
  const [row] = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.id, id), eq(uploads.userId, userId)))
    .limit(1);
  return row ?? null;
}

const UPLOAD_URL_PREFIX = "/api/uploads/";

const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

export async function storeFetchedImage(input: {
  userId: string;
  filename: string;
  mediaType: string;
  data: Uint8Array;
}): Promise<{ uploadUrl: string }> {
  if (input.data.byteLength > MAX_BYTES_IMAGE) {
    throw new Error("Fetched image exceeds the upload size limit.");
  }
  assertFetchedImageContent(input.data, input.mediaType);

  const id = crypto.randomUUID();
  await fsp.writeFile(uploadPath(id), input.data);
  try {
    await createUpload({
      id,
      userId: input.userId,
      filename: input.filename,
      mediaType: input.mediaType,
      category: "image",
      size: input.data.byteLength,
      pageCount: null,
      extractedText: null,
      truncated: false,
    });
  } catch (error) {
    await fsp.rm(uploadPath(id), { force: true });
    throw error;
  }
  return { uploadUrl: `${UPLOAD_URL_PREFIX}${id}` };
}

/**
 * Reads back an image that was stored from the web, such as one a tool found.
 *
 * The address comes out of a chat, so it must have exactly the form that
 * `storeFetchedImage` returns, and the image must belong to the person. The
 * content is checked again against its type when it is read. If the file can't
 * be read or isn't what it should be, that is noted in the log with the
 * upload's id, and the caller goes on without the image.
 *
 * @param uploadUrl - The address of the upload.
 * @param userId - The person who must own it.
 * @returns The image with its name and type, or null for anything that isn't a
 *   readable image of this person. It doesn't reject for a missing file.
 */
export async function readFetchedImage(
  uploadUrl: string,
  userId: string,
): Promise<{ data: Uint8Array; filename: string; mediaType: string } | null> {
  if (!uploadUrl.startsWith(UPLOAD_URL_PREFIX)) return null;
  const id = uploadUrl.slice(UPLOAD_URL_PREFIX.length);
  if (!id || id.includes("/")) return null;

  const row = await getUpload(id, userId);
  if (!row || row.category !== "image") return null;
  try {
    const data = await fsp.readFile(uploadPath(id));
    assertFetchedImageContent(data, row.mediaType);
    return {
      data,
      filename: row.filename,
      mediaType: row.mediaType,
    };
  } catch (error) {
    noteError("uploads", "reading a stored image failed", error, { id });
    return null;
  }
}

/**
 * Deletes upload rows (and their disk bytes) older than 24h that no message,
 * share, or project references. Composer-abandoned uploads never get persisted
 * into a message, so they'd otherwise leak forever.
 */
export async function sweepOrphanedUploads(): Promise<void> {
  const cutoff = new Date(Date.now() - ORPHAN_GRACE_MS);
  const candidates = await db
    .select({ id: uploads.id })
    .from(uploads)
    .where(lt(uploads.createdAt, cutoff));

  for (const { id } of candidates) {
    // Serialize eligibility and deletion with snapshot publication. Otherwise a
    // share created between the reference check and DELETE can lose its bytes.
    const deleted = db.transaction((tx) => {
      const needle = `%${UPLOAD_URL_PREFIX}${id}%`;
      const referenced = tx.select({ id: messages.id }).from(messages)
        .where(sql`${messages.parts} LIKE ${needle}`).get();
      const shared = tx.select({ id: chatShareUploads.uploadId }).from(chatShareUploads)
        .where(eq(chatShareUploads.uploadId, id)).get();
      const inProject = tx.select({ id: projectFiles.uploadId }).from(projectFiles)
        .where(eq(projectFiles.uploadId, id)).get();
      if (referenced || shared || inProject) return false;
      return tx.delete(uploads).where(eq(uploads.id, id)).run().changes > 0;
    }, { behavior: "immediate" });
    if (deleted) await fsp.rm(uploadPath(id), { force: true });
  }
}

export interface InlineUploadOptions {
  /**
   * Tokens of document text included up front in one message, shared across
   * its documents. Omit to include every document in full.
   */
  tokenBudget?: number;
  /** Conversation-wide file names, so prompts match file-tool references. */
  fileNames?: ReadonlyMap<string, string>;
  /** Whether the model can read the remainder of a document with file tools. */
  readerAvailable?: boolean;
  /** Reports each document that was included only in part. */
  onPartial?: (uploadId: string) => void;
  /**
   * The model can run code on the conversation's files: spreadsheets include
   * only a preview, and each message lists its files' sandbox paths.
   */
  codeExecution?: boolean;
}

/** Spreadsheets are for computing, not reading: include a preview. */
const SPREADSHEET_PREVIEW_TOKENS = 2_000;

/**
 * Rewrites `file` parts that reference our uploads route:
 * - image uploads become an inline `data:` URL, so upstream providers can fetch
 *   bytes without going through our auth, shrunk to the limit kept with the
 *   upload;
 * - document uploads with extracted text are wrapped in Anthropic-style
 *   `<documents>…</documents>` XML, prepended before the user's text on the
 *   same message (Anthropic docs: "queries at the end can improve response
 *   quality by up to 30%"). A document beyond its share of `tokenBudget` is cut
 *   at a line break, with a note saying where reading resumes.
 *
 * Uploads that no longer exist or belong to somebody else are dropped. A
 * document without extracted text is left out as well. The model isn't told in
 * any of these cases, except that with code execution such a document's path is
 * still named. An image whose record exists but whose file can't be read makes
 * the whole call fail.
 *
 * An image without a limit of its own is sent as it was uploaded: it was added
 * before there was a limit, or with the switch for full size on. The result
 * depends only on the messages, the uploads and the options, never on the
 * person's current settings, because providers charge a chat in full again as
 * soon as an earlier part of it differs.
 *
 * With code execution, each message with files also names their paths. If there
 * is a `tokenBudget`, only a preview of each spreadsheet is sent then, since a
 * program can read it whole.
 *
 * @param uiMessages - The chat's messages, which aren't changed.
 * @param userId - The person whose uploads may be used.
 * @param options - See `InlineUploadOptions`.
 * @returns New messages in the same order, without references to uploads.
 * @throws {Error} When the file of an image can't be read.
 */
export async function inlineUploads(
  uiMessages: UIMessage[],
  userId: string,
  options: InlineUploadOptions = {},
): Promise<UIMessage[]> {
  return Promise.all(
    uiMessages.map(async (m) => {
      const docs: InlineDocument[] = [];
      const rest: Part[] = [];
      const sandboxPaths: string[] = [];

      for (const part of m.parts) {
        if (part.type === "file" && part.url.startsWith(UPLOAD_URL_PREFIX)) {
          const id = part.url.slice(UPLOAD_URL_PREFIX.length);
          const row = await getUpload(id, userId);
          if (!row) continue;
          sandboxPaths.push(
            `${SANDBOX_UPLOADS_DIR}/${options.fileNames?.get(id) ?? row.filename}`,
          );
          if (row.category === "image") {
            const original = await fsp.readFile(uploadPath(id));
            const bytes = row.imageMaxSide
              ? await shrinkImage(original, row.mediaType, row.imageMaxSide)
              : original;
            const dataUrl = `data:${row.mediaType};base64,${bytes.toString("base64")}`;
            rest.push({ ...part, url: dataUrl });
          } else if (row.extractedText) {
            docs.push({
              uploadId: id,
              source: options.fileNames?.get(id) ?? row.filename,
              text: row.extractedText,
              truncated: row.truncated,
              spreadsheet: row.category === "spreadsheet",
              end: row.extractedText.length,
            });
          }
          continue;
        }
        rest.push(part);
      }

      // Before the user's words, so the question stays last.
      if (options.codeExecution && sandboxPaths.length) {
        rest.unshift({
          type: "text",
          text: `Files from this message are available to run_python at: ${sandboxPaths.join(", ")}`,
        });
      }

      if (docs.length === 0) return { ...m, parts: rest };

      if (options.tokenBudget !== undefined) {
        const allocations = allocateTokenBudget(
          docs.length,
          options.tokenBudget,
          (index, limit) => measureTokens(docs[index].text, limit, docs[index].uploadId),
        );
        docs.forEach((doc, index) => {
          const tokens =
            options.codeExecution && doc.spreadsheet
              ? Math.min(allocations[index], SPREADSHEET_PREVIEW_TOKENS)
              : allocations[index];
          doc.end = rangeEnd(doc.text, 0, tokens, doc.uploadId);
          if (doc.end < doc.text.length) options.onPartial?.(doc.uploadId);
        });
      }

      const docsXml = renderDocuments(
        docs,
        options.readerAvailable === true,
        options.codeExecution === true,
      );
      const textIdx = rest.findIndex((p) => p.type === "text");
      if (textIdx >= 0) {
        const t = rest[textIdx] as Extract<Part, { type: "text" }>;
        rest[textIdx] = { ...t, text: `${docsXml}\n\n${t.text}` };
      } else {
        rest.unshift({ type: "text", text: docsXml });
      }
      return { ...m, parts: rest };
    }),
  );
}

interface InlineDocument {
  uploadId: string;
  source: string;
  text: string;
  truncated: boolean;
  spreadsheet: boolean;
  /** End of the included prefix. */
  end: number;
}

function renderDocuments(
  docs: InlineDocument[],
  readerAvailable: boolean,
  codeExecution: boolean,
): string {
  const items = docs
    .map((d, i) => {
      const src = d.truncated ? `${d.source} (truncated)` : d.source;
      const partial = d.end < d.text.length;
      const content = partial ? d.text.slice(0, d.end) : d.text;
      const status = partial
        ? `\n<document_status>${escapeXml(partialStatus(d, readerAvailable, codeExecution))}</document_status>`
        : "";
      return `<document index="${i + 1}">\n<source>${escapeXml(src)}</source>\n<document_content>\n${content}\n</document_content>${status}\n</document>`;
    })
    .join("\n");
  return `<documents>\n${items}\n</documents>`;
}

function partialStatus(
  doc: InlineDocument,
  readerAvailable: boolean,
  codeExecution: boolean,
): string {
  const included = `Included the first ${doc.end} of ${doc.text.length} characters.`;
  if (codeExecution && doc.spreadsheet) {
    return `${included} Analyze the whole file with run_python at ${SANDBOX_UPLOADS_DIR}/${doc.source}.`;
  }
  return readerAvailable
    ? `${included} Use read_file with file ${JSON.stringify(doc.source)} and offset ${doc.end} to read further, or search_files to find specific passages.`
    : `${included} The rest of this document is not available in this conversation.`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
