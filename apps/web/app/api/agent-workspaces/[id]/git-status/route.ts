/** The Git status of a workspace: its branch and what has changed. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";

/** Seconds this route may run. */
export const maxDuration = 30;

/**
 * Reads the Git status of a workspace.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404).
 * When the broker already watches the folder and has a current status, that one
 * is returned without asking the machine. Otherwise the connector runs a status
 * request.
 *
 * A failure is noted in the log with the workspace's id and answered as 400.
 * The answer isn't cached, since every edit changes it.
 *
 * @param req - The request; only its headers are read.
 * @param params - The workspace's id from the address.
 * @returns 200 with `{ status }`, or one of the errors above.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = storedConnectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }

  const { id } = await params;
  const owned = await getOwnedAgentWorkspace(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });

  try {
    const status =
      hostConnectorBroker.workspaceGitStatus(owned.host.connectorId, id) ??
      (await hostConnectorBroker.request(owned.host.connectorId, {
        type: "git_status",
        target: daemonTarget(owned.host, owned.connection.shellMode),
        path: owned.workspace.path,
      }));
    return Response.json(
      { status },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteConnectorError("reading the Git status failed", error, { workspaceId: id });
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
