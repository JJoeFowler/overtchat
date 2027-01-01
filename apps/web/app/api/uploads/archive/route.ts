/** Takes in a ZIP archive, whose files are attached one by one. */

import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { ExtractionError } from "@/lib/extract";
import { MAX_BYTES_ARCHIVE, saveArchive } from "@/lib/uploads/archive";
import { logRefusedUpload } from "@/lib/uploads/save";

/**
 * Takes a ZIP archive and answers with an upload for each file inside it.
 *
 * It is an address of its own, so that an app can tell a server that doesn't
 * know archives by its 404 and say that it needs an update.
 *
 * The archive may have up to 50 MB (413); what is in it has limits of its own,
 * which `saveArchive` keeps to. Refusals and errors are handled as for a single
 * file: a refusal is logged without the name and passed on in its own words,
 * anything else is noted and answered with a general sentence and a 422.
 *
 * @param req - The request with the form.
 * @returns 200 with `{ files, skipped }`, 401 without a login, 400 without a
 *   file, or one of the errors above.
 */
export async function POST(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    logRefusedUpload(req, 400);
    return new Response("Missing file", { status: 400 });
  }
  if (file.size > MAX_BYTES_ARCHIVE) {
    logRefusedUpload(req, 413, file);
    return Response.json(
      { error: `File exceeds ${MAX_BYTES_ARCHIVE / 1024 / 1024}MB` },
      { status: 413 },
    );
  }

  try {
    return Response.json(
      await saveArchive({
        userId: session.user.id,
        bytes: Buffer.from(await file.arrayBuffer()),
      }),
    );
  } catch (err) {
    if (err instanceof ExtractionError) {
      logRefusedUpload(req, err.status, file);
      return Response.json({ error: err.message }, { status: err.status });
    }
    noteErrorKind("uploads", "unpacking an archive failed", err, { size: file.size });
    console.error("[extract]", err);
    return Response.json({ error: "Failed to read file." }, { status: 422 });
  }
}
