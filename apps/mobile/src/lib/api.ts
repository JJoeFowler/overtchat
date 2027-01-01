import { i18n } from "@overtchat/shared/i18n";
import { CLIENT_HEADER } from "@overtchat/shared";
import Constants from "expo-constants";
import { File as FsFile } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import { getAuthClient } from "@/lib/auth/client";
import { getServerUrl } from "@/lib/server-url";
import { noteAnswer, noteNoAnswer } from "@/lib/noteFailures";

const CLIENT = `mobile/${Constants.expoConfig?.version ?? "unknown"}`;

export function getApiBase(): string {
  const url = getServerUrl();
  if (!url) throw new Error("Server URL not set");
  return url;
}

export async function getAuthCookie(): Promise<string> {
  const server = getServerUrl();
  const client = getAuthClient();
  const cookie = await client.getCookie();
  // A SecureStore read can finish after the user selects another server.
  // Never attach that result to an in-flight request for the previous server.
  if (server !== getServerUrl() || client !== getAuthClient()) {
    throw new Error("Server changed while reading authentication.");
  }
  return cookie;
}

/**
 * Asks the server for something as the signed-in person. Nearly every request
 * goes through here. The exceptions are uploads, which use `postUpload`; Better
 * Auth's own requests; the two asked before signing in, for whether a server is
 * there and how it lets people sign in; and pictures, which the image and file
 * libraries load.
 *
 * 1. The header with the app's name and version is set, so the server knows
 *    which client is asking.
 * 2. The session cookie is added, unless the caller brought one. Reading it
 *    fails if another server was chosen meanwhile, and then nothing is sent.
 * 3. The request is made with `credentials: "omit"`, for the reason given
 *    below.
 * 4. The answer is noted if it is a refusal, and a missing answer is noted once
 *    until answers come again. Both notes hold the path but not the query. A
 *    request that the caller stopped itself is no failure and isn't noted. It
 *    is recognized by its signal, because Expo's error for it has no name of
 *    its own.
 *
 * The answer is returned whatever its status; checking it is the caller's job.
 *
 * @param input - The address, usually starting with `getApiBase()`.
 * @param init - As for `fetch`. `signal` stops the request.
 * @returns The server's answer, with any status.
 * @throws What `fetch` throws when there is no answer, unchanged, and an error
 *   if the server was changed while the session was read.
 */
export async function authFetch(
  input: Parameters<typeof expoFetch>[0],
  init: Parameters<typeof expoFetch>[1] = {},
) {
  const headers = new Headers(init.headers as HeadersInit | undefined);
  headers.set(CLIENT_HEADER, CLIENT);
  if (!headers.has("Cookie")) {
    const cookie = await getAuthCookie();
    if (cookie) headers.set("Cookie", cookie);
  }
  // Better Auth owns the cookie in SecureStore. Letting NSURLSession also add
  // cookies from its shared jar can send duplicate (and stale) session tokens.
  const address = typeof input === "string" ? input : "url" in input ? input.url : String(input);
  const method = init.method ?? "GET";
  try {
    const response = await expoFetch(input, { ...init, credentials: "omit", headers });
    noteAnswer(address, method, response.status);
    return response;
  } catch (error) {
    if (!init.signal?.aborted) noteNoAnswer(address, method, error);
    throw error;
  }
}

export type UploadCategory = "image" | "document" | "text" | "spreadsheet";

export interface UploadResponse {
  url: string;
  mediaType: string;
  filename: string;
  category: UploadCategory;
  size: number;
  pageCount: number | null;
  truncated: boolean;
}

/**
 * Expo's FormData reads a part's filename and type from the value itself and
 * ignores a filename argument unless the value is a real Blob. A file-system
 * `File` is not one, so passing it directly uploads the file under the name of
 * the picker's cache copy.
 */
function filePart(file: { uri: string; name: string; type: string }): Blob {
  const source = new FsFile(file.uri);
  const known = file.type && file.type !== "application/octet-stream";
  return {
    name: file.name,
    type: known ? file.type : source.type || file.type,
    bytes: () => source.bytes(),
  } as unknown as Blob;
}

/**
 * A file on the phone: where it is, and the name and type it is sent with,
 * which can differ from those of the copy at `uri`.
 */
type LocalFile = { uri: string; name: string; type: string };

/**
 * Sends one file to the server, which keeps it and reads its text.
 *
 * @param file - The file. Its type decides on the server how it is read.
 * @returns Where the file is now, and what the server made of it.
 * @throws An error whose message can be shown: the server's own reason if it
 *   gave one, or a translated sentence. Also if the answer lacks the address or
 *   the type, without which the file can't be attached. Without an answer,
 *   whatever `fetch` throws.
 */
export async function uploadFile(file: LocalFile): Promise<UploadResponse> {
  const json = await postUpload<UploadResponse>("/api/uploads", file);
  if (!json.url || !json.mediaType) {
    throw new Error(i18n.t("chat.composer.uploadFailed"));
  }
  return json as UploadResponse;
}

/**
 * What became of an archive: its files, each uploaded as if picked by itself.
 */
export interface ArchiveUploadResponse {
  files: UploadResponse[];
  /**
   * Files in the archive that were not kept, because they are too large, of an
   * unknown kind, or beyond the server's limit.
   */
  skipped: number;
}

/**
 * Uploads a ZIP archive, which the server unpacks into separate files. The
 * phone doesn't unpack it, so that the server's limits hold for every client
 * and the app needs no library for it.
 *
 * @param file - The archive.
 * @returns The files that were kept, and how many were not. A server that
 *   doesn't say how many counts as none.
 * @throws The same errors as `uploadFile`. A server from before archives has no
 *   such address, and its 404 without a reason becomes a sentence saying that
 *   the server needs an update.
 */
export async function uploadArchive(
  file: LocalFile,
): Promise<ArchiveUploadResponse> {
  const json = await postUpload<ArchiveUploadResponse>(
    "/api/uploads/archive",
    file,
    // A server from before archives has no such address.
    { 404: i18n.t("chat.files.archiveNeedsUpdate") },
  );
  if (!json.files) throw new Error(i18n.t("chat.composer.uploadFailed"));
  return { files: json.files, skipped: json.skipped ?? 0 };
}

/**
 * Sends one file as a form, the part both kinds of upload share.
 *
 * It doesn't use `authFetch`, but sends the same cookie and header itself. A
 * refusal is noted here as there. If there is no answer at all, only the error
 * is thrown, and the caller notes it.
 *
 * The body of the answer is read even after a refusal, because it holds the
 * reason. One that isn't JSON, such as a proxy's error page, counts as empty.
 *
 * @param path - The server's address for this kind of upload, from "/api" on.
 * @param file - The file to send.
 * @param messages - Sentences for certain statuses, used if the server gives no
 *   reason itself.
 * @returns The answer. Every field may be missing, so the caller has to check
 *   those it needs.
 * @throws An error whose message is the server's reason, or the sentence for
 *   the status, or a general one with the status. Also whatever `fetch` throws
 *   without an answer.
 */
async function postUpload<T>(
  path: string,
  file: LocalFile,
  messages: Record<number, string> = {},
): Promise<Partial<T>> {
  const form = new FormData();
  form.append("file", filePart(file));

  const res = await expoFetch(`${getApiBase()}${path}`, {
    method: "POST",
    body: form,
    credentials: "omit",
    headers: { Cookie: await getAuthCookie(), [CLIENT_HEADER]: CLIENT },
  });

  noteAnswer(path, "POST", res.status);

  const json = (await res.json().catch(() => ({}))) as Partial<T> & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(
      json.error ??
        messages[res.status] ??
        i18n.t("chat.composer.uploadFailedStatus", { status: res.status }),
    );
  }
  return json;
}
