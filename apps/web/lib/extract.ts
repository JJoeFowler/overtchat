import "server-only";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";

export const MAX_BYTES_IMAGE = 20 * 1024 * 1024;
export const MAX_BYTES_DOC = 15 * 1024 * 1024;
export const MAX_BYTES_TEXT = 5 * 1024 * 1024;

// Conversations include a model-sized prefix and read the rest on demand, so
// keep the text of any accepted text file whole.
const MAX_EXTRACTED_CHARS = 5_000_000;

export type UploadCategory = "image" | "document" | "text" | "spreadsheet";

export interface ExtractResult {
  category: UploadCategory;
  mediaType: string;
  text: string | null;
  pageCount: number | null;
  truncated: boolean;
}

export class ExtractionError extends Error {
  constructor(
    message: string,
    readonly status: 415 | 422 = 422,
  ) {
    super(message);
  }
}

const DOCX_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

// Extensions we accept as plain text, even when the browser ships an unknown
// or octet-stream MIME. Mirrors LibreChat's codeTypeMapping, trimmed.
const CODE_EXTENSIONS = new Set([
  "txt", "md", "markdown", "rst", "log", "tsv",
  "json", "jsonc", "json5", "yaml", "yml", "toml", "xml", "ini", "env",
  "html", "htm", "css", "scss", "sass", "less",
  "js", "jsx", "mjs", "cjs", "ts", "tsx",
  "py", "pyw", "rb", "php", "go", "rs", "java", "kt", "kts", "scala",
  "c", "h", "cc", "cpp", "hpp", "cs", "m", "mm", "swift",
  "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
  "sql", "graphql", "gql", "proto",
  "dockerfile", "makefile", "cmake", "gradle",
  "vue", "svelte", "astro", "tex", "bib",
  "dart", "lua", "r", "jl", "ex", "exs", "erl", "elm", "clj", "hs", "nim", "zig",
]);

export async function extractFile(input: {
  buffer: Buffer;
  filename: string;
  mediaType: string;
}): Promise<ExtractResult> {
  const { buffer, filename, mediaType } = input;
  const lower = filename.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : lower;

  if (IMAGE_TYPES.has(mediaType)) {
    return { category: "image", mediaType, text: null, pageCount: null, truncated: false };
  }

  if (mediaType === "application/pdf") {
    const { text, pageCount } = await readPdf(buffer);
    return finalize("document", mediaType, text, pageCount);
  }

  if (mediaType === DOCX_TYPE || ext === "docx") {
    const text = await readDocx(buffer);
    return finalize("document", DOCX_TYPE, text, null);
  }

  if (mediaType === XLSX_TYPE || mediaType === "application/vnd.ms-excel" || ext === "xlsx" || ext === "xls") {
    const text = await readSpreadsheet(buffer);
    return finalize("spreadsheet", XLSX_TYPE, text, null);
  }

  if (mediaType === "text/csv" || ext === "csv") {
    return finalize("spreadsheet", "text/csv", readUtf8(buffer), null);
  }

  if (mediaType.startsWith("text/") || CODE_EXTENSIONS.has(ext) || ext === "dockerfile" || ext === "makefile") {
    return finalize("text", mediaType.startsWith("text/") ? mediaType : "text/plain", readUtf8(buffer), null);
  }

  throw new ExtractionError(`Unsupported file type: ${mediaType || filename}`, 415);
}

function finalize(
  category: UploadCategory,
  mediaType: string,
  text: string,
  pageCount: number | null,
): ExtractResult {
  if (text.length <= MAX_EXTRACTED_CHARS) {
    return { category, mediaType, text, pageCount, truncated: false };
  }
  const head = text.slice(0, MAX_EXTRACTED_CHARS);
  const omitted = text.length - MAX_EXTRACTED_CHARS;
  return {
    category,
    mediaType,
    text: `${head}\n\n[truncated: ${omitted} more characters omitted]`,
    pageCount,
    truncated: true,
  };
}

/**
 * Reads the text of a PDF.
 *
 * A password and a scan without text are told apart from a damaged file,
 * because the person can do something about them. Only a file that can't be
 * opened for another reason than its password is noted in the log, with the
 * size, since the library's reason may point to a mistake on our side.
 *
 * @param buffer - The file.
 * @returns The text of all pages together, and how many there are.
 * @throws {ExtractionError} In words for the person, when the file can't be
 *   opened or has no text. An error of the library while it reads the text of
 *   an opened file goes through as it is.
 */
async function readPdf(buffer: Buffer): Promise<{ text: string; pageCount: number }> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
  } catch (err) {
    if ((err as { name?: string })?.name === "PasswordException") {
      throw new ExtractionError("This PDF is password-protected.", 422);
    }
    noteErrorKind("uploads", "reading a PDF failed", err, { size: buffer.length });
    throw new ExtractionError(`Failed to read PDF: ${(err as Error).message}`, 422);
  }
  const { text, totalPages } = await extractText(pdf, { mergePages: true });
  const body = (Array.isArray(text) ? text.join("\n\n") : text).trim();
  if (!body) {
    throw new ExtractionError(
      "No text extracted — this looks like a scanned PDF. OCR is not supported.",
      422,
    );
  }
  return { text: body, pageCount: totalPages };
}

async function readDocx(buffer: Buffer): Promise<string> {
  assertSafeZipSize(buffer, 100 * 1024 * 1024, "DOCX");
  const mammoth = await import("mammoth");
  const { value } = await mammoth.extractRawText({ buffer });
  const text = value.trim();
  if (!text) throw new ExtractionError("No text extracted from DOCX.", 422);
  return text;
}

/**
 * What an archive's list says about one file. Sizes and the offset are in
 * bytes.
 */
export interface ZipEntry {
  name: string;
  /** 0 is stored as it is and 8 is deflate, the only common ones. */
  compression: number;
  compressedSize: number;
  /** What the archive says. It may not be true. */
  size: number;
  /** Where the entry's own header starts. */
  offset: number;
}

/**
 * Reads a ZIP archive's list of files without decompressing anything.
 *
 * The list stands at the end of the archive, behind the files. First its last
 * record is searched backwards from the end, since a comment of up to 65,535
 * bytes may follow it. The record says how many entries there are and where
 * they begin. Each entry is then read in turn; its length depends on the name
 * and two more fields.
 *
 * It gives one entry at a time, so that a caller with a limit can stop early.
 * The name is read as UTF-8 only if the entry says so. Every value comes from
 * the archive and can be a lie, so callers must check sizes and offsets before
 * using them. Archives in the ZIP64 format, for more than 4 GB or 65,535 files,
 * aren't supported.
 *
 * @param buf - The whole archive.
 * @param kind - What to call it in errors, such as "DOCX".
 * @returns The entries in the order of the list, folders included.
 * @throws {ExtractionError} While reading, when it isn't an archive, the list
 *   is damaged, or a file in it is encrypted.
 */
export function* zipEntries(buf: Buffer, kind: string): Generator<ZipEntry> {
  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ExtractionError(`Not a valid ${kind} archive.`, 422);

  const numEntries = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < numEntries; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== CD_SIG) {
      throw new ExtractionError(`Corrupt ${kind} archive.`, 422);
    }
    const flags = buf.readUInt16LE(pos + 8);
    if (flags & 1) {
      throw new ExtractionError(`This ${kind} is password-protected.`, 422);
    }
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    yield {
      name: buf.toString(
        flags & 0x800 ? "utf8" : "latin1",
        pos + 46,
        pos + 46 + nameLen,
      ),
      compression: buf.readUInt16LE(pos + 10),
      compressedSize: buf.readUInt32LE(pos + 20),
      size: buf.readUInt32LE(pos + 24),
      offset: buf.readUInt32LE(pos + 42),
    };
    pos += 46 + nameLen + extraLen + commentLen;
  }
}

/**
 * Guards against zip bombs: a 1MB DOCX or XLSX can decompress to 1GB+ and blow
 * the Node heap inside its parser. Adds up the declared uncompressed sizes
 * without decompressing anything.
 *
 * @param buf - The document, which is a ZIP archive inside.
 * @param maxBytes - How much it may hold unpacked.
 * @param kind - What to call it in errors.
 * @throws {ExtractionError} When it is too large, or can't be read as an
 *   archive.
 */
function assertSafeZipSize(buf: Buffer, maxBytes: number, kind: string): void {
  let total = 0;
  for (const entry of zipEntries(buf, kind)) {
    total += entry.size;
    if (total > maxBytes) {
      throw new ExtractionError(
        `${kind} decompresses to an unsafe size.`,
        422,
      );
    }
  }
}

async function readSpreadsheet(buffer: Buffer): Promise<string> {
  // XLSX is a zip; the older XLS format is not.
  if (buffer.subarray(0, 2).toString("latin1") === "PK") {
    assertSafeZipSize(buffer, 100 * 1024 * 1024, "XLSX");
  }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(buffer, { type: "buffer" });
  const parts: string[] = [];
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet).trim();
    if (csv) parts.push(`# Sheet: ${name}\n${csv}`);
  }
  const text = parts.join("\n\n").trim();
  if (!text) throw new ExtractionError("Spreadsheet has no readable cells.", 422);
  return text;
}

function readUtf8(buffer: Buffer): string {
  const text = buffer.toString("utf8").trim();
  if (!text) throw new ExtractionError("File is empty.", 422);
  return text;
}
