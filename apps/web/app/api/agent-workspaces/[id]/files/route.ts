/** The files and folders of a workspace, one folder at a time. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { storedConnectionAccessError } from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";

/** Seconds this route may run. */
export const maxDuration = 30;

/**
 * Lists one folder of a workspace.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404).
 * `path` in the query is relative to the workspace, and without it the
 * workspace's own folder is listed. A connected connector that can't list files
 * gets 426 with the request to update it; one that is offline goes on and fails
 * with that reason.
 *
 * A failure is noted in the log with the workspace's id, and not with the
 * folder's name, unless the administrator chose full error messages, which can
 * contain it. It is answered as 400 with the error's own words. The answer
 * isn't cached, since agents create and delete files all the time.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The workspace's id from the address.
 * @returns 200 with `{ listing }`, or one of the errors above.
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
  if (
    hostConnectorBroker.isOnline(owned.host.connectorId) &&
    !hostConnectorBroker.supports(
      owned.host.connectorId,
      "workspace-files-v1",
    )
  ) {
    return Response.json(
      { error: "Update the OvertChat Host Connector to browse workspace files." },
      { status: 426 },
    );
  }

  const directoryPath = new URL(req.url).searchParams.get("path") ?? ".";
  try {
    const listing = await hostConnectorBroker.request(
      owned.host.connectorId,
      {
        type: "list_workspace_directory",
        target: daemonTarget(owned.host, owned.connection.shellMode),
        root: owned.workspace.path,
        path: directoryPath,
      },
    );
    return Response.json(
      { listing },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteConnectorError("listing the workspace files failed", error, { workspaceId: id });
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
