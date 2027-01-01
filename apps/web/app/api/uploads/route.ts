/** Takes in a single file that somebody attaches to a message or a project. */

import { CLIENT_HEADER } from "@overtchat/shared";
import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { ExtractionError } from "@/lib/extract";
import { logRefusedUpload, saveUpload, sizeCap } from "@/lib/uploads/save";

/**
 * React Native percent-encodes the filename of a form upload, so the mobile
 * app's `Annual Report.pdf` arrives as `Annual%20Report.pdf`. Browsers send
 * the name as it is, and theirs is left alone.
 */
function uploadName(file: File, req: Request): string {
  if (!req.headers.get(CLIENT_HEADER)?.startsWith("mobile/")) return file.name;
  try {
    return decodeURIComponent(file.name);
  } catch {
    return file.name;
  }
}

/**
 * Saves an uploaded file and reads its text.
 *
 * 1. Only signed-in people may upload (401), and there must be a `file` in the
 *    form (400).
 * 2. The size is checked against the limit for this kind of file (413) before
 *    the file is read into memory a second time.
 * 3. `saveUpload` recognizes the file, reads its text and stores both.
 *
 * Every refusal but the 401 is written to the log, with the type and size of
 * the file if there was one, but without its name. Photos from phones once
 * failed with only a general message, and there was nothing to find the cause
 * with. An `ExtractionError` is such a refusal and is passed on in its own
 * words. Anything else is an error of the server: it gets a note of its own,
 * and the person a general sentence with a 422.
 *
 * @param req - The request with the form.
 * @returns 200 with a `SavedUpload`, or one of the errors above.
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

  const filename = uploadName(file, req) || "upload";
  const mediaType = file.type || "application/octet-stream";
  const cap = sizeCap(mediaType, filename);
  if (file.size > cap) {
    logRefusedUpload(req, 413, file);
    return Response.json(
      { error: `File exceeds ${Math.round(cap / 1024 / 1024)}MB` },
      { status: 413 },
    );
  }

  try {
    return Response.json(
      await saveUpload({
        userId: session.user.id,
        bytes: Buffer.from(await file.arrayBuffer()),
        filename,
        mediaType,
      }),
    );
  } catch (err) {
    if (err instanceof ExtractionError) {
      logRefusedUpload(req, err.status, file);
      return Response.json({ error: err.message }, { status: err.status });
    }
    noteErrorKind("uploads", "saving a file failed", err, { size: file.size, mediaType });
    console.error("[extract]", err);
    return Response.json({ error: "Failed to read file." }, { status: 422 });
  }
}
