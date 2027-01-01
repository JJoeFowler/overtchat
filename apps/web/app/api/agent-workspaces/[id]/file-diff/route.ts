/** What has changed in one file of a workspace. */

import { noteConnectorError } from "@/lib/agents/connector/note";
import { auth } from "@/lib/auth/server";
import { storedConnectionAccessError } from "@/lib/agents/access";
import { hostConnectorBroker } from "@/lib/agents/connector/broker";
import { daemonTarget } from "@/lib/agents/connector/descriptors";
import { getOwnedAgentWorkspace } from "@/lib/db/agentConnections";

/** Seconds this route may run. */
export const maxDuration = 30;

/**
 * One workspace file's uncommitted changes against the last commit.
 *
 * It requires a signed-in administrator who owns the workspace (401, 403, 404)
 * and a `path` in the query (400). `originalPath` is the former name of a file
 * that was renamed. A connector that is connected but too old gets 426 with the
 * request to update it; one that is offline goes on and fails with that reason.
 *
 * The workspace's folder is sent as `root`, and the connector reads the file
 * relative to it.
 *
 * A failure is noted in the log with the workspace's id, and not with the
 * file's name, unless the administrator chose full error messages, which can
 * contain it. It is answered as 400 with the error's own words.
 * `connectionErrorMessage` isn't used, because it would read "not found" as a
 * missing agent. The answer isn't cached, since the file can change at any
 * moment.
 *
 * @param req - The request; only its headers and query are read.
 * @param params - The workspace's id from the address.
 * @returns 200 with `{ diff }`, or one of the errors above.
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
    !hostConnectorBroker.supports(owned.host.connectorId, "workspace-files-v2")
  ) {
    return Response.json(
      { error: "Update the OvertChat Host Connector to view file changes." },
      { status: 426 },
    );
  }

  const query = new URL(req.url).searchParams;
  const filePath = query.get("path");
  if (!filePath) {
    return Response.json({ error: "File path is required." }, { status: 400 });
  }
  const originalPath = query.get("originalPath");
  try {
    const diff = await hostConnectorBroker.request(owned.host.connectorId, {
      type: "read_workspace_file_diff",
      target: daemonTarget(owned.host, owned.connection.shellMode),
      root: owned.workspace.path,
      path: filePath,
      ...(originalPath ? { originalPath } : {}),
    });
    return Response.json(
      { diff },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    noteConnectorError("comparing a file failed", error, { workspaceId: id });
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  }
}
