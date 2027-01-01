/** The files in a chat that somebody shared by a link. */

import { Readable } from "node:stream";
import { noteError } from "@overtchat/shared/diagnostics";
import { limitShareRead } from "@/lib/share-rate-limit";
import fs from "node:fs/promises";
import { readSharedUpload } from "@/lib/db/chatShares";
import { uploadPath } from "@/lib/db/uploads";
import { shareHeaders } from "@/lib/sharing-response";
import { uploadHeaders } from "@/lib/upload-response";

/**
 * Sends a file of a shared chat to anybody who has the link.
 *
 * There is no login, so the number of requests for each link is limited, and
 * `readSharedUpload` decides whether the file is part of what was shared. A
 * wrong link, a wrong file and one that is missing on the disk all get the same
 * 404, so that nothing can be learned from it. The last case is noted in the
 * log, because there the server has lost something.
 *
 * The file is sent as it is read, since it can be large and many people may
 * open one link.
 *
 * @param _req - Not used.
 * @param params - The share's and the file's id from the address.
 * @returns 200 with the file, 404, or the limit's own answer.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; fileId: string }> },
) {
  const { id, fileId } = await params;
  const limited = limitShareRead(id, "file");
  if (limited) return limited;
  const upload = readSharedUpload(id, fileId);
  if (!upload)
    return new Response("Not found", { status: 404, headers: shareHeaders });
  try {
    const handle = await fs.open(uploadPath(upload.id), "r");
    const stream = Readable.toWeb(
      handle.createReadStream(),
    ) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      headers: { ...uploadHeaders(upload), ...shareHeaders },
    });
  } catch (error) {
    noteError("uploads", "reading a shared file failed", error);
    return new Response("Not found", { status: 404, headers: shareHeaders });
  }
}
