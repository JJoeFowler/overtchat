/**
 * Folders on the machine of a connection that is already saved. The folder
 * picker uses it to choose a workspace.
 */

import { isAbsoluteAgentPath } from "@overtchat/agent-bridge";
import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import {
  connectionErrorMessage,
  storedConnectionAccessError,
} from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { getOwnedAgentConnection } from "@/lib/db/agentConnections";

/**
 * Seconds the platform lets this route run. A folder listing is quick, or
 * stuck.
 */
export const maxDuration = 30;

/**
 * Lists the folders inside one folder of a saved connection's machine.
 *
 * 1. Requires a signed-in administrator (401, 403) who owns the connection. A
 *    connection of somebody else answers 404 like a missing one, so that ids
 *    can't be probed.
 * 2. Reads the optional `path` from the query. It must be absolute and at most
 *    4,096 characters (400). Without it, the request leaves the path out and
 *    the connector chooses the starting folder.
 * 3. Asks the connector, using the shell mode that was saved with the
 *    connection.
 *
 * A failure on the machine is noted in the server's log with the connection's
 * id, but without the folder unless the administrator chose full error
 * messages, which can name it. It is answered as 400 with a message that
 * `connectionErrorMessage` puts in plain words.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The connection's id from the address.
 * @returns 200 with `{ directory }` as the connector reported it, or one of the
 *   errors above.
 */
export async function GET(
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
  const owned = await getOwnedAgentConnection(id, session.user.id);
  if (!owned) return new Response("Not found", { status: 404 });

  const path = new URL(req.url).searchParams.get("path")?.trim() || undefined;
  if (path && (path.length > 4_096 || !isAbsoluteAgentPath(path))) {
    return Response.json(
      { error: "Enter an absolute directory path." },
      { status: 400 },
    );
  }

  try {
    const directory = await hostConnectorBroker.request(
      owned.host.connectorId,
      {
        type: "list_directories",
        target: daemonTarget(owned.host, owned.connection.shellMode),
        ...(path ? { path } : {}),
      },
    );
    return Response.json({ directory });
  } catch (error) {
    noteConnectorError("listing a folder failed", error, { connectionId: id });
    return Response.json(
      { error: connectionErrorMessage(error) },
      { status: 400 },
    );
  }
}
