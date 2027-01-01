/** An uploaded file of the signed-in person. */

import fs from "node:fs/promises";
import { noteError } from "@overtchat/shared/diagnostics";
import { auth } from "@/lib/auth/server";
import { getUpload, uploadPath } from "@/lib/db/uploads";
import { uploadHeaders } from "@/lib/upload-response";

/**
 * Sends one uploaded file to its owner (401, 404).
 *
 * A file never changes under its id, so the browser may keep it for a year.
 *
 * If the file can't be read although the database knows it, the person gets a
 * 404 as well, and the log a note with its id: a lost file is a problem of the
 * server.
 *
 * @param req - The request; only its headers are read.
 * @param params - The upload's id from the address.
 * @returns 200 with the file, or one of the errors above.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const row = await getUpload(id, session.user.id);
  if (!row) return new Response("Not found", { status: 404 });

  try {
    const bytes = await fs.readFile(uploadPath(id));
    // Active documents such as HTML must download instead of executing on the
    // authenticated app origin. Apply this on read to cover existing uploads.
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...uploadHeaders(row),
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  } catch (error) {
    noteError("uploads", "reading a stored file failed", error, { id });
    return new Response("Not found", { status: 404 });
  }
}
