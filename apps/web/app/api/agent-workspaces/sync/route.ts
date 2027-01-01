/** Looks at all of a person's workspaces again. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { connectionAccessError, connectionErrorMessage } from "@/lib/agents/access";
import { refreshAgentWorkspaces } from "@/lib/agents/connector/providerSnapshots";

/**
 * Seconds this route may run; every machine and every agent on it is asked in
 * turn.
 */
export const maxDuration = 300;

/**
 * Refreshes the agents and sessions of all workspaces of the signed-in
 * administrator (401, 403).
 *
 * The work is `refreshAgentWorkspaces`. A machine that is away doesn't make
 * this route fail: its problem is one entry in the result's `failures`, and the
 * other machines are refreshed. Only a failure of the whole refresh, such as of
 * the database, is noted here and answered as 400.
 *
 * @param request - The request; only its headers are read.
 * @returns 200 with `{ result }`: how many agents there were, how many
 *   workspaces were created or refreshed, and what failed.
 */
export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = connectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }
  try {
    return Response.json({ result: await refreshAgentWorkspaces(session.user.id) });
  } catch (error) {
    noteConnectorError("refreshing the workspaces failed", error);
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
