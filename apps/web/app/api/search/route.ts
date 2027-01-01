/** Search in the chats of the signed-in person. */

import { noteErrorKind } from "@overtchat/shared/note-error-kind";
import { auth } from "@/lib/auth/server";
import { searchChats } from "@/lib/db/search";

/**
 * Finds chats by `q` in the query. `searchChats` looks only at the person's own
 * (401 without a login).
 *
 * A failure is noted in the log with the length of the query, which is enough
 * to see that a very short or long one caused it. The words themselves aren't
 * added, as they say what somebody is looking for. The server's console gets
 * the whole error. The person gets a general sentence with a 500.
 *
 * @param req - The request; only its headers and query are read.
 * @returns 200 with `{ hits }`, or one of the errors above.
 */
export async function GET(req: Request) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  try {
    const hits = await searchChats(session.user.id, q);
    return Response.json({ hits });
  } catch (error) {
    noteErrorKind("search", "searching the chats failed", error, { queryLength: q.length });
    console.error("[search] query failed", {
      userId: session.user.id,
      queryLength: q.length,
      error,
    });
    return Response.json({ error: "Search failed" }, { status: 500 });
  }
}
