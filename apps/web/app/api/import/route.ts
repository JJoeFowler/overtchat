/**
 * Brings chats from an export file into the account of the signed-in person.
 */

import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { ImportError, importChats } from "@/lib/import";

const MAX_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Imports the uploaded file.
 *
 * Only signed-in people may import (401). It must be a form with a `file` (400)
 * of at most 50 MB (413). `importChats` recognizes its format and writes the
 * chats.
 *
 * An `ImportError` says something about the file that the person can act on, so
 * it is answered as 400 in its own words and not noted. Any other error is the
 * server's: the person gets a general sentence with a 500, and the log a note
 * with the file's size but not its name. The error's words, which could repeat
 * a chat, are added only if they are known to be harmless or the administrator
 * chose full error messages. The server's console gets the whole error.
 *
 * @param req - The request with the form.
 * @returns 200 with the numbers of what was imported, or one of the errors
 *   above.
 */
export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return new Response("Missing file", { status: 400 });
  if (file.size > MAX_BYTES) {
    return Response.json(
      { error: `File exceeds ${Math.round(MAX_BYTES / 1024 / 1024)}MB` },
      { status: 413 },
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const result = await importChats(session.user.id, bytes);
    return Response.json(result);
  } catch (err) {
    if (err instanceof ImportError) {
      return Response.json({ error: err.message }, { status: 400 });
    }
    noteErrorKind("import", "importing chats failed", err, { size: bytes.byteLength });
    console.error("[import]", err);
    return Response.json({ error: "Import failed." }, { status: 500 });
  }
}
