/**
 * Receives the notes that the web app and the phone apps keep about their own
 * problems.
 */

import { z } from "zod";
import { MAX_NOTES_PER_REQUEST } from "@overtchat/shared/diagnostics";
import { auth } from "@/lib/auth/server";
import { readErrorDetail } from "@/lib/diagnostics/detail";
import { writeNotes } from "@/lib/diagnostics/log";

/**
 * The largest request that is read, 512 KB. A full request of ordinary notes is
 * far smaller.
 */
const MAX_BODY_BYTES = 512 * 1024;

/**
 * What a client may send. Texts have limits and details can't be nested, so
 * nobody can fill the log with something else. `n` is accepted for clients that
 * number their notes, and `at` ends at the last moment that a JavaScript date
 * can hold.
 */
const inputSchema = z.object({
  source: z.enum(["android", "ios", "web"]),
  notes: z.array(z.object({
    n: z.number().int().optional(),
    at: z.number().int().min(0).max(8.64e15),
    area: z.string().max(100),
    what: z.string().max(300),
    details: z.record(z.string().max(100),
      z.union([z.string().max(2_500), z.number(), z.boolean(), z.null()])).optional(),
  })).min(1).max(MAX_NOTES_PER_REQUEST),
});

/**
 * Keeps what a client noted, so that a problem on a phone can be looked into
 * here.
 *
 * 1. Only signed-in people may write to the log (401).
 * 2. The size is checked twice (413): first as the request announces it, so
 *    that a large body isn't read at all, and then as it is, counted in
 *    characters, because the announcement can be missing or wrong.
 * 3. The body must be JSON of the right form (400). Clients drop notes that
 *    were refused with these two statuses, as trying again wouldn't help.
 * 4. The notes go into a file for this person and this kind of client.
 *
 * The answer holds the setting for full error messages.
 *
 * @param request - The request with `{ source, notes }` as JSON.
 * @returns 200 with the setting, or one of the errors above.
 * @throws {Error} When the log can't be written. The client then gets a 500 and
 *   tries again later.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return new Response("Too large", { status: 413 });
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return new Response("Too large", { status: 413 });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response("Invalid notes", { status: 400 });
  }
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) return new Response("Invalid notes", { status: 400 });

  writeNotes(`${session.user.id}-${parsed.data.source}`, parsed.data.notes);
  // So that a client follows a change of the setting without asking for it.
  return Response.json(readErrorDetail());
}
