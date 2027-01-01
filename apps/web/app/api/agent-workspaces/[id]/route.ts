/**
 * One workspace of a coding agent: POST reads its sessions again, DELETE
 * removes it.
 */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { withConnectorSessionState } from "@/lib/agents/connector/directory";
import {
  daemonWorkspace,
  parseProviderSessionMetadata,
} from "@/lib/agents/connector/descriptors";
import { isAgentProviderId } from "@overtchat/agent-bridge";
import {
  deleteAgentWorkspace,
  getOwnedAgentWorkspace,
  syncAgentWorkspaceSessions,
  toSessionListItem,
} from "@/lib/db/agentConnections";

/**
 * Seconds this route may run; listing the sessions of a large folder takes a
 * while.
 */
export const maxDuration = 60;

/**
 * Reads the agent's sessions in this folder again and saves them.
 *
 * Sessions can also be started outside OvertChat, in a terminal for instance,
 * so the machine is asked and the database brought up to date with its answer.
 * The live state that the broker knows, such as a running turn, is added to
 * each session that is returned.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404).
 * A failure, including a provider that this version doesn't know, is noted in
 * the log with the workspace's id and answered as 400. The saved sessions stay
 * as they were then.
 *
 * @param req - The request; its body is ignored.
 * @param params - The workspace's id from the address.
 * @returns 200 with `{ sessions }`, or one of the errors above.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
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
    if (!isAgentProviderId(owned.connection.provider)) {
      throw new Error("This coding-agent provider is not supported.");
    }
    const sessions = await hostConnectorBroker.request<unknown[]>(
      owned.host.connectorId,
      {
        type: "list_sessions",
        workspace: daemonWorkspace(owned),
      },
    );
    const rows = syncAgentWorkspaceSessions(
      id,
      sessions.map(parseProviderSessionMetadata),
    );
    return Response.json({
      sessions: rows.map((row) =>
        withConnectorSessionState(toSessionListItem(row)),
      ),
    });
  } catch (error) {
    noteConnectorError("listing the sessions failed", error, { workspaceId: id });
    return Response.json(
      {
        error: connectionErrorMessage(
          error,
          isAgentProviderId(owned.connection.provider)
            ? owned.connection.provider
            : "pi",
        ),
      },
      { status: 400 },
    );
  }
}

/**
 * Removes a workspace from OvertChat, after asking its connector to stop the
 * agents that run in it. The folder itself is not touched.
 *
 * A stop that fails is noted in the log and doesn't keep the workspace from
 * being removed, because its machine may be away for good. The note explains an
 * agent that kept running.
 *
 * The checks are those of POST.
 *
 * @param req - The request; only its headers are read.
 * @param params - The workspace's id from the address.
 * @returns 204 when the row is gone, 404 when it doesn't exist, belongs to
 *   somebody else, or disappeared in the meantime.
 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Unauthorized", { status: 401 });
  const accessError = storedConnectionAccessError(session.user.role);
  if (accessError) {
    return Response.json({ error: accessError }, { status: 403 });
  }
  const { id } = await params;
  const owned = await getOwnedAgentWorkspace(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });
  await hostConnectorBroker
    .request(owned.host.connectorId, {
      type: "stop_workspace",
      workspaceId: id,
    })
    .catch((error) => noteConnectorError("stopping a workspace failed", error, { workspaceId: id }));
  const deleted = await deleteAgentWorkspace(id, session.user.id);
  return deleted
    ? new Response(null, { status: 204 })
    : new Response("Not found", { status: 404 });
}
