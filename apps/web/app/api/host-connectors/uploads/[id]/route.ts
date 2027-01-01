/** Hands an attached image to the Host Connector whose agent should see it. */

import fs from "node:fs/promises";
import { noteError } from "@overtchat/shared/diagnostics";
import { authenticateHostConnector } from "@/lib/agents/connector/auth";
import { getUpload, uploadPath } from "@/lib/db/uploads";

/**
 * Sends the bytes of an uploaded image to a connector.
 *
 * The connector shows its own credential (401) and must belong to somebody
 * (403). It gets only that person's uploads, and only images. Anything else is
 * a 404 without saying why.
 *
 * If the file can't be read although the database knows it, the answer is a 404
 * too, but the log gets a note with its id: a file that is missing on the disk
 * is a problem of the server and not of the connector.
 *
 * @param request - The connector's request; only its headers are read.
 * @param params - The upload's id from the address.
 * @returns 200 with the image, or one of the errors above.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const connector = authenticateHostConnector(request);
  if (!connector) return new Response("Unauthorized", { status: 401 });
  if (!connector.userId) return new Response("Connector not claimed", { status: 403 });
  const { id } = await params;
  const upload = await getUpload(id, connector.userId);
  if (!upload || upload.category !== "image") {
    return new Response("Not found", { status: 404 });
  }
  try {
    const bytes = await fs.readFile(uploadPath(id));
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": upload.mediaType,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    noteError("uploads", "reading a stored file failed", error, { id });
    return new Response("Not found", { status: 404 });
  }
}
