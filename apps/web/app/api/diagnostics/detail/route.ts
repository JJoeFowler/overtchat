/**
 * The setting for how much the log keeps about an error: GET tells it, PUT
 * changes it.
 */

import { auth } from "@/lib/auth/server";
import { errorDetailSchema, readErrorDetail, saveErrorDetail } from "@/lib/diagnostics/detail";

/**
 * Tells whether full error messages are kept.
 *
 * Every client asks, because every client keeps notes. So anybody who is signed
 * in may read it (401 otherwise). The answer isn't cached, or a client would go
 * on with the old setting after a change.
 *
 * @param request - The request; only its headers are read.
 * @returns 200 with `{ fullErrors }`, or 401.
 */
export async function GET(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });

  return Response.json(readErrorDetail(), { headers: { "Cache-Control": "private, no-store" } });
}

/**
 * Changes whether full error messages are kept, for the server and all clients.
 *
 * Only an administrator may do it (401, 403), because full messages can repeat
 * what other people wrote. The setting counts for the server at once. The phone
 * app learns of it with the answer to its next notes, and a web page when it is
 * loaded again.
 *
 * @param request - The request with `{ fullErrors }` as JSON.
 * @returns 200 with the new setting, 400 when the body isn't that, or one of
 *   the errors above.
 * @throws {Error} When the setting can't be stored. The client then gets a 500,
 *   and the old setting stays.
 */
export async function PUT(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  if (session.user.role !== "admin") return new Response("Forbidden", { status: 403 });

  const parsed = errorDetailSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response("Invalid setting", { status: 400 });

  saveErrorDetail(parsed.data);
  return Response.json(parsed.data);
}
